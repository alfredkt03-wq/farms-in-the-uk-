require('dotenv').config();
const express = require('express');
const compression = require('compression');
const cron = require('node-cron');
const farmshops = require('./lib/farmshops');
// Ireland is paused: its data file stays in data/seed/ireland-getrawmilk.json but is not built or served for now.
const farmPages = require('./lib/farmshops-pages');

// -- Robustness: if something unexpected fails somewhere, log it and keep going instead
// of the server crashing and going fully down. Better one thing fails than everything stops. --
process.on('uncaughtException', err => {
  console.error('[unexpected error, server continues]', err.message);
});
process.on('unhandledRejection', err => {
  console.error('[unexpected promise error, server continues]', err instanceof Error ? err.message : err);
});

const app = express();
// -- Security basics --
app.disable('x-powered-by'); // do not announce the server software
app.set('trust proxy', 1);   // behind one proxy (Render): req.ip is then the visitor's real address, which cannot be faked with a header
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Frame-Options': 'SAMEORIGIN',
    'Permissions-Policy': 'geolocation=(self), camera=(), microphone=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
  });
  if (req.secure) res.set('Strict-Transport-Security', 'max-age=31536000');
  res.set('Content-Security-Policy', [
    "default-src 'self'",
    "script-src 'self' https://unpkg.com",
    "style-src 'self' 'unsafe-inline' https://unpkg.com https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob: https://*.tile.openstreetmap.org https://unpkg.com https://tiles.openfreemap.org",
    "connect-src 'self' https://api.postcodes.io https://tiles.openfreemap.org",
    "worker-src 'self' blob:",
    "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'self'",
  ].join('; '));
  next();
});
app.use(compression());
app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: false, limit: '20kb' }));

// -- Rate limiting: slows down scraping/abuse without needing a paid add-on (Redis etc) --
// Sliding window per IP, in memory. Generous enough that a real visitor or a search-engine
// crawler never notices it, strict enough that a scraper hammering the site gets 429s.
// Two tiers: the API/data endpoints (what a scraper actually wants) are tighter than
// ordinary page/asset requests. Memory is swept every 5 minutes so this can't grow forever
// on the free Render plan.
function makeLimiter(max, windowMs) {
  const hits = new Map(); // ip -> [timestamps]
  setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [ip, times] of hits) {
      const kept = times.filter(t => t > cutoff);
      if (kept.length) hits.set(ip, kept); else hits.delete(ip);
    }
  }, 5 * 60 * 1000).unref();
  return (req, res, next) => {
    const ip = req.ip || 'unknown';
    const now = Date.now(), cutoff = now - windowMs;
    const times = (hits.get(ip) || []).filter(t => t > cutoff);
    if (times.length >= max) {
      res.set('Retry-After', String(Math.ceil(windowMs / 1000)));
      return res.status(429).json({ error: 'Too many requests, slow down.' });
    }
    times.push(now);
    hits.set(ip, times);
    next();
  };
}
const apiLimiter = makeLimiter(120, 60 * 1000);   // 120 req/min/IP on data endpoints
const pageLimiter = makeLimiter(300, 60 * 1000);  // 300 req/min/IP on everything else
app.use((req, res, next) => (req.path.startsWith('/api/') ? apiLimiter : pageLimiter)(req, res, next));

// The farm-shop directory is open to search engines unless FARMSHOPS_INDEX=no.
const FARM_INDEX = String(process.env.FARMSHOPS_INDEX || 'yes').toLowerCase() !== 'no';
const FARM_PATHS = ['/farmshops/', '/farm-shops/', '/butchers/', '/fishmongers/', '/raw-milk/', '/add-your-farm-shop/', '/api/farmshops'];
const isFarmPath = p => FARM_PATHS.some(x => p === x.replace(/\/$/, '') || p.startsWith(x));
app.use((req, res, next) => {
  if (!(FARM_INDEX && isFarmPath(req.path))) res.set('X-Robots-Tag', 'noindex, nofollow');
  next();
});

farmPages.mount(app);
app.use(express.static(require('path').join(__dirname, '..', 'public')));
app.get('/', (req, res) => res.redirect('/farmshops/map.html'));

// -- SEO: robots.txt and sitemap.xml generated with the real address, whether the site
// runs locally, on Render, or on its own domain. --
function siteUrl(req) {
  if (process.env.SITE_URL) return process.env.SITE_URL.replace(/\/+$/, '');
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0];
  return proto + '://' + req.get('host');
}

app.get('/robots.txt', (req, res) => {
  const lines = ['User-agent: *'];
  if (FARM_INDEX) FARM_PATHS.forEach(p => lines.push('Allow: ' + p));
  lines.push('Disallow: /');
  lines.push('Disallow: /admin/');
  if (FARM_INDEX) lines.push('', 'Sitemap: ' + siteUrl(req) + '/sitemap.xml');
  res.type('text/plain').send(lines.join('\n') + '\n');
});

app.get('/sitemap.xml', (req, res) => {
  const base = siteUrl(req);
  const urls = FARM_INDEX ? farmPages.sitemapUrls() : [];
  const x = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  res.type('application/xml').set('Cache-Control', 'public, max-age=3600').send(
    '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    urls.map(u => '  <url><loc>' + x(base + u.url) + '</loc><lastmod>' + u.lastmod + '</lastmod><priority>' + u.priority + '</priority></url>').join('\n') +
    '\n</urlset>\n'
  );
});

// -- Global error catch-all: catches anything not already handled above, and gives a clean
// JSON error instead of a technical stack trace in the browser.
// Must come AFTER all app.get/app.post above, otherwise it catches nothing. --
app.use((err, req, res, next) => {
  const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
  console.error('[server error]', req.method, req.path, status, err.message);
  if (status === 413) return res.status(413).json({ error: 'Request too large' });
  if (status < 500) return res.status(status).json({ error: 'Bad request' });
  res.status(500).json({ error: 'An unexpected server error occurred' });
});

// Farm-shop data: rebuilt weekly (Mondays 04:00) and on startup if missing or older than 7 days.
let farmshopsBuilding = false;
function refreshFarmShops() {
  if (farmshopsBuilding) return;
  farmshopsBuilding = true;
  farmshops.build()
    .then(d => console.log('[farmshops] built', JSON.stringify(d.count)))
    .catch(err => console.error('[farmshops] build failed:', err.message))
    .finally(() => { farmshopsBuilding = false; });
}
cron.schedule('0 4 * * 1', refreshFarmShops);

// What the farm-shop data holds right now: counts per type, when it was built, and any source that failed.
// Open /api/farmshops-status after a deploy to check that everything loaded.
app.get('/api/farmshops-status', (req, res) => {
  const part = d => (d ? { builtAt: d.generatedAt, count: d.count, warnings: d.warnings || [] } : null);
  res.set('Cache-Control', 'no-store').json({ building: farmshopsBuilding, uk: part(farmshops.load()) });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Find Farms Near You: UK running on http://localhost:${PORT}`);
  // Rebuild when the data is old, missing, or from before butchers were added.
  const fs0 = farmshops.load();
  if (farmshops.isStale(7) || !(fs0 && fs0.count && fs0.count.butcher)) refreshFarmShops();
});
