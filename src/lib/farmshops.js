// Farm-shop dataset for the United Kingdom: England, Wales, Scotland and Northern Ireland.
//   Farm shops, butchers + milk vending machines: OpenStreetMap (Overpass API)
//   Raw drinking milk producers:        Food Standards Agency register (data.gov.uk, OGL v3)
//   Regions / geocoding:                postcodes.io (free, no key)
// build() fetches everything, merges it and writes data/farmshops.json.
// Each source fails on its own: if one is down, the previous data for it is kept.

const fs = require('fs');
const path = require('path');
const fetch = require('node-fetch');

const DATA_FILE = process.env.FARMSHOPS_FILE || path.join(__dirname, '..', '..', 'data', 'farmshops.json');
const UA = 'FarmShopFinder/1.0 (contact: lyngbaek-tech.onrender.com)';

// Public Overpass servers are often at capacity, so we try several, twice.
const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];
// The whole UK (ISO3166-1=GB). The name-based selector is a fallback if that ever returns nothing.
const AREA_SELECTORS = ['["ISO3166-1"="GB"]["admin_level"="2"]', '["name:en"="United Kingdom"]["admin_level"="2"]'];
const UK = ['England', 'Wales', 'Scotland', 'Northern Ireland'];
// Three separate downloads, so one that times out cannot take the others down with it.
// part: tells the previous build's entries apart, so a failed part keeps its own old data.
const OSM_PARTS = [
  { part: 'farm', label: 'farm shops and milk vending machines', min: 100, body: 'nwr["shop"="farm"](area.a);\n  nwr["vending"="milk"](area.a);' },
  { part: 'butcher', label: 'butchers', min: 100, body: 'nwr["shop"="butcher"](area.a);' },
  { part: 'fish', label: 'fishmongers', min: 30, body: 'nwr["shop"="seafood"](area.a);' },
  // Farm shops tagged as something else (deli, greengrocer, convenience) but named "... Farm Shop".
  { part: 'named', label: 'shops named "farm shop"', min: 10, body: 'nwr["shop"]["shop"!="farm"]["shop"!="butcher"]["name"~"farm ?shop",i](area.a);' },
];
const osmQuery = body => sel => `[out:json][timeout:180];
area${sel}->.a;
(
  ${body}
);
out center tags;`;
const ROUNDS = Number(process.env.FARMSHOPS_ROUNDS || 2);
const OSM_TIMEOUT = Number(process.env.FARMSHOPS_OSM_TIMEOUT || 200000);
const CKAN_PACKAGE = 'https://ckan.publishing.service.gov.uk/api/3/action/package_show?id=raw-drinking-milk-premises-in-england-wales-and-northern-ireland';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const clean = s => (s == null ? '' : String(s).replace(/\s+/g, ' ').trim());
const round = n => Math.round(n * 1e5) / 1e5;

async function request(url, opts = {}, tries = 3) {
  const { timeout = 60000, headers = {}, ...rest } = opts;
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { ...rest, timeout, headers: { 'User-Agent': UA, ...headers } });
      if (res.ok) return res;
      last = new Error(`${res.status} ${res.statusText} (${url})`);
      if (res.status !== 429 && res.status < 500) break; // 4xx other than 429: retrying will not help
    } catch (e) { last = e; }
    if (i < tries - 1) await sleep(1500 * 2 ** i);
  }
  throw last;
}

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}

function safeUrl(u) {
  u = clean(u);
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.href : ''; } catch { return ''; }
}

// ---------- OpenStreetMap ----------

// Runs one Overpass query against each public server in turn, in rounds. Returns the elements, or throws the last error.
// selectors: the area selectors to try in order; query: selector -> query text; min: fewer elements than this counts as a failure.
async function overpass(selectors, query, min) {
  let last;
  for (const sel of selectors) {
    let gotFew = false;
    for (let round_ = 0; round_ < ROUNDS && !gotFew; round_++) {
      for (const base of OVERPASS) {
        try {
          const res = await request(base, {
            method: 'POST',
            body: 'data=' + encodeURIComponent(query(sel)),
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            timeout: OSM_TIMEOUT,
          }, 1);
          const json = await res.json();
          const n = json && Array.isArray(json.elements) ? json.elements.length : 0;
          if (n >= min) return json.elements;
          last = new Error(`Overpass returned ${n} elements for ${sel}` + (json && json.remark ? ': ' + json.remark : ''));
          if (!(json && json.remark)) { gotFew = true; break; } // a clean empty answer: try the next selector
        } catch (e) { last = e; console.warn('[farmshops] overpass', base, '-', e.message); }
      }
      if (!gotFew && round_ < ROUNDS - 1) await sleep(20000);
    }
  }
  throw last;
}

const fetchOsm = (part = OSM_PARTS[0]) => overpass(AREA_SELECTORS, osmQuery(part.body), part.min);

// A short plain-English line from the tags OpenStreetMap often carries for butchers (only what the tags say).
function butcherNotes(t) {
  const notes = [];
  if (t.butcher && !/^(yes|no)$/i.test(t.butcher)) notes.push('Speciality: ' + t.butcher.replace(/[_;]+/g, ' '));
  if (/^(yes|only)$/.test(t['diet:halal'] || '')) notes.push('Halal');
  if (/^(yes|only)$/.test(t['diet:kosher'] || '')) notes.push('Kosher');
  if (t.delivery === 'yes') notes.push('Delivers');
  return notes.join('. ');
}

function normaliseOsm(elements) {
  const out = [];
  for (const el of elements) {
    const t = el.tags || {};
    const lat = el.lat != null ? el.lat : el.center && el.center.lat;
    const lon = el.lon != null ? el.lon : el.center && el.center.lon;
    if (typeof lat !== 'number' || typeof lon !== 'number') continue;
    const vending = t.vending === 'milk';
    const butcher = t.shop === 'butcher';
    const name = clean(t.name || t.brand || t.operator) || (vending ? 'Milk vending machine' : '');
    if (!name) continue; // an unnamed farm shop is not useful to a visitor
    const street = [t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' ');
    out.push({
      id: `osm-${el.type}-${el.id}`,
      kind: vending ? 'milk_vending' : butcher ? 'butcher' : t.shop === 'seafood' ? 'fishmonger' : 'farm_shop',
      name,
      address: clean([street || t['addr:place'], t['addr:suburb']].filter(Boolean).join(', ')),
      town: clean(t['addr:city'] || t['addr:town'] || t['addr:village']),
      postcode: clean(t['addr:postcode']).toUpperCase(),
      lat: round(lat), lon: round(lon),
      phone: clean(t.phone || t['contact:phone']),
      website: safeUrl(t.website || t['contact:website'] || t.url),
      hours: clean(t.opening_hours),
      organic: t.organic === 'yes' || t.organic === 'only',
      description: clean(t.description) || (butcher ? butcherNotes(t) : ''),
      approx: false,
      sources: ['osm'],
    });
  }
  return out;
}

// The same shop is often mapped twice (a point and a building outline). Keep the first.
function dedupe(list) {
  const seen = new Set();
  return list.filter(s => {
    const key = s.kind + '|' + s.name.toLowerCase() + '|' + s.lat.toFixed(3) + '|' + s.lon.toFixed(3);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// ---------- FSA raw drinking milk register ----------

async function latestRdmResource() {
  const j = await (await request(CKAN_PACKAGE)).json();
  const date = r => String(r.datafile_date || r['datafile-date'] || r.created || '');
  const files = (j.result.resources || []).filter(r => /csv/i.test(r.format || '') || /\.csv/i.test(r.url || ''));
  files.sort((a, b) => date(b).localeCompare(date(a)));
  if (!files.length) throw new Error('No CSV resource in the FSA dataset');
  return { url: files[0].url, name: files[0].name, date: date(files[0]).slice(0, 10) };
}

function parseCsv(text) {
  text = text.replace(/^﻿/, '');
  const rows = [];
  let row = [], cur = '', quoted = false;
  const endRow = () => { row.push(cur); cur = ''; if (row.some(x => x !== '')) rows.push(row); row = []; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else quoted = false; } else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; endRow(); }
    else cur += c;
  }
  endRow();
  if (!rows.length) return [];
  const head = rows.shift().map(h => h.trim());
  return rows.map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] == null ? '' : r[i]).trim()])));
}

const pick = (r, re) => { const k = Object.keys(r).find(x => re.test(x)); return k ? clean(r[k]) : ''; };
const FULL_PC = /^[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2}$/;
const OUTCODE = /^[A-Z]{1,2}\d[A-Z\d]?$/;
const outwardOf = pc => pc.replace(/\s+/g, '').replace(/\d[A-Z]{2}$/, '');

function normaliseRdm(rows) {
  const out = [];
  for (const r of rows) {
    const name = pick(r, /^trading.?name$/i);
    if (!name) continue;
    const parts = Object.keys(r).filter(k => /^premise.?address/i.test(k)).sort()
      .map(k => clean(r[k])).filter(v => v && v.toLowerCase() !== 'not set');
    const postcode = pick(r, /post.?code/i).toUpperCase();
    out.push({
      id: 'fsa-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '-' + postcode.replace(/\s+/g, ''),
      kind: 'raw_milk',
      name,
      address: parts.join(', '),
      town: parts[0] || '',
      postcode,
      species: pick(r, /species|animal/i),
      lat: null, lon: null,
      phone: '', website: '', hours: '', organic: false, description: '',
      approx: true,
      sources: ['fsa'],
    });
  }
  return out;
}

// Gives the FSA premises coordinates from their postcode, and the UK country they are in.
async function geocodeRdm(list) {
  const fullOnes = list.filter(s => FULL_PC.test(s.postcode));
  const outcodes = [...new Set(list.filter(s => !FULL_PC.test(s.postcode)).map(s => s.postcode.replace(/\s+/g, '')).filter(p => OUTCODE.test(p)))];
  const byOut = {};
  await pool(outcodes, 4, async oc => {
    try {
      const j = await (await request('https://api.postcodes.io/outcodes/' + encodeURIComponent(oc), {}, 2)).json();
      if (j.result) byOut[oc] = j.result;
    } catch (e) { console.warn('[farmshops] outcode', oc, e.message); }
  });
  const byFull = {};
  for (let i = 0; i < fullOnes.length; i += 100) {
    const batch = fullOnes.slice(i, i + 100);
    try {
      const j = await (await request('https://api.postcodes.io/postcodes', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ postcodes: batch.map(s => s.postcode) }),
      }, 2)).json();
      (j.result || []).forEach(x => { if (x.result) byFull[x.query.toUpperCase().replace(/\s+/g, '')] = x.result; });
    } catch (e) { console.warn('[farmshops] postcode batch', e.message); }
  }
  const out = [];
  for (const s of list) {
    const full = FULL_PC.test(s.postcode);
    const res = full ? byFull[s.postcode.replace(/\s+/g, '')] : byOut[s.postcode.replace(/\s+/g, '')];
    if (!res || typeof res.latitude !== 'number') continue;
    const country = [].concat(res.country || []).find(c => UK.includes(c));
    if (!country) continue;
    out.push({ ...s, country, lat: round(res.latitude), lon: round(res.longitude), approx: !full, precision: full ? 'postcode' : 'area' });
  }
  return out;
}

// ---------- FSA Food Hygiene Rating Scheme: businesses of type "Farmers/growers" ----------
// Free API, no key, needs the x-api-version header. Farms registered at a private (home) address have
// their address withheld by the FSA, so those are skipped: only farms with a public address are listed.

const FHRS = 'https://api.ratings.food.gov.uk';
const FHRS_HEADERS = { 'x-api-version': '2', Accept: 'application/json' };
const gk = (o, re) => { if (!o || typeof o !== 'object') return undefined; const k = Object.keys(o).find(x => re.test(x)); return k ? o[k] : undefined; };
const fhrsJson = async p => (await request(FHRS + p, { headers: FHRS_HEADERS, timeout: 90000 }, 3)).json();

async function fetchFhrsFarms() {
  const types = (gk(await fhrsJson('/BusinessTypes'), /^businesstypes$/i) || [])
    .filter(t => /farm|grower/i.test(String(gk(t, /^businesstypename$/i) || '')));
  if (!types.length) throw new Error('FHRS: no Farmers/growers business type found');
  const countryId = null; // all UK countries
  const out = [];
  for (const t of types) {
    const tid = gk(t, /^businesstypeid$/i);
    for (let page = 1; page <= 100; page++) {
      const j = await fhrsJson(`/Establishments?businessTypeId=${tid}${countryId != null ? '&countryId=' + countryId : ''}&pageNumber=${page}&pageSize=2000`);
      const list = gk(j, /^establishments$/i) || [];
      out.push(...list);
      const pages = Number(gk(gk(j, /^meta$/i), /^totalpages$/i) || 1);
      if (!list.length || page >= pages) break;
    }
  }
  return out;
}

function normaliseFhrs(list) {
  const out = [];
  for (const e of list) {
    const name = clean(gk(e, /^businessname$/i));
    const geo = gk(e, /^geocode$/i) || {};
    const lat = parseFloat(gk(geo, /^lat/i)), lon = parseFloat(gk(geo, /^lon/i));
    const addr = [1, 2, 3, 4].map(i => clean(gk(e, new RegExp('^addressline' + i + '$', 'i')))).filter(Boolean);
    const postcode = clean(gk(e, /^postcode$/i)).toUpperCase();
    if (!name || !isFinite(lat) || !isFinite(lon) || (lat === 0 && lon === 0)) continue;
    if (!addr.length || !FULL_PC.test(postcode)) continue; // private address withheld by the FSA
    out.push({
      id: 'fhrs-' + clean(gk(e, /^fhrsid$/i)),
      kind: /farm\s*shop/i.test(name) && !NOT_A_FARM_SHOP.test(name) ? 'farm_shop' : 'farm', name, address: addr.join(', '), town: '', postcode,
      hygiene: hygieneOf(e),
      lat: round(lat), lon: round(lon),
      phone: clean(gk(e, /^phone$/i)), website: '', hours: '', organic: false, description: '',
      approx: false, sources: ['fhrs'],
    });
  }
  return out;
}

// ---------- FSA Food Hygiene Rating Scheme: butchers ----------
// Every food business whose name contains "butcher" (which also covers "butchers" and "butchery"), kept only when the FSA types it
// as a retailer: that drops pubs called "The Butchers Arms", burger bars and wholesale cutting plants. Supermarket counters are dropped by name.
// Each one keeps its official hygiene rating (0-5, or Pass / Improvement Required in Scotland), which the pages show and link to.
const NOT_A_BUTCHER = /\b(arms|inn|tavern|pub|bar|grill|burger|burgers|steakhouse|restaurant|kitchen|cafe|café|takeaway|tesco|sainsbury'?s?|asda|morrisons|aldi|lidl|waitrose|iceland|co-?op|cooperative|marks (and|&) spencer)\b/i;

// Every establishment whose name contains `term`. `min`: fewer results than this means the query failed.
async function fhrsByName(term, min) {
  const out = [];
  for (let page = 1; page <= 50; page++) {
    const j = await fhrsJson(`/Establishments?name=${encodeURIComponent(term)}&pageNumber=${page}&pageSize=2000`);
    const list = gk(j, /^establishments$/i) || [];
    out.push(...list);
    const pages = Number(gk(gk(j, /^meta$/i), /^totalpages$/i) || 1);
    if (!list.length || page >= pages) break;
  }
  if (out.length < min) throw new Error(`FHRS returned only ${out.length} results for "${term}"`);
  return out;
}
const fetchFhrsButchers = () => fhrsByName('butcher', 200); // the UK has thousands
const fetchFhrsFarmShops = () => fhrsByName('farm shop', 100);
const fetchFhrsFishmongers = () => fhrsByName('fishmonger', 30);

const hygieneOf = e => {
  const v = String(gk(e, /^ratingvalue$/i) || '').trim();
  if (!v || /exempt|awaiting|not yet/i.test(v)) return null;
  return { rating: v, date: String(gk(e, /^ratingdate$/i) || '').slice(0, 10), id: String(gk(e, /^fhrsid$/i) || ''), authority: clean(gk(e, /^localauthorityname$/i)) };
};

// Farm shops: named "... farm shop", registered as a retailer or a farm, and not the café or restaurant of a farm shop.
// Fishmongers: not the fish and chip shops, restaurants or supermarket fish counters that share the word.
const NOT_A_FISHMONGER = /\b(chips?|fryer|frier|fry|bar|restaurant|takeaway|kitchen|caf[eé]|bistro|grill|tesco|sainsbury'?s?|asda|morrisons|aldi|lidl|waitrose)\b/i;
const NOT_A_FARM_SHOP = /\b(caf[eé]|tea ?rooms?|restaurant|bistro|kitchen|takeaway|bar|pub|inn)\b/i;

function normaliseFhrsButchers(list) { return normaliseFhrsShops(list, 'butcher'); }
function normaliseFhrsFarmShops(list) { return normaliseFhrsShops(list, 'farm_shop'); }

function normaliseFhrsShops(list, kind) {
  const out = [], seen = new Set();
  for (const e of list) {
    const name = clean(gk(e, /^businessname$/i));
    const type = String(gk(e, /^businesstype$/i) || '');
    if (!name) continue;
    if (kind === 'butcher' && (!/^retailers/i.test(type) || /supermarket/i.test(type) || NOT_A_BUTCHER.test(name))) continue;
    if (kind === 'fishmonger' && (!/^retailers/i.test(type) || /supermarket/i.test(type) || NOT_A_FISHMONGER.test(name))) continue;
    if (kind === 'farm_shop' && (!/^(retailers|farmers)/i.test(type) || /supermarket/i.test(type) || !/farm\s*shop/i.test(name) || NOT_A_FARM_SHOP.test(name))) continue;
    const geo = gk(e, /^geocode$/i) || {};
    const lat = parseFloat(gk(geo, /^lat/i)), lon = parseFloat(gk(geo, /^lon/i));
    const addr = [1, 2, 3, 4].map(i => clean(gk(e, new RegExp('^addressline' + i + '$', 'i')))).filter(Boolean);
    const postcode = clean(gk(e, /^postcode$/i)).toUpperCase();
    if (!isFinite(lat) || !isFinite(lon) || (lat === 0 && lon === 0) || !addr.length || !FULL_PC.test(postcode)) continue;
    const id = 'fhrs-' + clean(gk(e, /^fhrsid$/i));
    if (seen.has(id)) continue;
    seen.add(id);
    // The last address line is usually the town; earlier lines are the street.
    const town = addr.length > 1 ? addr[addr.length - 1] : '';
    out.push({
      id, kind, name, address: (addr.length > 1 ? addr.slice(0, -1) : addr).join(', '), town, postcode,
      lat: round(lat), lon: round(lon), phone: clean(gk(e, /^phone$/i)), website: '', hours: '', organic: false, description: '',
      hygiene: hygieneOf(e), verified: 'fsa', approx: false, precision: 'postcode', // listed in the official register
      sources: kind === 'farm_shop' ? ['fhrs', 'fhrs-shop'] : kind === 'fishmonger' ? ['fhrs', 'fhrs-fish'] : ['fhrs'], // 'fhrs-shop': found by the farm-shop name search, not the farms list
    });
  }
  return out;
}

// A butcher or farm shop that is on OpenStreetMap too stays one entry (the OSM one, which often has hours and a website) and gains the hygiene rating.
// Same business = the names share an identifying word, within 300 m; or exactly the same name within 1 km.
function mergeFhrsShops(osm, fhrs) {
  const key = n => n.toLowerCase().replace(/&/g, ' and ').replace(/['’]/g, '').replace(/\b(the|and|son|sons|ltd|limited|family|master|butchers?|butchery|traditional|quality|of|farms?|shops?|fishmongers?|fish|seafood)\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
  const osmB = osm.filter(s => s.kind === 'butcher' || s.kind === 'farm_shop' || s.kind === 'fishmonger');
  const cell = s => Math.floor(s.lat * 50) + ':' + Math.floor(s.lon * 30); // about 2 km cells
  const grid = new Map();
  osmB.forEach(s => { const c = cell(s); if (!grid.has(c)) grid.set(c, []); grid.get(c).push(s); });
  const around = f => { const a = Math.floor(f.lat * 50), b = Math.floor(f.lon * 30), r = []; for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) r.push(...(grid.get((a + i) + ':' + (b + j)) || [])); return r; };
  // Words that identify the business ("smith" in "J Smith & Son"), with a plural or possessive s removed so "Smiths" matches "Smith".
  const words = n => new Set(key(n).split(' ').filter(w => w.length > 2).map(w => w.replace(/s$/, '')));
  return fhrs.filter(f => {
    const kf = key(f.name), wf = words(f.name);
    const twin = around(f).find(o => {
      if (o.kind !== f.kind) return false; // a farm shop and the butcher next to it are two businesses
      const d = kmBetween(o.lat, o.lon, f.lat, f.lon);
      if (d <= 1 && key(o.name) === kf) return true;
      return d <= 0.3 && [...words(o.name)].some(w => wf.has(w));
    });
    if (twin) {
      if (!twin.hygiene && f.hygiene) twin.hygiene = f.hygiene;
      if (!twin.postcode) twin.postcode = f.postcode;
      if (!twin.phone && f.phone) twin.phone = f.phone;
      if (!twin.sources.includes('fhrs')) twin.sources.push('fhrs');
      return false;
    }
    return true;
  });
}

// A farm shop that is in both OpenStreetMap and the FSA register stays one entry (the OSM one).
function mergeFhrs(osm, fhrs) {
  const key = n => n.toLowerCase().replace(/[^a-z0-9]/g, '');
  const byName = new Map();
  osm.forEach(s => { const k = key(s.name); if (!byName.has(k)) byName.set(k, []); byName.get(k).push(s); });
  return fhrs.filter(f => {
    const twin = (byName.get(key(f.name)) || []).find(o => Math.abs(o.lat - f.lat) < 0.01 && Math.abs(o.lon - f.lon) < 0.01);
    if (twin) { if (!twin.sources.includes('fhrs')) twin.sources.push('fhrs'); return false; }
    return true;
  });
}

// ---------- Regions ----------

async function enrichRegions(list) {
  const todo = list.filter(s => (!s.region || !s.county) && typeof s.lat === 'number');
  const batches = [];
  for (let i = 0; i < todo.length; i += 100) batches.push(todo.slice(i, i + 100));
  await pool(batches, 3, async batch => {
    try {
      const j = await (await request('https://api.postcodes.io/postcodes', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ geolocations: batch.map(b => ({ longitude: b.lon, latitude: b.lat, radius: 2000, limit: 1 })) }),
      }, 2)).json();
      (j.result || []).forEach((x, idx) => {
        const hit = x && x.result && x.result[0];
        if (hit && UK.includes(hit.country)) {
          // England has official regions; for Wales, Scotland and Northern Ireland the country is the region.
          batch[idx].country = hit.country;
          batch[idx].region = hit.country === 'England' ? (hit.region || 'England') : hit.country;
          batch[idx].area = hit.admin_district || '';
          // The county people search for: "Devon" rather than the district "Teignbridge". Unitary areas have no county, so the district is used.
          batch[idx].county = hit.admin_county || hit.admin_district || '';
        }
      });
    } catch (e) { console.warn('[farmshops] region batch', e.message); }
  });
  list.forEach(s => { if (s.region == null) s.region = ''; });
  return list;
}

// ---------- Build / load ----------

let cache = null;
function load() {
  try {
    const st = fs.statSync(DATA_FILE);
    if (cache && cache.mtime === st.mtimeMs) return cache.data;
    const data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    cache = { mtime: st.mtimeMs, data };
    return data;
  } catch { return null; }
}

function isStale(days = 7) {
  const d = load();
  return !d || !d.generatedAt || Date.now() - Date.parse(d.generatedAt) > days * 864e5;
}

// ---------- getrawmilk.com UK listings (seed file, facts only, one source link each) ----------
// Each listing carries the map point its owner gave, which is usually more precise than a postcode centre.
const UK_SEED = path.join(__dirname, '..', '..', 'data', 'seed', 'uk-getrawmilk.json');
const normName = n => String(n || '').toLowerCase().replace(/&/g, 'and').replace(/\b(the|farm|farms|shop|ltd|limited|dairy|raw|milk)\b/g, '').replace(/[^a-z0-9]+/g, '');
const kmBetween = (a, b, c, d) => { const r = x => x * Math.PI / 180, t = Math.sin(r(c - a) / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(r(d - b) / 2) ** 2; return 12742 * Math.asin(Math.sqrt(t)); };
function loadUkSeed() {
  try {
    return JSON.parse(fs.readFileSync(UK_SEED, 'utf8')).entries.filter(e => typeof e.lat === 'number' && typeof e.lon === 'number').map(e => ({
      id: e.id, kind: e.kind || 'raw_milk', name: e.name, address: e.address || '', town: e.town || '', postcode: e.postcode || '',
      country: e.country, region: '', area: '', lat: e.lat, lon: e.lon, approx: e.precision === 'town', precision: e.precision || 'listed',
      species: e.species || '', fluid: e.fluid || '', also: e.also || [], description: e.products || '', sourceUrl: e.source,
      phone: e.phone || '', email: e.email || '', social: e.social || [], website: e.website || '', hours: e.hours || '', updated: e.updated || '', organic: false, sources: ['getrawmilk'],
    }));
  } catch (e) { console.warn('[farmshops] UK seed', e.message); return []; }
}
// A getrawmilk listing that is the same business as an FSA-registered producer (similar name, within 3 km) is merged into it:
// the register keeps its entry, and gains the listing's map point, products and source link.
function mergeSeed(shops, seed) {
  const out = [];
  for (const g of seed) {
    const n = normName(g.name);
    const twin = n && shops.find(s => s.kind === 'raw_milk' && typeof s.lat === 'number' && kmBetween(s.lat, s.lon, g.lat, g.lon) <= 3 &&
      (normName(s.name).includes(n) || n.includes(normName(s.name))));
    if (twin) {
      Object.assign(twin, { lat: g.lat, lon: g.lon, approx: false, precision: 'listed', fluid: g.fluid || twin.fluid, sourceUrl: g.sourceUrl,
        description: twin.description || g.description, sources: [...new Set([...twin.sources, 'getrawmilk'])] });
    } else out.push(g);
  }
  return shops.concat(out);
}

// ---------- award winners, fishmongers and recommended shops (keys in data/seed/uk-getrawmilk.json, the one UK places file) ----------
// Each entry is matched to its map or register listing (name contains one of its "match" words, within 15 km of its town or postcode).
// An entry may set "radius" (km) to be stricter than 15 km: used for common names such as "Hall Farm", so it cannot attach to a different farm nearby.
// The listing then carries the awards. An entry with no listing found is added on its own, at its postcode or town (approximate).
const AWARD_SEEDS = [
  { key: 'awardButchers', kind: 'butcher', match: ['butcher', 'farm_shop'] },
  { key: 'awardFarmShops', kind: 'farm_shop', match: ['farm_shop', 'farm', 'butcher'] },
  { key: 'fishmongers', kind: 'fishmonger', match: ['fishmonger', 'farm_shop', 'butcher'] },
  { key: 'verifiedButchers', kind: 'butcher', match: ['butcher', 'farm_shop'] },
  { key: 'verifiedFarmShops', kind: 'farm_shop', match: ['farm_shop', 'farm', 'butcher'] },
];
const normB = n => String(n || '').toLowerCase().replace(/['’]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();

// Coordinates for an entry: its postcode if it has one, otherwise its town. Several places share a name (there are three Hurst Greens),
// so a town must be in the entry's country, and one in the entry's county wins.
async function locate(e) {
  const country = e.country || 'England';
  try {
    if (e.postcode && FULL_PC.test(e.postcode)) {
      const j = await (await request('https://api.postcodes.io/postcodes/' + encodeURIComponent(e.postcode.replace(/\s+/g, '')), {}, 2)).json();
      if (j.result && typeof j.result.latitude === 'number') return { lat: round(j.result.latitude), lon: round(j.result.longitude), precision: 'postcode' };
    }
    const town = String(e.town || '').split(',')[0].trim();
    const j = await (await request('https://api.postcodes.io/places?limit=20&q=' + encodeURIComponent(town), {}, 2)).json();
    const county = normB(e.county);
    const inCounty = r => county && [r.county_unitary, r.district_borough, r.region].some(x => normB(x) && (normB(x).includes(county) || county.includes(normB(x))));
    const named = (j.result || []).filter(r => r.country === country && normB(r.name_1) === normB(town));
    const hit = named.find(inCounty) || (named.length === 1 || !county ? named[0] : null);
    if (hit && typeof hit.latitude === 'number') return { lat: round(hit.latitude), lon: round(hit.longitude), precision: 'town' };
  } catch (err) { console.warn('[farmshops] award locate', e.name, '-', err.message); }
  return null;
}

// ---------- verification against the FSA register ----------
// A hand-picked place counts as VERIFIED when it can be matched to exactly one entry in the FSA food hygiene register:
// the business name shares an identifying word with ours AND the register's address contains our town. Two possible matches
// mean we cannot be sure, so nothing is attached (a wrong match would be worse than none).
const GENERIC = new Set(['the', 'and', 'son', 'sons', 'ltd', 'limited', 'butchers', 'butcher', 'butchery', 'farm', 'farms', 'shop', 'shops', 'family', 'traditional', 'meat', 'meats', 'food', 'foods', 'deli', 'cafe', 'kitchen', 'of', 'in', 'at']);
const idWords = n => normB(n).split(' ').filter(w => w.length > 2 && !GENERIC.has(w)).map(w => w.replace(/s$/, ''));
// Names made only of initials ("P & S Butchers", "D & K Butchers") have no long word, so their initials identify them.
const keyWords = n => { const w = idWords(n); return w.length ? w : normB(n).split(' ').filter(x => x && !GENERIC.has(x)).map(x => x.replace(/^(\w)s$/, '$1')); };

async function verifyEntry(e) {
  const town = String(e.town || '').split(',')[0].trim();
  const mine = new Set(keyWords(e.name));
  if (!mine.size || !town) return null;
  // The register spells names differently ("J Smith & Son" / "Smith's Butchers"), so try the full name, then its two, then its first, identifying words.
  const forms = [...new Set([e.name.replace(/[&]/g, ' '), idWords(e.name).slice(0, 2).join(' '), idWords(e.name)[0]].filter(Boolean))];
  const seen = new Set(), list = [];
  for (const form of forms) {
    try {
      const q = `/Establishments?name=${encodeURIComponent(form)}&address=${encodeURIComponent(town)}&pageSize=25`;
      for (const x of gk(await fhrsJson(q), /^establishments$/i) || []) { const id = String(gk(x, /^fhrsid$/i)); if (!seen.has(id)) { seen.add(id); list.push(x); } }
    } catch (err) { /* try the next form */ }
    if (list.length) break;
  }
  if (!list.length) return null;
  const t = normB(town);
  const pcKey = x => String(x || '').toUpperCase().replace(/\s+/g, '');
  const myPc = FULL_PC.test(String(e.postcode || '').toUpperCase()) ? pcKey(e.postcode) : '';
  const cands = list.map(x => {
    const name = clean(gk(x, /^businessname$/i));
    const addr = normB([1, 2, 3, 4].map(i => gk(x, new RegExp('^addressline' + i + '$', 'i'))).concat(gk(x, /^postcode$/i)).join(' '));
    const shared = keyWords(name).filter(w => mine.has(w)).length;
    if (idWords(e.name).length === 0 && shared < mine.size) return null; // initials-only names: every initial must match
    const geo = gk(x, /^geocode$/i) || {};
    const samePc = !!myPc && pcKey(gk(x, /^postcode$/i)) === myPc;
    return { x, shared, samePc, inTown: addr.includes(t) || samePc, lat: parseFloat(gk(geo, /^lat/i)), lon: parseFloat(gk(geo, /^lon/i)), postcode: clean(gk(x, /^postcode$/i)).toUpperCase() };
  }).filter(c => c && c.shared > 0 && c.inTown && isFinite(c.lat) && isFinite(c.lon) && !(c.lat === 0 && c.lon === 0));
  if (!cands.length) return null;
  // Same postcode is the strongest proof; among those (or all, if none), the most shared name words win.
  const pool = cands.some(c => c.samePc) ? cands.filter(c => c.samePc) : cands;
  const best = Math.max(...pool.map(c => c.shared));
  const top = pool.filter(c => c.shared === best);
  if (top.length !== 1) return null; // ambiguous: do not guess
  const c = top[0];
  return { lat: round(c.lat), lon: round(c.lon), postcode: FULL_PC.test(c.postcode) ? c.postcode : '', phone: clean(gk(c.x, /^phone$/i)), hygiene: hygieneOf(c.x),
    address: [1, 2, 3, 4].map(i => clean(gk(c.x, new RegExp('^addressline' + i + '$', 'i')))).filter(Boolean).join(', '), fhrsId: clean(gk(c.x, /^fhrsid$/i)) };
}

async function applyAwards(shops, prev, warnings) {
  const prevById = new Map((prev ? prev.shops : []).map(s => [s.id, s]));
  for (const src of AWARD_SEEDS) {
    let seed;
    try { seed = JSON.parse(fs.readFileSync(UK_SEED, 'utf8'))[src.key].entries; } catch (e) { warnings.push('UK places seed unreadable (' + src.key + '): ' + e.message); continue; }
    let matched = 0, added = 0;
    const skipped = []; // places we could not verify and locate: they stay off the site
    for (const e of seed) {
      const kind = e.kind || src.kind;
      const words = (e.match || [e.name]).map(normB);
      const cands = shops.filter(s => src.match.includes(s.kind) && typeof s.lat === 'number' && words.some(w => normB(s.name).includes(w)));
      const v = await verifyEntry(e); // null when the register has no single clear match
      let loc = v ? { lat: v.lat, lon: v.lon, precision: 'postcode' } : await locate(e);
      if (!loc && prevById.has(e.id)) { const p = prevById.get(e.id); loc = { lat: p.lat, lon: p.lon, precision: p.precision }; }
      let twin = null;
      if (loc) {
        const near = cands.map(s => ({ s, d: kmBetween(s.lat, s.lon, loc.lat, loc.lon) })).filter(x => x.d <= (e.radius || 15)).sort((a, b) => a.d - b.d);
        twin = near.length ? near[0].s : null;
      } else if (cands.length === 1) twin = cands[0];
      if (twin) {
        twin.awards = e.awards;
        // On the map already (OpenStreetMap or the FSA register) = a real, located place. The register match adds rating and postcode.
        twin.verified = v ? 'fsa' : (twin.sources.some(x => x === 'osm' || x === 'fhrs') ? 'map' : twin.verified);
        if (v) { twin.hygiene = twin.hygiene || v.hygiene; twin.postcode = twin.postcode || v.postcode; twin.phone = twin.phone || v.phone; }
        if (twin.kind === 'farm' && kind === 'farm_shop') twin.kind = 'farm_shop'; // the register calls it a farm; it is a known farm shop
        if (!twin.website && e.website) twin.website = e.website;
        twin.sources = [...new Set([...twin.sources, 'awards'])];
        if (!twin.verified) { skipped.push(e.name); delete twin.awards; twin.sources = twin.sources.filter(x => x !== 'awards'); continue; } // matched a listing we cannot vouch for
        matched++;
      } else if (!v && e.trusted && loc && loc.precision === 'postcode') {
        // A place you named whose full address and postcode were confirmed from official sources (council, FSA, its own site):
        // published at its postcode, marked 'address confirmed'. Markets often are not one registered business, so this is how they get in.
        shops.push({
          id: e.id, kind, name: e.name, address: e.address || '', town: String(e.town || '').split(',')[0], postcode: e.postcode,
          lat: loc.lat, lon: loc.lon, approx: false, precision: 'postcode', country: e.country || 'England', verified: 'address',
          phone: '', website: e.website || '', hours: '', organic: false, description: e.description || '', awards: e.awards, sources: ['awards'],
        });
        added++;
      } else if (loc && v) {
        shops.push({
          id: e.id, kind, name: e.name, address: e.address || '', town: String(e.town || '').split(',')[0], postcode: e.postcode || '',
          lat: loc.lat, lon: loc.lon, approx: loc.precision !== 'postcode', precision: loc.precision, country: e.country || 'England',
          phone: v ? v.phone : '', website: e.website || '', hours: '', organic: false, description: '', awards: e.awards, sources: v ? ['awards', 'fhrs'] : ['awards'],
          ...(v ? { verified: 'fsa', hygiene: v.hygiene, address: e.address || v.address.split(',').slice(0, -1).join(',').trim() || e.address || '' } : {}),
        });
        added++;
      } else skipped.push(e.name);
    }
    if (skipped.length) warnings.push(`${skipped.length} hand-picked ${src.kind === 'butcher' ? 'butchers' : 'farm shops'} could not be verified or located, so they are not shown: ${skipped.join(', ')}`);
    const ok = shops.filter(s => s.sources.includes('awards') || s.awards).filter(s => s.verified).length;
    console.log(`[farmshops] ${path.basename(src.file)}: ${matched} matched to listings, ${added} added on their own; ${ok} verified so far`);
  }
  return shops;
}

async function build() {
  const warnings = [];
  const prev = load();
  const prevOf = src => (prev ? prev.shops.filter(s => s.sources.includes(src)) : []);
  let osm, rdm, fsa = prev && prev.sources ? prev.sources.fsa : null;

  osm = [];
  for (const part of OSM_PARTS) {
    try {
      const got = normaliseOsm(await fetchOsm(part)).map(s => ({ ...s, osmPart: part.part }));
      osm.push(...got);
      console.log(`[farmshops] OpenStreetMap ${part.label}:`, got.length);
    } catch (e) {
      // Entries from before parts existed have no osmPart: they count as the first part.
      const old = prevOf('osm').filter(s => (s.osmPart || 'farm') === part.part);
      warnings.push(`OpenStreetMap ${part.label} unavailable, kept ${old.length} from the previous build: ${e.message}`);
      osm.push(...old);
    }
  }
  osm = dedupe(osm);

  try {
    const res = await latestRdmResource();
    const text = await (await request(res.url, { timeout: 90000 })).text();
    rdm = await geocodeRdm(normaliseRdm(parseCsv(text)));
    fsa = { name: res.name, date: res.date, url: res.url };
    console.log('[farmshops] FSA raw milk producers in the UK:', rdm.length);
  } catch (e) { warnings.push('FSA raw milk register unavailable, kept previous data: ' + e.message); rdm = prevOf('fsa'); }

  let farms;
  try {
    farms = mergeFhrs(osm, normaliseFhrs(await fetchFhrsFarms()));
    console.log('[farmshops] FSA registered farms with a public address:', farms.length);
  } catch (e) { warnings.push('FSA food business register unavailable, kept previous data: ' + e.message); farms = prevOf('fhrs').filter(s => (s.kind === 'farm' || s.kind === 'farm_shop') && !s.sources.includes('osm') && !s.sources.includes('fhrs-shop')); }

  let butchers;
  try {
    butchers = mergeFhrsShops(osm, normaliseFhrsButchers(await fetchFhrsButchers()));
    console.log('[farmshops] FSA registered butchers not already on the map:', butchers.length);
  } catch (e) { warnings.push('FSA butchers unavailable, kept previous data: ' + e.message); butchers = prevOf('fhrs').filter(s => s.kind === 'butcher' && !s.sources.includes('osm')); }

  // Fishmongers: registered retailers named "... fishmonger", merged with the map's fishmongers.
  let fishmongers;
  try {
    fishmongers = mergeFhrsShops(osm, normaliseFhrsShops(await fetchFhrsFishmongers(), 'fishmonger'));
    console.log('[farmshops] FSA registered fishmongers not already on the map:', fishmongers.length);
  } catch (e) { warnings.push('FSA fishmongers unavailable, kept previous data: ' + e.message); fishmongers = prevOf('fhrs-fish').filter(s => !s.sources.includes('osm')); }

  // More farm shops: registered food businesses named "... Farm Shop". Ones already listed (as a farm above, or on the map) are skipped.
  let farmShops;
  try {
    const have = new Set(farms.map(f => f.id));
    farmShops = mergeFhrsShops([...osm, ...farms.filter(f => f.kind === 'farm_shop')], normaliseFhrsFarmShops(await fetchFhrsFarmShops()).filter(f => !have.has(f.id)));
    console.log('[farmshops] FSA registered farm shops not already listed:', farmShops.length);
  } catch (e) { warnings.push('FSA farm shops unavailable, kept previous data: ' + e.message); const have = new Set(farms.map(f => f.id)); farmShops = prevOf('fhrs-shop').filter(s => !s.sources.includes('osm') && !have.has(s.id)); }

  if (!osm.length && !rdm.length && !farms.length) throw new Error('No data fetched. ' + warnings.join(' | '));

  const prevById = new Map((prev ? prev.shops : []).map(s => [s.id, s]));
  const merged = await applyAwards(mergeSeed([...osm, ...rdm, ...farms, ...butchers, ...farmShops, ...fishmongers], loadUkSeed()), prev, warnings);
  const shops = merged.map(s => { const p = prevById.get(s.id); return p && p.region && p.country && p.county ? { ...s, region: p.region, area: p.area, county: p.county, country: p.country } : s; });
  await enrichRegions(shops);
  // Keep only what the region lookup places in the UK (drops bad coordinates, e.g. in the sea or abroad).
  for (let i = shops.length - 1; i >= 0; i--) if ((shops[i].kind === 'farm' || ((shops[i].kind === 'butcher' || shops[i].kind === 'farm_shop' || shops[i].kind === 'fishmonger') && !shops[i].sources.includes('osm'))) && !shops[i].region) shops.splice(i, 1);

  const count = {};
  shops.forEach(s => { count[s.kind] = (count[s.kind] || 0) + 1; });
  const data = {
    generatedAt: new Date().toISOString(),
    count: { total: shops.length, ...count },
    sources: {
      osm: { name: 'OpenStreetMap contributors', licence: 'ODbL', url: 'https://www.openstreetmap.org/copyright' },
      fsa: fsa ? { ...fsa, licence: 'Open Government Licence v3.0' } : null,
      fhrs: { name: 'Food Standards Agency, Food Hygiene Rating Scheme (business type Farmers/growers)', url: 'https://www.food.gov.uk/uk-food-hygiene-rating-data-api' },
      awards: { name: 'Published results of UK butchery and farm shop awards, and national farm shop guides (each links to its source)', files: ['data/seed/uk-getrawmilk.json (awardButchers, awardFarmShops, fishmongers)'] },
    },
    warnings,
    shops,
  };
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, DATA_FILE);
  cache = null;
  return data;
}

module.exports = { build, load, isStale, DATA_FILE, overpass, normaliseOsm, dedupe, _t: { butcherNotes, applyAwards, normB, verifyEntry, normaliseFhrsButchers, normaliseFhrsFarmShops, mergeFhrsShops, normaliseFhrs, fetchOsm, normaliseFhrs, mergeFhrs, normaliseOsm, normaliseRdm, parseCsv, dedupe, safeUrl, outwardOf } };
