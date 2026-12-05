// Server-rendered pages for the farm-shop directory, so search engines (and people without JavaScript) see real content:
//   /farm-shops/                          every country and county, with counts
//   /farm-shops/:country/                 the counties of one country
//   /farm-shops/:country/:county/         every listing in a county, a map, nearby counties and an FAQ built from the data
//   /farm-shops/:country/:county/:place/  one listing: details, map, directions, nearby listings, schema.org data
//   /butchers/...                         the same four levels for butchers (shop=butcher on OpenStreetMap)
//   /raw-milk/                            every county with a raw milk source
//   /add-your-farm-shop/                  a form for owners to add or correct a listing
// The data comes from src/lib/farmshops.js (UK) and src/lib/farmshops-ie.js (Ireland). Nothing is invented here: every sentence
// on a page is either fixed text or a count / fact taken from those datasets.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const farmshops = require('./farmshops');
const farmshopsIe = require('./farmshops-ie');

const BRAND = 'Find Farms Near You';
const KINDS = {
  farm_shop: { one: 'farm shop', many: 'farm shops', label: 'Farm shop' },
  butcher: { one: 'butcher', many: 'butchers', label: 'Butcher' },
  fishmonger: { one: 'fishmonger', many: 'fishmongers', label: 'Fishmonger or fish market' },
  raw_milk: { one: 'raw milk producer', many: 'raw milk producers', label: 'Raw milk producer' },
  milk_vending: { one: 'milk vending machine', many: 'milk vending machines', label: 'Milk vending machine' },
  stockist: { one: 'raw milk stockist', many: 'raw milk stockists', label: 'Shop or delivery point (raw milk)' },
  cheese: { one: 'raw milk cheese maker', many: 'raw milk cheese makers', label: 'Raw milk cheese' },
  farm: { one: 'registered farm', many: 'registered farms', label: 'Farm (food business register)' },
};
const KIND_ORDER = ['farm_shop', 'butcher', 'fishmonger', 'raw_milk', 'milk_vending', 'stockist', 'cheese', 'farm'];
const MILK_KINDS = new Set(['raw_milk', 'milk_vending', 'stockist', 'cheese']);
// Registered farms from the hygiene register carry little more than a name and an address, so they are listed on county
// pages but get no page of their own (thousands of near-empty pages would hurt the whole site in search).
const HAS_PAGE = k => k !== 'farm';
// Two directories share one engine: butchers live under /butchers/, everything else under /farm-shops/.
const SECTIONS = {
  'farm-shops': { name: 'Farm shops', one: 'farm shop', many: 'farm shops', hub: 'Farm shops by county.', nav: 'By county' },
  butchers: { name: 'Butchers', one: 'butcher', many: 'butchers', hub: 'Butchers by county.', nav: 'Butchers' },
  fishmongers: { name: 'Fishmongers', one: 'fishmonger', many: 'fishmongers', hub: 'Fishmongers by county.', nav: 'Fishmongers' },
};
const secOf = kind => (kind === 'butcher' ? 'butchers' : kind === 'fishmonger' ? 'fishmongers' : 'farm-shops');
const COUNTRIES = [
  { slug: 'england', name: 'England' },
  { slug: 'wales', name: 'Wales' },
  { slug: 'scotland', name: 'Scotland' },
  { slug: 'northern-ireland', name: 'Northern Ireland' },
  { slug: 'ireland', name: 'Ireland' },
];
const PREC = {
  exact: 'Exact point', street: 'On the street', townland: 'Townland, within about 1 km', listed: 'Map point given by the listing',
  postcode: 'Postcode centre, within about 100 m', area: 'Postcode area, approximate', town: 'Town centre, approximate',
};

// ---------- helpers ----------

const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const slugify = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/&/g, ' and ').replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70).replace(/-+$/, '');
const shortHash = s => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 6);
const plural = (n, k) => n + ' ' + (n === 1 ? KINDS[k].one : KINDS[k].many);
const miles = (a, b) => {
  const r = x => x * Math.PI / 180, t = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lon - a.lon) / 2) ** 2;
  return 7917.6 * Math.asin(Math.sqrt(t));
};
const httpUrl = u => (/^https?:\/\//i.test(u || '') ? u : '');
const listJoin = a => (a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]);
const fmtDate = iso => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }); };

// Official food hygiene rating (FSA). Numbers are 0-5; Scotland uses Pass / Improvement Required.
const hygNum = p => (p.hygiene && /^\d$/.test(p.hygiene.rating) ? Number(p.hygiene.rating) : (p.hygiene && /^pass$/i.test(p.hygiene.rating) ? 4.5 : -1));
const hygText = h => (/^\d$/.test(h.rating) ? h.rating + ' out of 5' : h.rating);
const hygUrl = h => (h.id ? 'https://ratings.food.gov.uk/business/' + encodeURIComponent(h.id) : 'https://ratings.food.gov.uk/');
const verifiedText = p => (p.verified === 'address' ? 'Address and postcode confirmed from official sources; the pin is placed at the postcode.' : p.verified === 'fsa' ? 'Checked against the Food Standards Agency register: the business exists, and its address and rating are official.'
  : p.verified === 'map' ? 'Found on the map data (OpenStreetMap or the Food Standards Agency register), so the location is real.' : '');
const awardText = a => a.title + (a.year ? ', ' + a.year : '');
const awardsHtml = list => '<ul class="awards">' + list.map(a => `<li>${esc(awardText(a))}${(a.sources || [a.source]).filter(httpUrl).map((u, i) => ` <a href="${esc(u)}" rel="noopener nofollow">source${(a.sources || []).length > 1 ? ' ' + (i + 1) : ''} ↗</a>`).join('')}</li>`).join('') + '</ul>';
// A real award, or only a mention in a guide: the badge says which.
const isAward = p => !!(p.awards && p.awards.some(a => a.type !== 'guide'));
const badgeText = p => (isAward(p) ? 'Award winner' : 'Recommended');

function milkOf(s) {
  if (s.kind === 'raw_milk' && !s.fluid) return { raw: 'Raw milk: yes', note: 'Registered with the Food Standards Agency to sell raw drinking milk.' };
  if (s.fluid === 'yes') return { raw: 'Raw milk: yes', note: 'Raw drinking milk sold, according to the source listing.' };
  if (s.fluid === 'likely') return { raw: 'Raw milk: likely', note: 'The source suggests raw milk. Confirm with the seller.' };
  if (s.fluid === 'no') return { raw: 'Raw milk: not sold', note: 'Listed for cheese or other products, not fluid raw milk.' };
  if (s.fluid === 'unknown') return { raw: 'Raw milk: unconfirmed', note: 'Whether the milk is raw or pasteurised is not recorded. Ask the seller.' };
  if (s.kind === 'milk_vending') return { raw: 'Milk: not recorded', note: 'Vending machine milk may be pasteurised. Check the label on the machine.' };
  return null;
}

// An exact pin is sent to Google Maps as coordinates. Anything placed only by town is searched by name and address instead,
// because a town-centre coordinate would send people to the wrong place.
// Google Maps search for this exact business (name + postcode or town): opens its Google listing with reviews, photos and hours.
// We link to the reviews rather than copying them: Google's terms and the reviewers' copyright do not allow copying.
const reviewsUrl = s => 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent([s.name, s.postcode || s.town || s._countyName].filter(Boolean).join(' '));

function mapsDest(s) {
  const p = s.precision || (s.approx ? 'town' : 'exact');
  if (p === 'exact' || p === 'postcode' || p === 'listed') return s.lat + ',' + s.lon;
  return encodeURIComponent([s.name, s.address, s.town, s._countyName, s._country].filter(Boolean).join(', '));
}

// ---------- index (rebuilt only when a data file changes) ----------

let idx = null;

function countyOf(s, country) {
  if (country === 'Ireland') return s.region ? { key: s.region, name: 'County ' + s.region.replace(/^county\s+/i, '') } : null;
  const c = s.county || s.area || s.town || '';
  return c ? { key: c, name: c } : null;
}

function buildIndex(uk, ie) {
  const places = [];
  const add = (s, country) => {
    if (typeof s.lat !== 'number' || typeof s.lon !== 'number' || !KINDS[s.kind]) return;
    const c = COUNTRIES.find(x => x.name === country);
    if (!c) return;
    const county = countyOf(s, country);
    if (!county) return;
    places.push({ ...s, _sec: secOf(s.kind), _country: country, _cslug: c.slug, _countyName: county.name, _countySlug: slugify(county.key) });
  };
  (uk ? uk.shops : []).forEach(s => add(s, s.country));
  (ie ? ie.shops : []).forEach(s => add(s, 'Ireland'));

  // Slugs: the name (plus town when it adds something), unique inside the county. Clashes get a short, stable hash of the id.
  places.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const taken = new Map();
  for (const p of places) {
    if (!HAS_PAGE(p.kind)) continue;
    const nameSlug = slugify(p.name) || 'listing';
    const townSlug = slugify(p.town);
    let slug = townSlug && !nameSlug.includes(townSlug) ? nameSlug + '-' + townSlug : nameSlug;
    const scope = p._sec + '/' + p._cslug + '/' + p._countySlug + '/';
    if (taken.has(scope + slug)) slug += '-' + shortHash(p.id);
    taken.set(scope + slug, true);
    p._slug = slug;
    p._url = '/' + scope + slug + '/';
  }

  const counties = new Map(); // key "section/country/county"
  for (const p of places) {
    const k = p._sec + '/' + p._cslug + '/' + p._countySlug;
    if (!counties.has(k)) counties.set(k, { sec: p._sec, slug: p._countySlug, name: p._countyName, country: p._country, cslug: p._cslug, url: '/' + k + '/', items: [], count: {} });
    const c = counties.get(k);
    c.items.push(p);
    c.count[p.kind] = (c.count[p.kind] || 0) + 1;
  }
  for (const c of counties.values()) {
    c.lat = c.items.reduce((a, p) => a + p.lat, 0) / c.items.length;
    c.lon = c.items.reduce((a, p) => a + p.lon, 0) / c.items.length;
    // Award winners first inside each type, then A to Z.
    c.items.sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || (b.awards ? 1 : 0) - (a.awards ? 1 : 0) || hygNum(b) - hygNum(a) || a.name.localeCompare(b.name));
    c.top = c.items.filter(p => hygNum(p) === 5).length;
    c.awards = c.items.filter(p => p.awards).length;
    c.total = c.items.length;
    c.milk = c.items.filter(p => MILK_KINDS.has(p.kind)).length;
  }
  const byUrl = new Map(places.filter(p => p._url).map(p => [p._url, p]));
  const urlById = new Map(places.filter(p => p._url).map(p => [p.id, p._url]));

  // The /api endpoints hand the same URLs to the map and list pages, so every card links to its page.
  const withUrls = d => (d ? JSON.stringify({ ...d, shops: d.shops.map(s => (urlById.has(s.id) ? { ...s, url: urlById.get(s.id) } : s)) }) : null);
  return {
    uk, ie, places, counties, byUrl,
    apiUk: withUrls(uk), apiIe: withUrls(ie),
    generatedAt: [uk && uk.generatedAt, ie && ie.generatedAt].filter(Boolean).sort().pop() || null,
  };
}

function index() {
  const uk = farmshops.load(), ie = farmshopsIe.load();
  if (!idx || idx.uk !== uk || idx.ie !== ie) idx = buildIndex(uk, ie);
  return idx;
}

// ---------- page frame ----------

function siteUrl(req) {
  if (process.env.SITE_URL) return process.env.SITE_URL.replace(/\/+$/, '');
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0];
  return proto + '://' + req.get('host');
}

const LOGO = '<svg viewBox="0 0 40 40" aria-hidden="true"><path d="M5 18 20 6l15 12v16H5z" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"/><path d="M14 34V23h12v11M14 23l12 11M26 23 14 34" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>';

function frame(req, o) {
  const base = siteUrl(req);
  const canonical = base + (o.path || req.path);
  const crumbs = o.crumbs || [];
  const ld = [...(o.jsonld || [])];
  if (crumbs.length) {
    ld.push({ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: crumbs.map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: c[0], item: base + c[1] })) });
  }
  const nav = [['/farmshops/', 'Search'], ['/farm-shops/', 'Farm shops'], ['/butchers/', 'Butchers'], ['/fishmongers/', 'Fishmongers'], ['/raw-milk/', 'Raw milk'], ['/farmshops/map.html', 'Map'], ['/add-your-farm-shop/', 'Add a farm']];
  return `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(o.title)}</title>
<meta name="description" content="${esc(o.description)}">
<link rel="canonical" href="${esc(canonical)}">
${o.noindex ? '<meta name="robots" content="noindex">' : ''}
<meta property="og:type" content="website">
<meta property="og:site_name" content="${BRAND}">
<meta property="og:title" content="${esc(o.title)}">
<meta property="og:description" content="${esc(o.description)}">
<meta property="og:url" content="${esc(canonical)}">
<meta name="theme-color" content="#f3f0e7">
<link rel="icon" href="data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="#f3f0e7"/><path d="M5 18 20 6l15 12v16H5z" fill="none" stroke="#173c29" stroke-width="3" stroke-linejoin="round"/></svg>')}">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;700&family=Fraunces:opsz,wght@9..144,400..700&display=swap" rel="stylesheet">
${o.map ? '<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css">' : ''}
<link rel="stylesheet" href="/farmshops/style.css">
<link rel="stylesheet" href="/farmshops/pages.css">
${ld.map(x => `<script type="application/ld+json">${JSON.stringify(x).replace(/</g, '\\u003c')}</script>`).join('\n')}
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<div class="wrap">
<header class="top">
  <a class="brand" href="/farmshops/" aria-label="${BRAND} home">${LOGO}<span>${BRAND}</span></a>
  <nav class="nav" aria-label="Main">${nav.map(([h, t]) => `<a href="${h}"${o.section === h ? ' aria-current="page"' : ''}>${t}</a>`).join('')}</nav>
</header>
${crumbs.length > 1 ? `<nav class="crumbs" aria-label="Breadcrumb"><ol>${crumbs.map((c, i) => i === crumbs.length - 1 ? `<li aria-current="page">${esc(c[0])}</li>` : `<li><a href="${esc(c[1])}">${esc(c[0])}</a></li>`).join('')}</ol></nav>` : ''}
<main id="main">
${o.body}
</main>
<footer class="foot">
  <p><b>Check before you travel.</b> Details come from volunteers, public registers and a community directory, and can be out of date. Phone ahead for opening hours and stock.</p>
  <p>Farm shops and milk vending machines: © <a href="https://www.openstreetmap.org/copyright" rel="noopener">OpenStreetMap contributors</a> (ODbL). Raw milk producers, registered farms, butchers and hygiene ratings: <a href="https://www.food.gov.uk/" rel="noopener">Food Standards Agency</a>, Open Government Licence v3.0. Irish and some UK raw milk listings: <a href="https://getrawmilk.com/" rel="noopener nofollow">getrawmilk.com</a>. Postcodes: postcodes.io.</p>
  <p>${idx && idx.generatedAt ? 'Data last rebuilt ' + esc(fmtDate(idx.generatedAt)) + '. ' : ''}Own one of these businesses? <a href="/add-your-farm-shop/">Add or correct a listing</a>.</p>
</footer>
</div>
${o.map ? `<script type="application/json" id="pts">${JSON.stringify(o.map).replace(/</g, '\\u003c')}</script>
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js" defer></script>
<script src="/farmshops/pages.js" defer></script>` : ''}
</body>
</html>`;
}

const mapPoint = p => [Math.round(p.lat * 1e5) / 1e5, Math.round(p.lon * 1e5) / 1e5, p.name, p._url || '', p.kind, p.approx ? 1 : 0];

function countLine(count) {
  return listJoin(KIND_ORDER.filter(k => count[k]).map(k => plural(count[k], k)));
}

function notReady(req, res) {
  res.status(503).set('Retry-After', '300').send(frame(req, {
    title: 'Getting the data ready | ' + BRAND, description: 'The directory is being rebuilt.', noindex: true,
    body: '<section class="pagehead"><h1>Nearly ready.</h1><p class="lede">The farm shop data is being rebuilt on the server. Please try again in a few minutes.</p></section>',
  }));
}

function notFound(req, res, msg) {
  res.status(404).send(frame(req, {
    title: 'Page not found | ' + BRAND, description: 'This page does not exist.', noindex: true,
    body: `<section class="pagehead"><p class="eyebrow">404</p><h1>We couldn’t find that.</h1><p class="lede">${esc(msg || 'The listing may have closed or moved.')} Try the <a href="/farm-shops/">county list</a> or <a href="/farmshops/">search</a>.</p></section>`,
  }));
}

// ---------- listing card (used on county pages) ----------

function card(p, withLink) {
  const k = KINDS[p.kind];
  const where = [p.address, p.town, p.postcode].filter(Boolean).join(', ');
  const milk = milkOf(p);
  const tags = [`<span class="badge${MILK_KINDS.has(p.kind) ? ' milk' : ''}">${esc(k.label)}</span>`];
  if (p.awards) tags.unshift(`<span class="badge award">${badgeText(p)}</span>`);
  if (p.verified) tags.push('<span class="badge eco">Verified</span>');
  if (p.hygiene) tags.push(`<span class="badge${hygNum(p) >= 5 ? ' eco' : ''}">Hygiene ${esc(/^\d$/.test(p.hygiene.rating) ? p.hygiene.rating + '/5' : p.hygiene.rating)}</span>`);
  if (p.organic) tags.push('<span class="badge eco">Organic</span>');
  if (p.species) tags.push(`<span class="badge">${esc(p.species)}</span>`);
  if (milk && /yes/.test(milk.raw)) tags.push('<span class="badge eco">Raw milk</span>');
  const title = withLink && p._url ? `<a href="${esc(p._url)}">${esc(p.name)}</a>` : esc(p.name);
  const tel = String(p.phone || '').replace(/[^\d+]/g, '');
  return `<article class="row" id="l-${esc(p._slug || shortHash(p.id))}">
  <div class="row-main"><h3>${title}</h3>
  <p class="addr">${esc(where || p._countyName)}${p.approx ? ' <span class="muted">(approximate)</span>' : ''}</p>
  ${p.description ? `<p class="desc">${esc(p.description)}</p>` : ''}
  ${p.awards ? `<p class="desc award-line">${esc(awardText(p.awards[0]))}</p>` : ''}
  <div class="badges">${tags.join('')}</div></div>
  <div class="row-side">${tel ? `<a href="tel:${esc(tel)}">${esc(p.phone)}</a>` : ''}${httpUrl(p.website) ? `<a href="${esc(p.website)}" rel="noopener nofollow ugc">Website ↗</a>` : ''}<a href="https://www.google.com/maps/dir/?api=1&amp;destination=${mapsDest(p)}" rel="noopener">Directions ↗</a><a href="${esc(reviewsUrl(p))}" rel="noopener">Reviews ↗</a></div>
</article>`;
}

// ---------- FAQ built only from facts ----------

function rawMilkRule(country) {
  if (country === 'Scotland') return 'Selling raw drinking milk and raw cream is banned in Scotland, so no raw milk producers are listed here.';
  if (country === 'Ireland') return 'Raw milk can be sold in Ireland by farms approved or registered with the Department of Agriculture, Food and the Marine, with a health advisory on the label. The Food Safety Authority of Ireland advises against drinking it.';
  return 'In ' + country + ' raw cows’ drinking milk may only be sold directly to the consumer by a producer registered with the Food Standards Agency: at the farm gate, from a farm vending machine, at farmers’ markets, from a milk round or online. You will not find it in shops or supermarkets.';
}

function countyFaq(c) {
  const q = [];
  const shops = c.count.farm_shop || 0;
  if (c.country !== 'Ireland') {
    q.push([`How many farm shops are there in ${c.name}?`, shops
      ? `We list ${plural(shops, 'farm_shop')} in ${c.name}${c.total > shops ? ', plus ' + countLine({ ...c.count, farm_shop: 0 }) : ''}. The list comes from OpenStreetMap and the Food Standards Agency and is rebuilt every week.`
      : `No farm shops in ${c.name} are mapped on OpenStreetMap yet. We list ${countLine(c.count)} here. If you know a farm shop in ${c.name}, you can add it.`]);
  }
  const milk = c.items.filter(p => MILK_KINDS.has(p.kind) && p.kind !== 'milk_vending');
  q.push([`Can I buy raw milk in ${c.name}?`, (milk.length
    ? `Yes. ${milk.length === 1 ? 'One seller is' : milk.length + ' sellers are'} listed in ${c.name}: ${listJoin(milk.slice(0, 5).map(p => p.name))}${milk.length > 5 ? ' and others' : ''}. `
    : `No raw milk seller in ${c.name} is listed yet. `) + rawMilkRule(c.country)]);
  if (c.count.milk_vending) {
    q.push([`Are there milk vending machines in ${c.name}?`, `Yes, ${plural(c.count.milk_vending, 'milk_vending')} ${c.count.milk_vending === 1 ? 'is' : 'are'} mapped in ${c.name}. Many sell pasteurised milk, so check the label before you assume it is raw.`]);
  }
  q.push(['Are opening hours up to date?', 'Opening hours come from OpenStreetMap volunteers where they exist. Farm shops change hours with the seasons, so phone or check the shop’s own website before a long trip.']);
  return q;
}

function fishFaq(c) {
  return [
    [`How many fishmongers are there in ${c.name}?`, `We list ${plural(c.total, 'fishmonger')} in ${c.name}, including fish markets, from OpenStreetMap, the Food Standards Agency register and places checked by hand.`],
    ['When is the fish freshest?', 'Fishmongers usually have the widest choice early in the day and later in the week. Many are closed on Sundays and Mondays, so phone ahead.'],
  ];
}

function butcherFaq(c, farm) {
  const q = [[`How many butchers are there in ${c.name}?`, `We list ${plural(c.total, 'butcher')} in ${c.name}, from OpenStreetMap and the Food Standards Agency register of food businesses, rebuilt every week. Small and new butchers are sometimes missing: you can add one for free.`]];
  if (c.top) q.push([`Which butchers in ${c.name} have a 5-star hygiene rating?`, `${c.top} of the ${plural(c.total, 'butcher')} listed in ${c.name} ${c.top === 1 ? 'has' : 'have'} the top food hygiene rating of 5 (very good) from the Food Standards Agency. They are listed first on this page, after any award winners.`]);
  const won = c.items.filter(p => p.awards);
  if (won.length) q.push([`Which butchers in ${c.name} have won awards?`, won.map(p => `${p.name}: ${awardText(p.awards[0])}`).join('. ') + '.']);
  const organic = c.items.filter(p => p.organic).length;
  if (organic) q.push([`Are there organic butchers in ${c.name}?`, `${organic === 1 ? 'One butcher is' : organic + ' butchers are'} tagged as organic on OpenStreetMap. Ask the shop about its certification.`]);
  if (farm && farm.count.farm_shop) q.push([`Where can I buy meat straight from a farm in ${c.name}?`, `${plural(farm.count.farm_shop, 'farm_shop')} ${farm.count.farm_shop === 1 ? 'is' : 'are'} listed in ${c.name}. Many sell their own beef, lamb, pork and poultry. See the farm shop page for ${c.name}.`]);
  q.push(['Are opening hours up to date?', 'Opening hours come from OpenStreetMap volunteers where they exist. Phone the butcher before a special order or a long trip.']);
  return q;
}

const faqHtml = q => `<section class="block faq" id="faq"><h2>Questions</h2>${q.map(([a, b]) => `<details><summary>${esc(a)}</summary><p>${esc(b)}</p></details>`).join('')}</section>`;
const faqLd = q => ({ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: q.map(([a, b]) => ({ '@type': 'Question', name: a, acceptedAnswer: { '@type': 'Answer', text: b } })) });

// ---------- pages ----------

function hub(req, res, sec) {
  const I = index();
  if (!I.places.length) return notReady(req, res);
  const S = SECTIONS[sec];
  const byCountry = COUNTRIES.map(c => ({ ...c, counties: [...I.counties.values()].filter(x => x.sec === sec && x.cslug === c.slug).sort((a, b) => a.name.localeCompare(b.name)) })).filter(c => c.counties.length);
  if (!byCountry.length) return notReady(req, res);
  const total = {};
  I.places.forEach(p => { if (p._sec === sec) total[p.kind] = (total[p.kind] || 0) + 1; });
  const lead = sec === 'farm-shops' ? 'farm_shop' : 'main';
  const body = `<section class="pagehead">
  <p class="eyebrow">Directory</p>
  <h1>${S.hub}</h1>
  <p class="lede">${esc(countLine(total))} across the UK and Ireland. Pick a county to see every listing, on a map and in a list.${sec === 'butchers' ? ' Looking for meat straight from the farm? See <a href="/farm-shops/">farm shops</a> too.' : sec === 'farm-shops' ? ' Looking for a high-street butcher? See <a href="/butchers/">butchers by county</a>.' : ' Also see <a href="/butchers/">butchers</a> and <a href="/farm-shops/">farm shops</a>.'}</p>
  <p class="jump">${byCountry.map(c => `<a href="#${c.slug}">${esc(c.name)}</a>`).join('')}</p>
</section>
${(() => {
  const won = I.places.filter(p => p._sec === sec && p.awards && p._url).sort((x, y) => (y.awards[0].year || 0) - (x.awards[0].year || 0) || x.name.localeCompare(y.name));
  return won.length ? `<section class="block" id="award-winners"><div class="rhead"><h2>Award-winning and recommended ${S.many}</h2><span class="n">${won.length}</span></div>
  <p class="muted">Named in published awards, guides or local listings. Each listing links to its source.</p>
  <ul class="near">${won.map(p => `<li><a href="${esc(p._url)}"><b>${esc(p.name)}</b><small>${esc(p.town || p._countyName)} · ${esc(awardText(p.awards[0]))}</small></a></li>`).join('')}</ul></section>` : '';
})()}
${byCountry.map(c => `<section class="block" id="${c.slug}">
  <div class="rhead"><h2><a href="/${sec}/${c.slug}/">${esc(c.name)}</a></h2><span class="n">${c.counties.reduce((a, x) => a + x.total, 0)} listings</span></div>
  <ul class="county-grid">${c.counties.map(x => `<li><a href="${x.url}"><b>${esc(x.name)}</b><small>${lead !== 'main' && x.count.farm_shop ? plural(x.count.farm_shop, 'farm_shop') : x.total + (x.total === 1 ? ' listing' : ' listings')}${x.milk ? ' · ' + x.milk + ' milk' : ''}${x.awards ? ' · ' + x.awards + ' recommended' : ''}${sec === 'butchers' && x.top ? ' · ' + x.top + ' rated 5' : ''}</small></a></li>`).join('')}</ul>
</section>`).join('')}`;
  res.send(frame(req, {
    title: `${S.name} by County: UK and Ireland Directory | ${BRAND}`,
    description: `Browse ${countLine(total)} county by county across England, Wales, Scotland, Northern Ireland and Ireland.`.slice(0, 160),
    section: '/' + sec + '/', crumbs: [['Home', '/farmshops/'], [S.name, '/' + sec + '/']], body,
  }));
}

function countryPage(req, res, sec) {
  const I = index();
  if (!I.places.length) return notReady(req, res);
  const S = SECTIONS[sec];
  const c = COUNTRIES.find(x => x.slug === req.params.country);
  if (!c) return notFound(req, res);
  const counties = [...I.counties.values()].filter(x => x.sec === sec && x.cslug === c.slug).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  if (!counties.length) return notFound(req, res, 'Nothing is listed for ' + c.name + ' yet.');
  const total = {};
  counties.forEach(x => KIND_ORDER.forEach(k => { if (x.count[k]) total[k] = (total[k] || 0) + x.count[k]; }));
  const what = sec !== 'farm-shops' ? S.name : (c.slug === 'ireland' && !total.farm_shop ? 'Raw milk' : 'Farm shops');
  const pts = counties.flatMap(x => x.items).filter(p => HAS_PAGE(p.kind)).map(mapPoint);
  const body = `<section class="pagehead">
  <p class="eyebrow">${esc(c.name)}</p>
  <h1>${what} in ${esc(c.name)}.</h1>
  <p class="lede">${esc(countLine(total))} in ${counties.length} ${c.slug === 'ireland' ? 'counties' : 'counties and council areas'}.</p>
</section>
<div class="pmap" id="pmap" role="region" aria-label="Map of listings in ${esc(c.name)}"></div>
<section class="block">
  <h2>Pick a ${c.slug === 'ireland' ? 'county' : 'county or area'}</h2>
  <ul class="county-grid">${counties.map(x => `<li><a href="${x.url}"><b>${esc(x.name)}</b><small>${esc(countLine(x.count))}</small></a></li>`).join('')}</ul>
</section>
${sec === 'farm-shops' ? `<section class="block"><h2>Raw milk rules in ${esc(c.name)}</h2><p>${esc(rawMilkRule(c.name))}</p></section>` : ''}`;
  res.send(frame(req, {
    title: `${what} in ${c.name}: ${counties.length} Areas on a Map | ${BRAND}`,
    description: `${countLine(total)} in ${c.name}, sorted by county, with maps, phone numbers and directions.`.slice(0, 160),
    section: '/' + sec + '/', crumbs: [['Home', '/farmshops/'], [S.name, '/' + sec + '/'], [c.name, '/' + sec + '/' + c.slug + '/']],
    body, map: { pts },
  }));
}

function countyPage(req, res, sec) {
  const I = index();
  if (!I.places.length) return notReady(req, res);
  const S = SECTIONS[sec];
  const c = I.counties.get(sec + '/' + req.params.country + '/' + req.params.county);
  if (!c) return notFound(req, res, 'We have no listings for that area.');
  const other = I.counties.get((sec === 'butchers' ? 'farm-shops' : 'butchers') + '/' + c.cslug + '/' + c.slug);
  const near = [...I.counties.values()].filter(x => x !== c && x.sec === sec).map(x => ({ x, d: miles(c, x) })).sort((a, b) => a.d - b.d).slice(0, 8).map(o => o.x);
  const groups = KIND_ORDER.filter(k => c.count[k]).map(k => ({ k, items: c.items.filter(p => p.kind === k) }));
  const lead = sec !== 'farm-shops' ? S.name : c.count.farm_shop ? 'Farm shops' : (c.country === 'Ireland' || c.milk ? 'Raw milk and farms' : 'Farms');
  const faq = sec === 'butchers' ? butcherFaq(c, other) : sec === 'fishmongers' ? fishFaq(c) : countyFaq(c);
  const body = `<section class="pagehead">
  <p class="eyebrow">${esc(c.country)}</p>
  <h1>${lead} in ${esc(c.name)}.</h1>
  <p class="lede">${esc(countLine(c.count))} in ${esc(c.name)}, with directions and contact details where we have them.</p>
  ${groups.length > 1 ? `<p class="jump">${groups.map(g => `<a href="#${g.k}">${esc(KINDS[g.k].many[0].toUpperCase() + KINDS[g.k].many.slice(1))} (${g.items.length})</a>`).join('')}</p>` : ''}
</section>
<div class="pmap" id="pmap" role="region" aria-label="Map of listings in ${esc(c.name)}"></div>
${groups.map(g => `<section class="results" id="${g.k}">
  <div class="rhead"><h2>${esc(KINDS[g.k].many[0].toUpperCase() + KINDS[g.k].many.slice(1))}</h2><span class="n">${g.items.length}</span></div>
  ${g.k === 'farm' ? '<p class="muted note">Farms registered with the Food Standards Agency as food businesses. Many sell only to trade: phone before visiting.</p>' : ''}
  ${g.items.map(p => card(p, HAS_PAGE(p.kind))).join('')}
</section>`).join('')}
${other ? `<p class="callout cta"><b>${other.sec === 'butchers' ? 'Butchers' : 'Farm shops'} in ${esc(c.name)}</b>${other.sec === 'butchers' ? `${plural(other.total, 'butcher')} also listed in ${esc(c.name)}.` : `${esc(countLine(other.count))} also listed in ${esc(c.name)}.`} <a href="${other.url}">See them →</a></p>` : ''}
${faqHtml(faq)}
${near.length ? '' : '<!-- no nearby areas -->'}<section class="block"${near.length ? '' : ' hidden'}><h2>Nearby</h2><ul class="county-grid">${near.map(x => `<li><a href="${x.url}"><b>${esc(x.name)}</b><small>${esc(x.country)} · ${x.total} listings</small></a></li>`).join('')}</ul></section>
<section class="callout cta"><b>Missing a ${S.one} in ${esc(c.name)}?</b><p>Tell us about it and we’ll add it at the next rebuild. <a href="/add-your-farm-shop/?county=${encodeURIComponent(c.name)}">Add a listing →</a></p></section>`;
  const listLd = { '@context': 'https://schema.org', '@type': 'ItemList', name: `${lead} in ${c.name}`, numberOfItems: c.items.filter(p => p._url).length,
    itemListElement: c.items.filter(p => p._url).slice(0, 100).map((p, i) => ({ '@type': 'ListItem', position: i + 1, url: siteUrl(req) + p._url, name: p.name })) };
  res.send(frame(req, {
    title: `${lead} in ${c.name} (${c.total}) – Map & Directions | ${BRAND}`,
    description: `${countLine(c.count)} in ${c.name}. See them on a map with phone numbers, websites and directions.`.slice(0, 160),
    section: '/' + sec + '/', crumbs: [['Home', '/farmshops/'], [S.name, '/' + sec + '/'], [c.country, '/' + sec + '/' + c.cslug + '/'], [c.name, c.url]],
    body, jsonld: [listLd, faqLd(faq)], map: { pts: c.items.map(mapPoint) },
  }));
}

function placePage(req, res, sec) {
  const I = index();
  if (!I.places.length) return notReady(req, res);
  const S = SECTIONS[sec];
  const url = `/${sec}/${req.params.country}/${req.params.county}/${req.params.place}/`;
  const p = I.byUrl.get(url);
  if (!p) {
    const c = I.counties.get(sec + '/' + req.params.country + '/' + req.params.county);
    if (c) return res.redirect(301, c.url); // a closed or renamed listing: send people (and links) to its county
    return notFound(req, res);
  }
  const c = I.counties.get(p._sec + '/' + p._cslug + '/' + p._countySlug);
  const k = KINDS[p.kind];
  const milk = milkOf(p);
  const where = [p.address, p.town, p.postcode].filter(Boolean).join(', ');
  const tel = String(p.phone || '').replace(/[^\d+]/g, '');
  const nearby = I.places.filter(x => x !== p && x._url).map(x => ({ x, d: miles(p, x) })).sort((a, b) => a.d - b.d).slice(0, 8);
  const src = [];
  if (p.sources.includes('osm')) src.push('<a href="https://www.openstreetmap.org/' + esc(String(p.id).replace(/^osm-(\w+)-(\d+)$/, '$1/$2')) + '" rel="noopener nofollow">OpenStreetMap</a> (you can correct it there too)');
  if (p.sources.includes('fsa')) src.push('the Food Standards Agency register of raw drinking milk producers');
  if (p.sources.includes('fhrs')) src.push(`the Food Standards Agency food hygiene register${p.hygiene && p.hygiene.id ? ` (<a href="${esc(hygUrl(p.hygiene))}" rel="noopener">see the inspection record</a>)` : ''}`);
  if (p.sources.includes('getrawmilk') && /^https:\/\/getrawmilk\.com\//.test(p.sourceUrl || '')) src.push(`<a href="${esc(p.sourceUrl)}" rel="noopener nofollow">its listing on getrawmilk.com</a>`);
  const facts = [
    ['Type', esc(k.label)],
    p.awards && ['Awards', awardsHtml(p.awards)],
    p.verified && ['Verified', esc(verifiedText(p))],
    p.hygiene && ['Food hygiene', `<a href="${esc(hygUrl(p.hygiene))}" rel="noopener">${esc(hygText(p.hygiene))}</a>${p.hygiene.date ? ` <small class="muted">inspected ${esc(fmtDate(p.hygiene.date))}${p.hygiene.authority ? ' by ' + esc(p.hygiene.authority) : ''}</small>` : ''}`],
    where && ['Address', esc(where)],
    tel && ['Phone', `<a href="tel:${esc(tel)}">${esc(p.phone)}</a>`],
    httpUrl(p.website) && ['Website', `<a href="${esc(p.website)}" rel="noopener nofollow ugc">${esc(p.website.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''))}</a>`],
    p.email && /^[^@\s]+@[^@\s]+$/.test(p.email) && ['Email', `<a href="mailto:${esc(p.email)}">${esc(p.email)}</a>`],
    p.hours && ['Opening hours', `<code>${esc(p.hours)}</code><br><small class="muted">As mapped on OpenStreetMap. Check before you go.</small>`],
    p.species && ['Animals', esc(p.species)],
    milk && ['Milk', `${esc(milk.raw)}. ${esc(milk.note)}`],
    p.organic && ['Organic', 'Yes, according to OpenStreetMap'],
    ['Location', esc(PREC[p.precision] || (p.approx ? 'Approximate' : 'Exact point'))],
  ].filter(Boolean);
  const intro = `${esc(p.name)} is ${isAward(p) ? 'an award-winning' : (p.awards ? 'a recommended' : 'a')} ${k.one} in ${p.town ? esc(p.town) + ', ' : ''}${esc(p._countyName)}.${p.awards ? ' ' + esc(awardText(p.awards[0])) + '.' : ''}`;
  const body = `<section class="pagehead place">
  <p class="eyebrow">${p.awards ? badgeText(p) + ' · ' : ''}${esc(k.label)} · ${esc(p._countyName)}</p>
  <h1>${esc(p.name)}</h1>
  <p class="lede">${intro}${p.description ? ' ' + esc(p.description.replace(/([^.!?])$/, '$1.')) : ''}</p>
  <p class="actions"><a class="btn solid" href="https://www.google.com/maps/dir/?api=1&amp;destination=${mapsDest(p)}" rel="noopener">Directions</a>${tel ? `<a class="btn" href="tel:${esc(tel)}">Call</a>` : ''}${httpUrl(p.website) ? `<a class="btn" href="${esc(p.website)}" rel="noopener nofollow ugc">Website ↗</a>` : ''}<a class="btn" href="${esc(reviewsUrl(p))}" rel="noopener">Reviews on Google ↗</a></p>
</section>
<div class="split">
  <dl class="facts">${facts.map(([a, b]) => `<div><dt>${a}</dt><dd>${b}</dd></div>`).join('')}</dl>
  <div class="pmap small" id="pmap" role="region" aria-label="Map showing ${esc(p.name)}"></div>
</div>
${p.approx ? `<p class="callout"><b>Approximate location</b>${p.sources.includes('fsa') ? 'The Food Standards Agency lists only the town and postcode area for this producer.' : 'This listing is placed by town, not by its exact address, because we could not match it to an official register yet.'} Contact the seller to confirm where and when you can buy.</p>` : ''}
${MILK_KINDS.has(p.kind) ? `<section class="block"><h2>Buying raw milk in ${esc(p._country)}</h2><p>${esc(rawMilkRule(p._country))}</p></section>` : ''}
<section class="block"><h2>Nearby</h2><ul class="near">${nearby.map(({ x, d }) => `<li><a href="${esc(x._url)}"><b>${esc(x.name)}</b><small>${esc(KINDS[x.kind].label)} · ${d < 10 ? d.toFixed(1) : Math.round(d)} miles · ${esc(x.town || x._countyName)}</small></a></li>`).join('')}</ul>
<p><a href="${c.url}">All ${c.total} listings in ${esc(c.name)} →</a></p></section>
<section class="block source"><h2>Where this comes from</h2><p>This listing comes from ${listJoin(src) || 'public data'}. ${p.updated ? 'Source last updated ' + esc(p.updated) + '. ' : ''}Is it wrong, or is this your business? <a href="/add-your-farm-shop/?listing=${encodeURIComponent(p._url)}">Correct or claim it</a>.</p></section>`;
  const base = siteUrl(req);
  const ld = {
    '@context': 'https://schema.org', '@type': p.kind === 'butcher' ? 'ButcherShop' : (p.kind === 'farm_shop' || p.kind === 'stockist' ? 'Store' : 'LocalBusiness'),
    '@id': base + p._url, name: p.name, url: base + p._url,
    ...(p.description ? { description: p.description } : {}),
    ...(tel ? { telephone: p.phone } : {}),
    ...(httpUrl(p.website) ? { sameAs: [p.website] } : {}),
    address: { '@type': 'PostalAddress', ...(p.address ? { streetAddress: p.address } : {}), ...(p.town ? { addressLocality: p.town } : {}), addressRegion: p._countyName, ...(p.postcode ? { postalCode: p.postcode } : {}), addressCountry: p._country === 'Ireland' ? 'IE' : 'GB' },
    ...(isAward(p) ? { award: p.awards.filter(a => a.type !== 'guide').map(awardText) } : {}),
    ...(p.approx ? {} : { geo: { '@type': 'GeoCoordinates', latitude: p.lat, longitude: p.lon } }),
  };
  res.send(frame(req, {
    title: `${p.name}, ${p.town || p._countyName} – ${k.label} | ${BRAND}`,
    description: `${p.name}: ${k.one} in ${[p.town, p._countyName].filter(Boolean).join(', ')}. ${where ? 'Address, ' : ''}${tel ? 'phone, ' : ''}map and directions.${p.description ? ' ' + p.description : ''}`.slice(0, 160),
    section: '/' + sec + '/', crumbs: [['Home', '/farmshops/'], [S.name, '/' + sec + '/'], [p._country, '/' + sec + '/' + p._cslug + '/'], [p._countyName, c.url], [p.name, p._url]],
    body, jsonld: [ld], map: { pts: [mapPoint(p), ...nearby.map(n => mapPoint(n.x))], focus: 0 },
  }));
}

function rawMilkHub(req, res) {
  const I = index();
  if (!I.places.length) return notReady(req, res);
  const list = [...I.counties.values()].filter(c => c.sec === 'farm-shops' && c.milk).sort((a, b) => a.country.localeCompare(b.country) || b.milk - a.milk || a.name.localeCompare(b.name));
  const by = COUNTRIES.map(c => ({ ...c, items: list.filter(x => x.cslug === c.slug) }));
  const total = list.reduce((a, c) => a + c.milk, 0);
  const pts = I.places.filter(p => MILK_KINDS.has(p.kind)).map(mapPoint);
  const faq = [
    ['Is raw milk legal in the UK?', 'Yes in England, Wales and Northern Ireland, but only sold directly to the consumer by a producer registered with the Food Standards Agency. It is banned in Scotland.'],
    ['Where can I buy raw milk?', 'At the farm gate, from a vending machine on the farm, at farmers’ markets, from a milk round or by direct online sale. Shops and supermarkets may not sell it in the UK.'],
    ['Is milk from a vending machine raw?', 'Not always. Many farm vending machines sell pasteurised milk. Read the label on the machine: raw milk must carry a health warning.'],
    ['Can I buy raw milk in Ireland?', rawMilkRule('Ireland')],
  ];
  const body = `<section class="pagehead">
  <p class="eyebrow">Raw drinking milk</p>
  <h1>Raw milk near you.</h1>
  <p class="lede">${total} raw milk producers, stockists and milk vending machines in ${list.length} counties of the UK and Ireland.</p>
</section>
<div class="pmap" id="pmap" role="region" aria-label="Map of raw milk sources"></div>
${by.map(c => `<section class="block"><h2>${esc(c.name)}</h2>${c.items.length ? `<ul class="county-grid">${c.items.map(x => `<li><a href="${x.url}#${x.count.raw_milk ? 'raw_milk' : (x.count.stockist ? 'stockist' : 'milk_vending')}"><b>${esc(x.name)}</b><small>${x.milk} ${x.milk === 1 ? 'source' : 'sources'}</small></a></li>`).join('')}</ul>` : `<p>${esc(rawMilkRule(c.name))}</p>`}</section>`).join('')}
${faqHtml(faq)}`;
  res.send(frame(req, {
    title: `Raw Milk Near Me: ${total} Farms & Vending Machines in the UK and Ireland | ${BRAND}`,
    description: `Find raw milk producers, stockists and milk vending machines by county across the UK and Ireland, with the rules for buying raw milk.`,
    section: '/raw-milk/', crumbs: [['Home', '/farmshops/'], ['Raw milk', '/raw-milk/']], body, jsonld: [faqLd(faq)], map: { pts },
  }));
}

// ---------- add / correct a listing ----------

const SUBMISSIONS = process.env.FARMSHOPS_SUBMISSIONS || path.join(__dirname, '..', '..', 'data', 'submissions.jsonl');
const recent = new Map(); // ip -> timestamps, a simple rate limit

function addForm(req, res, o = {}) {
  const v = o.values || {};
  const pre = req.query || {};
  const val = n => esc(v[n] != null ? v[n] : (n === 'county' ? pre.county : n === 'listing' ? pre.listing : '') || '');
  const kinds = [['farm_shop', 'Farm shop'], ['butcher', 'Butcher'], ['fishmonger', 'Fishmonger or fish market'], ['raw_milk', 'Farm selling raw milk'], ['milk_vending', 'Milk vending machine'], ['stockist', 'Shop or delivery point for farm produce'], ['other', 'Something else']];
  const body = o.done ? `<section class="pagehead"><p class="eyebrow">Thank you</p><h1>Got it.</h1><p class="lede">We’ll check the details and add them at the next weekly rebuild. If you gave an email address we may contact you to confirm.</p><p><a class="btn" href="/farm-shops/">Back to the directory</a></p></section>`
    : `<section class="pagehead"><p class="eyebrow">For farms and shops</p><h1>Add or correct a listing.</h1><p class="lede">Free, and it takes two minutes. Listings are checked by hand before they go live.</p></section>
${o.error ? `<p class="callout error" role="alert"><b>Please check the form</b>${esc(o.error)}</p>` : ''}
<form class="addform" method="post" action="/add-your-farm-shop/">
  <input type="hidden" name="listing" value="${val('listing')}">
  <div class="hp" aria-hidden="true"><label>Leave this empty <input name="company_site" tabindex="-1" autocomplete="off"></label></div>
  <div class="grid2">
    <div class="full"><label for="f-name">Business name *</label><input id="f-name" name="name" required maxlength="120" value="${val('name')}"></div>
    <div><label for="f-kind">What is it? *</label><select id="f-kind" name="kind">${kinds.map(([a, b]) => `<option value="${a}"${v.kind === a ? ' selected' : ''}>${b}</option>`).join('')}</select></div>
    <div><label for="f-county">County</label><input id="f-county" name="county" maxlength="80" value="${val('county')}"></div>
    <div class="full"><label for="f-address">Address</label><input id="f-address" name="address" maxlength="200" value="${val('address')}"></div>
    <div><label for="f-town">Town or village *</label><input id="f-town" name="town" required maxlength="80" value="${val('town')}"></div>
    <div><label for="f-postcode">Postcode or Eircode</label><input id="f-postcode" name="postcode" maxlength="10" value="${val('postcode')}"></div>
    <div><label for="f-website">Website</label><input id="f-website" name="website" type="url" maxlength="200" placeholder="https://" value="${val('website')}"></div>
    <div><label for="f-phone">Phone</label><input id="f-phone" name="phone" type="tel" maxlength="30" value="${val('phone')}"></div>
    <div class="full"><label for="f-sells">What do you sell?</label><textarea id="f-sells" name="sells" rows="3" maxlength="600" placeholder="Eggs, beef, raw milk, vegetables, Christmas trees…">${val('sells')}</textarea></div>
    <div class="full"><label for="f-hours">Opening hours</label><input id="f-hours" name="hours" maxlength="200" placeholder="Tue–Sat 9–5, Sun 10–4" value="${val('hours')}"></div>
    <div class="full"><label for="f-note">Anything else (corrections, closed shop, etc.)</label><textarea id="f-note" name="note" rows="3" maxlength="1000">${val('note')}</textarea></div>
    <div><label for="f-email">Your email *</label><input id="f-email" name="email" type="email" required maxlength="120" value="${val('email')}"></div>
    <div class="check"><label><input type="checkbox" name="owner" value="yes"${v.owner ? ' checked' : ''}> I own or run this business</label></div>
  </div>
  <p class="muted small">We use your email only to check this listing. It is never shown on the site.</p>
  <button class="btn solid" type="submit">Send listing</button>
</form>`;
  res.status(o.status || 200).send(frame(req, {
    title: `Add Your Farm Shop for Free | ${BRAND}`,
    description: 'Add a farm shop, raw milk farm or milk vending machine to the UK and Ireland directory, or correct an existing listing. Free.',
    section: '/add-your-farm-shop/', crumbs: [['Home', '/farmshops/'], ['Add a farm', '/add-your-farm-shop/']], body, noindex: !!(o.done || o.error),
  }));
}

function submit(req, res) {
  const b = req.body || {};
  if (b.company_site) return addForm(req, res, { done: true }); // a bot filled the hidden field: pretend it worked
  const ip = String(req.ip || ''); // with 'trust proxy' set, this is the real visitor address (a forged header cannot change it)
  const now = Date.now();
  const hits = (recent.get(ip) || []).filter(t => now - t < 3600e3);
  if (hits.length >= 10) return addForm(req, res, { status: 429, values: b, error: 'Too many listings sent from here in the last hour. Please try again later.' });
  const s = k => String(b[k] == null ? '' : b[k]).replace(/\s+/g, ' ').trim();
  const entry = {
    at: new Date().toISOString(), name: s('name').slice(0, 120), kind: s('kind').slice(0, 20), address: s('address').slice(0, 200), town: s('town').slice(0, 80),
    county: s('county').slice(0, 80), postcode: s('postcode').toUpperCase().slice(0, 10), website: s('website').slice(0, 200), phone: s('phone').slice(0, 30),
    sells: s('sells').slice(0, 600), hours: s('hours').slice(0, 200), note: s('note').slice(0, 1000), email: s('email').slice(0, 120), owner: b.owner === 'yes', listing: s('listing').slice(0, 300),
  };
  if (!entry.name || !entry.town) return addForm(req, res, { status: 400, values: b, error: 'Business name and town are required.' });
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(entry.email)) return addForm(req, res, { status: 400, values: b, error: 'Please give a valid email address so we can check the listing.' });
  if (entry.website && !httpUrl(entry.website)) entry.website = 'https://' + entry.website;
  hits.push(now); recent.set(ip, hits);
  if (recent.size > 10000) recent.clear(); // memory stays bounded
  try {
    fs.mkdirSync(path.dirname(SUBMISSIONS), { recursive: true });
    let size = 0; try { size = fs.statSync(SUBMISSIONS).size; } catch { /* first one */ }
    if (size > 5 * 1024 * 1024) throw new Error('submissions file is full (5 MB): export and empty it');
    fs.appendFileSync(SUBMISSIONS, JSON.stringify(entry) + '\n');
  } catch (e) { console.error('[farmshops] could not save submission:', e.message); }
  console.log('[farmshops] new listing submission:', entry.name, '-', entry.town); // also lands in the host's logs
  addForm(req, res, { done: true });
}

// Owner-only access: ADMIN_KEY must be set (16+ characters) and sent as the x-admin-key header or ?key=.
// Compared in constant time; anything wrong looks like a missing page.
function isAdmin(req) {
  const key = process.env.ADMIN_KEY || '';
  if (key.length < 16) return false;
  const given = String(req.get('x-admin-key') || (req.query && req.query.key) || '');
  return given.length === key.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(key));
}

function adminSubmissions(req, res) {
  res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' });
  if (!isAdmin(req)) return res.status(404).send('Not found');
  let rows = [];
  try { rows = fs.readFileSync(SUBMISSIONS, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)).reverse(); } catch { /* none yet */ }
  if (req.query.format === 'json') return res.json(rows);
  const cols = ['at', 'name', 'kind', 'town', 'county', 'postcode', 'website', 'phone', 'email', 'owner', 'sells', 'hours', 'note', 'listing'];
  res.set('X-Robots-Tag', 'noindex').send(frame(req, {
    title: 'Submissions', description: 'Listing submissions', noindex: true,
    body: `<section class="pagehead"><h1>Submissions (${rows.length})</h1><p class="muted">Stored in ${esc(path.basename(SUBMISSIONS))}. On a host without a persistent disk this file is lost on every deploy: export it with <code>&amp;format=json</code>.</p></section>
<div class="tablewrap"><table class="subs"><thead><tr>${cols.map(c => `<th>${c}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${cols.map(c => `<td>${esc(c === 'at' ? r[c].slice(0, 16).replace('T', ' ') : r[c])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`,
  }));
}

// ---------- sitemap entries ----------

function sitemapUrls() {
  const I = index();
  const lastmod = (I.generatedAt || new Date().toISOString()).slice(0, 10);
  const out = [['/farmshops/', '1.0'], ['/farm-shops/', '0.9'], ['/butchers/', '0.9'], ['/fishmongers/', '0.9'], ['/raw-milk/', '0.9'], ['/farmshops/raw-milk.html', '0.7'], ['/farmshops/ireland.html', '0.7'], ['/farmshops/map.html', '0.6'], ['/add-your-farm-shop/', '0.5']];
  Object.keys(SECTIONS).forEach(sec => COUNTRIES.forEach(c => { if ([...I.counties.values()].some(x => x.sec === sec && x.cslug === c.slug)) out.push(['/' + sec + '/' + c.slug + '/', '0.8']); }));
  I.counties.forEach(c => out.push([c.url, '0.8']));
  I.places.forEach(p => { if (p._url) out.push([p._url, '0.6']); });
  return out.map(([u, pr]) => ({ url: u, priority: pr, lastmod }));
}

function mount(app) {
  // One canonical address per page: always with the trailing slash. Must come before the page routes,
  // because Express matches '/farm-shops/england' to '/farm-shops/:country/' as well.
  app.get(/^\/(farm-shops|butchers|fishmongers|raw-milk|add-your-farm-shop)(\/.*[^/])?$/, (req, res) => res.redirect(301, req.path + '/' + req.url.slice(req.path.length)));
  for (const sec of Object.keys(SECTIONS)) {
    const on = fn => (req, res) => fn(req, res, sec);
    app.get('/' + sec + '/', on(hub));
    app.get('/' + sec + '/:country/', on(countryPage));
    app.get('/' + sec + '/:country/:county/', on(countyPage));
    app.get('/' + sec + '/:country/:county/:place/', on(placePage));
  }
  app.get('/raw-milk/', rawMilkHub);
  app.get('/add-your-farm-shop/', (req, res) => addForm(req, res));
  app.post('/add-your-farm-shop/', submit);
  app.get('/admin/submissions', adminSubmissions);
  app.get('/api/farmshops', (req, res) => {
    const I = index();
    if (!I.apiUk) return res.status(503).json({ error: 'Farm-shop data is being prepared. Try again in a few minutes.' });
    res.set('Cache-Control', 'public, max-age=3600').type('application/json').send(I.apiUk);
  });
  app.get('/api/farmshops-ie', (req, res) => {
    const I = index();
    if (!I.apiIe) return res.status(503).json({ error: 'Farm-shop data is being prepared. Try again in a few minutes.' });
    res.set('Cache-Control', 'public, max-age=3600').type('application/json').send(I.apiIe);
  });
}

module.exports = { mount, sitemapUrls, isAdmin, _t: { slugify, buildIndex, milkOf } };
