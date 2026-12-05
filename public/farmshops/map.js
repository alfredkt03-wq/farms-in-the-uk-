/* One map for the UK (/api/farmshops). Ireland has its own file and is not shown here. */
(function () {
  'use strict';
  var SOURCES = [{ url: '/api/farmshops', country: 'UK' }];
  var KINDS = {
    // All pins are dark green; the type is shown in each pin's popup and in the filter list
    farm_shop: { label: 'Farm shop', color: '#173c29' },
    butcher: { label: 'Butcher', color: '#173c29' },
    fishmonger: { label: 'Fishmonger or fish market', color: '#173c29' },
    farm: { label: 'Farm (food business register)', color: '#173c29' },
    raw_milk: { label: 'Raw milk producer', color: '#173c29' },
    milk_vending: { label: 'Milk vending machine', color: '#173c29' },
    stockist: { label: 'Shop or delivery point (raw milk)', color: '#173c29' },
    cheese: { label: 'Raw milk cheese', color: '#173c29' }
  };
  // The UK only: the map cannot be zoomed out or panned beyond this box.
  var BOUNDS = L_bounds();
  function L_bounds() { return window.L ? L.latLngBounds([49.8, -8.7], [60.95, 1.9]) : null; }
  // A touchscreen's "pointer" is coarse (a fingertip), unlike a mouse - used both to size tap
  // targets (dots, buttons) and to decide whether scroll-wheel zoom should be on (see init()).
  var isTouch = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
  var vectorBase = false, extra = '', animal = '', selRing = null, regions = null, regionLayer = null, origin = null, originMark = null, places = [], labelLayer = null, all = [], on = {}, q = '', country = 'UK', map, cluster, markerOf = {}, dataOf = {}, pending = SOURCES.length, failed = [], searchFocus = null, focusIds = [];
  // The view the map was at before jumping in on one selected place, so closing that place's
  // popup brings you back out rather than leaving you stuck zoomed in on it.
  var preSelectView = null;
  function rememberViewBeforeSelect() { if (!preSelectView && map) preSelectView = { center: map.getCenter(), zoom: map.getZoom() }; }
  function restoreViewAfterSelect() {
    if (!preSelectView) return;
    map.flyTo(preSelectView.center, preSelectView.zoom, { duration: 0.7, easeLinearity: 0.35 });
    preSelectView = null;
  }
  var originLabel = '', originAcc = null, radiusMi = 15; // "near me" state: kept so the distance filter can be changed without re-searching
  var LOC_KEY = 'ff_loc'; // remembers the last place searched, so a returning visit shows "near you" straight away, with no re-typing or location prompt
  function loadSavedLoc() { try { var v = JSON.parse(localStorage.getItem(LOC_KEY) || 'null'); return v && isFinite(v.lat) && isFinite(v.lon) ? v : null; } catch (e) { return null; } }
  function saveLoc(lat, lon, label, acc, mi) { try { localStorage.setItem(LOC_KEY, JSON.stringify({ lat: lat, lon: lon, label: label, acc: acc || null, mi: mi })); } catch (e) { /* storage unavailable: nothing persisted, no harm done */ } }

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
  }
  function norm(s) {
    return String(s == null ? '' : s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function httpUrl(u) { return /^https?:\/\//i.test(u || '') ? u : ''; }

  // Milk status for every listing. Only what a source states is shown: nothing here claims "pasteurised" or "raw" without data behind it.
  function milkOf(s) {
    if (s.kind === 'butcher' || s.kind === 'fishmonger') return { raw: '', note: '' }; // milk status does not apply
    if (s.kind === 'raw_milk' && !s.fluid) return { raw: 'Raw: yes', note: 'Registered with the Food Standards Agency to sell raw drinking milk.' };
    if (s.fluid === 'yes') return { raw: 'Raw: yes', note: 'Raw drinking milk sold, per the source listing.' };
    if (s.fluid === 'likely') return { raw: 'Raw: likely', note: 'Source suggests raw milk. Confirm with the seller.' };
    if (s.fluid === 'no') return { raw: 'Raw milk: not sold', note: 'Listed for cheese or other products, not fluid raw milk.' };
    if (s.fluid === 'unknown') return { raw: 'Raw: unconfirmed', note: 'Raw or low-temperature pasteurised is not recorded. Ask the seller.' };
    return { raw: 'Raw milk: not recorded', note: 'Raw or low-temperature pasteurised is not recorded. Ask the seller.' };
  }

  // Where "Directions" points. An exact pin uses its coordinates. Anything town-level or street-level searches the business by name and address
  // instead, because a coordinate in a townland sends people to an empty field (the pin lands on the area, not the shop).
  function mapsDest(s) {
    var p = s.precision || (s.approx ? 'town' : 'exact');
    if (p === 'exact' || p === 'postcode' || p === 'listed') return s.lat + ',' + s.lon;
    var region = /^I:/.test(s.id || '') || s._c === 'Ireland' ? 'Ireland' : (s.country || 'United Kingdom');
    return encodeURIComponent([s.name, s.address, s.town || s.area, s.region ? 'County ' + s.region : '', region].filter(Boolean).join(', '));
  }

  function popup(s) {
    var where = [s.address, s.town || s.area, s.postcode].filter(Boolean).join(', ');
    var links = [];
    if (httpUrl(s.website)) links.push('<a href="' + esc(s.website) + '" target="_blank" rel="noopener nofollow">Website ↗</a>');
    links.push('<a href="https://www.google.com/maps/dir/?api=1&destination=' + mapsDest(s) + '" target="_blank" rel="noopener">Directions ↗</a>');
    links.push('<button type="button" class="share" data-share="' + esc(s.id) + '">Copy link</button>');
    // Contact details as the listing gives them
    var contact = [];
    if (/^\+?[\d\s()-]{7,}$/.test(s.phone || '')) contact.push('<a href="tel:' + esc(String(s.phone).replace(/[^\d+]/g, '')) + '">' + esc(s.phone) + '</a>');
    if (/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(s.email || '')) contact.push('<a href="mailto:' + esc(s.email) + '">' + esc(s.email) + '</a>');
    (s.social || []).forEach(function (u) {
      var m = /^(https:\/\/(?:www\.)?(facebook|instagram|tiktok|youtube|twitter|x|linkedin)\.com\/)/i.exec(u || '');
      if (m) contact.push('<a href="' + esc(u) + '" target="_blank" rel="noopener nofollow">' + esc(m[2].charAt(0).toUpperCase() + m[2].slice(1).toLowerCase()) + ' ↗</a>');
    });
    if (s.url) links.unshift('<a href="' + esc(s.url) + '">Details</a>');
    // A fuller page for this one seller (description, price list if we have one, contact block) -
    // separate from this quick popup, reached without leaving the map's current view.
    links.unshift('<a href="javascript:void(0)" data-profile="' + esc(s.id) + '">Full profile →</a>');
    return '<div class="popup"><div class="ptype">' + esc(KINDS[s.kind].label) + '</div><h4>' + esc(s.name) + '</h4>' +
      (animalsOf(s).length || (s.also || []).length ? '<div class="tags">' + animalsOf(s).concat(s.also || []).map(function (a) { return '<span>' + esc(a) + '</span>'; }).join('') + '</div>' : '') +
      ((s.also || []).length ? '<p>Also sells: ' + esc((s.also || []).map(function (a) { return a.charAt(0).toUpperCase() + a.slice(1); }).join(', ')) + '</p>' : '') +
      (s.note && s.note !== 'Butcher: Google Maps listing checked.' ? '<p>' + esc(s.note) + '</p>' : '') +
      (where ? '<p>' + esc(where) + '</p>' : '') + (s.description && s.sources && s.sources.indexOf('getrawmilk') !== -1 ? '<p>' + esc(s.description) + '</p>' : '') +
      (s.hours ? '<p>Hours: ' + esc(s.hours) + '</p>' : '') + (contact.length ? '<p>' + contact.join(' · ') + '</p>' : '') +
      (s.verified ? '<p><b>Verified</b> against an official register</p>' : '') +
      '<p>' + links.join(' · ') + '</p></div>';
  }

  function renderTypes() {
    var counts = {};
    all.forEach(function (s) { counts[s.kind] = (counts[s.kind] || 0) + 1; });
    $('types').innerHTML = Object.keys(KINDS).filter(function (k) { return counts[k]; }).map(function (k) {
      return '<li><label style="--dot:' + KINDS[k].color + '"><input type="checkbox" data-kind="' + k + '"' + (on[k] === false ? '' : ' checked') + '><i></i>' +
        esc(KINDS[k].label) + ' <span class="n">' + counts[k] + '</span></label></li>';
    }).join('');
  }

  // Animals a listing names (from its species field). Listings without one are hidden while an animal is chosen.
  var ANIMALS = [['cow', 'Cows'], ['goat', 'Goats'], ['sheep', 'Sheep'], ['buffalo', 'Buffalo']];
  function animalsOf(s) {
    if (s._an) return s._an;
    var t = String(s.species || '').toLowerCase();
    s._an = ANIMALS.map(function (a) { return a[0]; }).filter(function (a) { return t.indexOf(a) !== -1 || (a === 'cow' && /cattle|jersey|ayrshire|friesian|guernsey/.test(t)); });
    return s._an;
  }
  // Does this listing sell a product? Butchers sell beef as a matter of course, so they count for beef even when the source does not list it.
  // Organic only counts where the listing's own name or notes say so. Nothing is assumed.
  function sellsOf(s, a) {
    if (a === 'organic') return /organic/i.test((s.name || '') + ' ' + (s.note || ''));
    return (s.also || []).indexOf(a) !== -1 || (a === 'beef' && s.kind === 'butcher');
  }
  function renderAnimals() {
    var el = $('animals'); if (!el) return;
    var c = {}; all.forEach(function (s) { if (!country || s._c === country) animalsOf(s).forEach(function (a) { c[a] = (c[a] || 0) + 1; }); });
    var x = {}; all.forEach(function (s) { if (!country || s._c === country) ['eggs', 'beef', 'pork', 'chicken', 'butter', 'cream', 'organic'].forEach(function (a) { if (sellsOf(s, a)) x[a] = (x[a] || 0) + 1; }); });
    var ex = $('extras');
    if (ex) ex.innerHTML = ['eggs', 'beef', 'pork', 'chicken', 'butter', 'cream', 'organic'].filter(function (a) { return x[a]; }).map(function (a) {
      return '<button type="button" data-ex="' + a + '" aria-pressed="' + (extra === a) + '">' + a.charAt(0).toUpperCase() + a.slice(1) + '<span class="n">' + x[a] + '</span></button>';
    }).join('');
    if (ex) ex.parentNode.hidden = !ex.innerHTML;
    el.innerHTML = '<button type="button" data-an="" aria-pressed="' + (!animal) + '">Any</button>' + ANIMALS.filter(function (a) { return c[a[0]]; }).map(function (a) {
      return '<button type="button" data-an="' + a[0] + '" aria-pressed="' + (animal === a[0]) + '">' + a[1] + '<span class="n">' + c[a[0]] + '</span></button>';
    }).join('');
  }

  function visible() {
    var tokens = norm(q).split(' ').filter(Boolean), pc = q.replace(/\s+/g, '').toUpperCase();
    return all.filter(function (s) {
      if (searchFocus && searchFocus.indexOf(s.id) === -1) return false;
      if (on[s.kind] === false) return false;
      if (country && s._c !== country) return false;
      if (animal && animalsOf(s).indexOf(animal) === -1) return false;
      if (extra && !sellsOf(s, extra)) return false;
      if (!tokens.length) return true;
      return tokens.every(function (t) { return s._h.indexOf(t) !== -1; }) || (pc.length >= 2 && s._pc.indexOf(pc) === 0);
    });
  }

  // Region map: England's regions, Wales and Scotland, shaded by how many listings each has. Click one to zoom to it.
  function inRing(lat, lon, r) {
    var c = false;
    for (var i = 0, j = r.length - 1; i < r.length; j = i++) {
      var xi = r[i][0], yi = r[i][1], xj = r[j][0], yj = r[j][1];
      if ((yi > lat) !== (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) c = !c;
    }
    return c;
  }
  function inFeature(lat, lon, f) {
    var g = f.geometry, polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
    for (var i = 0; i < polys.length; i++) if (inRing(lat, lon, polys[i][0])) return true;
    return false;
  }
  // A harbourside or island place can sit just outside the simplified region outline even though it
  // plainly belongs to one region - without this fallback such a place matched no region at all, so
  // it never showed up under any choice in "choose a region", in that region's shaded count, or when
  // clicking that region on the map. Falls back to whichever region's boundary is nearest.
  // `tier` keeps the two granularities of region ('broad' - the original 9 English regions plus
  // Scotland/Wales/Northern Ireland/the Irish counties; 'county' - the ~218 current GB counties and
  // unitary authorities, e.g. Buckinghamshire, added later so a search for any UK county resolves to
  // its own real boundary too) from matching each other: the two sets of polygons overlap in area
  // (a county sits inside a broad region), so without a tier filter, whichever set happened to be
  // checked first would always win and the other would never match any point at all. Pass the tier
  // of whichever single feature you're trying to match a point against; omit it only when any match
  // at either tier is fine.
  function regionOf(lat, lon, tier) {
    if (!regions) return null;
    for (var i = 0; i < regions.features.length; i++) {
      var f = regions.features[i];
      if (tier && f.properties.tier !== tier) continue;
      if (f._bb && f._bb.contains([lat, lon]) && inFeature(lat, lon, f)) return f;
    }
    var best = null, bestD = Infinity;
    for (var j = 0; j < regions.features.length; j++) {
      var g = regions.features[j];
      if (tier && g.properties.tier !== tier) continue;
      var polys = g.geometry.type === 'Polygon' ? [g.geometry.coordinates] : g.geometry.coordinates;
      for (var p = 0; p < polys.length; p++) {
        var ring = polys[p][0];
        for (var k = 0; k < ring.length; k++) {
          var dx = ring[k][0] - lon, dy = ring[k][1] - lat, d = dx * dx + dy * dy;
          if (d < bestD) { bestD = d; best = g; }
        }
      }
    }
    return best;
  }
  var regionMax = 1;
  // Shading strength follows the number of listings in a region: none, light, or deeper green for more
  function regionStyle(f) {
    var t = f._n ? 0.1 + 0.38 * Math.sqrt(f._n / regionMax) : 0;
    return { color: '#173c29', weight: 0, opacity: 0, fillColor: '#2f6b4a', fillOpacity: t }; // shading only: no outlines drawn around regions
  }
  function shadeRegions(list) {
    if (!regions || !map) return;
    // The shaded overlay stays at the original broad-region granularity only - shading all ~218
    // counties too, on top of the broad regions, would double up as two stacked, differently-counted
    // green tints over the same ground and look like a rendering bug rather than two ways to search.
    regions.features.forEach(function (f) { f._n = 0; });
    list.forEach(function (s) {
      var f = regionOf(s.lat, s.lon, 'broad');
      if (f) f._n++;
    });
    var max = 1; regions.features.forEach(function (f) { if (f.properties.tier === 'broad' && f._n > max) max = f._n; });
    regionMax = max;
    // Build the region layer once, then only restyle it on each filter change (rebuilding it was the slow part)
    if (!regionLayer) {
      regionLayer = L.geoJSON(regions, {
        pane: 'regions',
        filter: function (f) { return f.properties.tier === 'broad'; },
        renderer: canvasR, // shaded regions drawn on the shared canvas: cheaper to repaint while panning
        style: regionStyle,
        onEachFeature: function (f, l) {
          l.bindTooltip(function () { return esc(f.properties.name) + ' <b>' + f._n + '</b>'; }, { sticky: true, className: 'rtip', direction: 'top' });
          l.on('mouseover', function () { l.setStyle({ fillColor: '#173c29', fillOpacity: 0.55 }); });
          l.on('mouseout', function () { regionLayer.resetStyle(l); });
          l.on('click', function () { flyToRegion(l.getBounds(), { padding: [20, 20], duration: 0.9, easeLinearity: 0.35, cage: true }); });
        }
      }).addTo(map);
    } else {
      regionLayer.eachLayer(function (l) { l.setStyle(regionStyle(l.feature)); });
    }
    toggleRegions();
  }
  function toggleRegions() {
    if (!regionLayer) return;
    var show = map.getZoom() < 8.5;
    regionLayer.eachLayer(function (l) { l.setStyle(show ? {} : { fillOpacity: 0, opacity: 0 }); if (show) regionLayer.resetStyle(l); l.options.interactive = show; if (l._path) l._path.style.pointerEvents = show ? '' : 'none'; });
  }

  // A cluster badge's default position is the running average (centroid) of every pin folded into it. Along
  // a thin peninsula or bay - Cornwall most of all - that average point can land just offshore, in open
  // water, even though every real listing inside the cluster sits correctly on land either side of it; this
  // is what put badges out in the sea with nothing under them. Snap each badge instead to whichever of its
  // own member pins is closest to that average point: always one of our own already-geocoded listing
  // positions, so a badge can never show where no listing actually is.
  function snapClusterBadges() {
    if (!map) return;
    map.eachLayer(function (l) {
      if (typeof l.getAllChildMarkers !== 'function' || typeof l.getChildCount !== 'function' || l.getChildCount() < 2) return;
      var c = l.getLatLng(), kids = l.getAllChildMarkers(), best = null, bestD = Infinity;
      for (var i = 0; i < kids.length; i++) {
        var ll = kids[i].getLatLng(), dx = ll.lat - c.lat, dy = ll.lng - c.lng, d = dx * dx + dy * dy;
        if (d < bestD) { bestD = d; best = ll; }
      }
      if (best && (best.lat !== c.lat || best.lng !== c.lng)) l.setLatLng(best);
    });
  }

  var canvasR = null; // one canvas for all pins: far fewer DOM nodes to repaint than one SVG element per pin
  function render(fit) {
    if (!map) return;
    var list = visible();
    cluster.clearLayers();
    cluster.addLayers(list.map(function (s) { return markerOf[s.id]; }));
    $('mcount').textContent = list.length + (list.length === 1 ? ' place' : ' places') + ' shown of ' + all.length + '.';
    if (fit && list.length) { var b = cluster.getBounds(); if (b.isValid()) map.fitBounds(b, { maxZoom: 12, padding: [24, 24] }); }
    listInView();
    shadeRegions(list);
    writeHash();
  }

  // Narrows which pins are shown to a search match; colour never changes. Call with null/[] to go back to showing everything.
  function paintFocus(ids) {
    // Matched pins used to turn red while a search/region filter was active; kept at the normal
    // green always, so the color never changes - only which pins are shown does.
    focusIds.forEach(function (id) {
      var m = markerOf[id], s = dataOf[id];
      if (m && s) m.setStyle({ color: '#fff', weight: 1.5, fillColor: KINDS[s.kind].color, fillOpacity: s.approx ? 0.55 : 1, radius: 6 });
    });
    focusIds = ids || [];
    focusIds.forEach(function (id) {
      var m = markerOf[id], s = dataOf[id];
      if (m && s) m.setStyle({ color: '#fff', weight: 1.5, fillColor: KINDS[s.kind].color, fillOpacity: s.approx ? 0.55 : 1, radius: 6 });
    });
  }
  // Narrows the map to just a search's matches (or back to everything with null) and re-highlights them.
  function setFocus(ids) {
    paintFocus([]);
    searchFocus = ids && ids.length ? ids : null;
    render(false);
    if (searchFocus) paintFocus(searchFocus);
  }

  // Shows all of the UK, and locks the map to that view: no zooming out or panning beyond it.
  function lockView() {
    map.setMaxBounds(null);
    map.setMinZoom(0);
    map.fitBounds(BOUNDS, { animate: false });
    map.setMinZoom(map.getZoom());
    map.setMaxBounds(map.getBounds().pad(0.04));
  }

  // Flies to a region's (or a search's) bounds. Releases any earlier pan/zoom clamp first -
  // otherwise an older, narrower one could cut the fly-to short. What it locks to once the
  // animation finishes depends on opts.cage:
  //  - omitted/false (a "near me" search or postcode result): puts back the same whole-UK clamp
  //    lockView() uses, so a search for one place doesn't also wall off the rest of the map.
  //  - true (an actual region pick: the region dropdown, a region clicked on the map, "England"/
  //    "Wales"): clamps panning and min-zoom to THAT region's own bounds (padded a bit so it isn't
  //    claustrophobic), so picking a region actually keeps the view on that region rather than
  //    drifting straight back to the whole UK. This always starts from a released clamp and cages
  //    fresh to the one bounds passed in for THIS pick - never narrowing further from whatever was
  //    already in place - which is what the old "stuck on one small patch with no way to zoom back
  //    out" bug came from. The only way out of this cage is the explicit "UK" button, which calls
  //    lockView() to fully release it.
  function flyToRegion(bounds, opts) {
    map.setMaxBounds(null);
    map.setMinZoom(0);
    var cage = opts && opts.cage;
    map.flyToBounds(bounds, opts);
    map.once('moveend', function () {
      if (cage) { map.setMinZoom(map.getBoundsZoom(bounds)); map.setMaxBounds(bounds.pad(0.3)); }
      else { map.setMinZoom(map.getBoundsZoom(BOUNDS)); map.setMaxBounds(BOUNDS.pad(0.04)); }
    });
  }

  // Place and shop names drawn on the map. Shop names come first and win any overlap; town names fill the gaps.
  function updateLabels() {
    if (!map || !labelLayer) return;
    labelLayer.clearLayers();
    var z = map.getZoom(), size = map.getSize(), taken = [], made = 0;
    var soft = []; // pins and cluster badges: small towns avoid them, big cities are drawn on top of them
    var bigTaken = []; // capitals/big-city label boxes only, so two of them are never forced to overlap each other
    function overlaps(x, y, w, h, list) {
      for (var i = 0; i < list.length; i++) { var t = list[i]; if (x < t[0] + t[2] && x + w > t[0] && y < t[1] + t[3] && y + h > t[1]) return true; }
      return false;
    }
    function free(x, y, w, h, big) {
      if (x + w < 0 || y + h < 0 || x - w > size.x || y - h > size.y) return false;
      var all = big ? taken : taken.concat(soft);
      if (overlaps(x, y, w, h, all)) return false;
      taken.push([x, y, w, h]); if (big) bigTaken.push([x, y, w, h]); return true;
    }
    function label(ll, text, cls, dx, dy, rw, dot) {
      // rw: right-aligned in a box of that width, so a name left of its pin ends right next to it
      // dot: marks the exact point with a small dot (capitals/big cities), sitting at the marker's true position, not the offset text
      var at = dx == null ? '' : ' style="left:' + Math.round(dx) + 'px;top:' + Math.round(dy) + 'px' + (rw ? ';width:' + Math.round(rw) + 'px;text-align:right' : '') + '"';
      // Town and city names (not shop names) connect to the same "what's nearby" view as searching that place by name,
      // so tapping London or Epping on the map works the same as typing it into the finder.
      var clickable = /(^|\s)plc(\s|$)/.test(cls);
      var html = (dot ? '<i class="plcdot"></i>' : '') + '<span' + at + '>' + esc(text) + '</span>';
      var mk = L.marker(ll, { icon: L.divIcon({ className: 'lbl ' + cls + (clickable ? ' clk' : ''), html: html, iconSize: [0, 0] }), interactive: clickable, keyboard: false, pane: 'names' }).addTo(labelLayer);
      if (clickable) mk.on('click', function () { goTo(ll[0], ll[1], text); });
    }
    var b = map.getBounds().pad(0.1), shown = [], vis = visible(); // work out the visible list once per redraw, not once per step
    vis.filter(function (s) { return b.contains([s.lat, s.lon]); }).slice(0, 300).forEach(function (s) {
      var m = markerOf[s.id];
      if (!m || (map.hasLayer && !map.hasLayer(m))) return; // still inside a cluster
      var pt = map.latLngToContainerPoint([s.lat, s.lon]);
      soft.push([pt.x - 8, pt.y - 8, 16, 16]); // keep town names off the pins
      shown.push([s, pt]);
    });
    // Cluster badges: work out where each one is from the data (the drawn badges may still be animating),
    // so town names are placed beside them, never under them.
    try {
      var seenC = {};
      vis.forEach(function (st) {
        var m = markerOf[st.id], par = m && cluster.getVisibleParent ? cluster.getVisibleParent(m) : null;
        if (!par || par === m || seenC[L.stamp(par)]) return;
        seenC[L.stamp(par)] = 1;
        var cp = map.latLngToContainerPoint(par.getLatLng()), n = par.getChildCount ? par.getChildCount() : 2, d = (n < 10 ? 28 : n < 100 ? 34 : 42) + 6;
        taken.push([cp.x - d / 2, cp.y - d / 2, d, d]);
      });
    } catch (e) { /* cluster layer not ready */ }
    try {
      var cr2 = map.getContainer().getBoundingClientRect();
      Array.prototype.forEach.call(map.getContainer().parentNode.querySelectorAll('.tag, .jump, .rkey, .leaflet-control'), function (el) {
        var r = el.getBoundingClientRect();
        if (r.width) taken.push([r.left - cr2.left - 4, r.top - cr2.top - 4, r.width + 8, r.height + 8]);
      });
    } catch (e) { /* no layout available */ }
    // No population floor at all any more (there used to be a ladder here, then a lowered ladder - see
    // /home/claude/farmshops-code/public/farmshops/TOWN_LABELS.md for that history): every one of the
    // 4,577 towns in places.json is now a label candidate at every zoom. What actually ends up on
    // screen is still controlled entirely by the candidate cap and maxTowns below, plus the
    // collision-avoidance placement loop, which only ever draws as many names as actually fit without
    // overlapping - so this can never crowd the map, it only ever gives it a bigger pool to pick the
    // best-fitting names from. places.json is sorted biggest-population-first, so when the pool is
    // capped, the biggest places nearby are always the ones kept.
    var min = 0;
    if (z >= 13 || vectorBase) min = Infinity; // the basemap's own street and place names take over (vector map: at every zoom)
    // Every officially city-status place in the UK (gov.uk's published list, Aug 2022 - 76 cities: 55
    // England, 8 Scotland, 7 Wales, 6 Northern Ireland), always labeled, even zoomed out to the whole
    // UK+Ireland, regardless of the population cutoff above (city-proper populations undercount how "big"
    // some of these read to people, and several - Ely, Wells, Ripon, Lichfield, Truro, St Davids - are
    // small market towns by population but are still real, official cities).
    // Most names here match exactly one entry in places.json, or every entry sharing the name is itself
    // a genuine city (Bangor: both the Northern Ireland and the Welsh one) - `true` allows any of those,
    // guarded by isCity() below against an unrelated zero-population duplicate of the same name turning
    // up elsewhere (this happens with Preston). A couple of names are shared with unrelated smaller places
    // in the same dataset (Derry, Co. Galway; six other Newports) - those get the one country letter
    // ('N'/'W'/etc.) that actually belongs to the city, so only that entry is forced to show.
    var MUST_SHOW = {
      'London': true, 'City of Westminster': true, 'Birmingham': true, 'Manchester': true, 'Liverpool': true,
      'Leeds': true, 'Bristol': true, 'Sheffield': true, 'Newcastle upon Tyne': true, 'Nottingham': true,
      'Bath': true, 'Bradford': true, 'Brighton': true, 'Cambridge': true, 'Canterbury': true, 'Carlisle': true,
      'Chelmsford': true, 'Chester': true, 'Chichester': true, 'Colchester': true, 'Coventry': true, 'Derby': true,
      'Doncaster': true, 'Durham': true, 'Ely': true, 'Exeter': true, 'Gloucester': true, 'Hereford': true,
      'Kingston upon Hull': true, 'Lancaster': true, 'Leicester': true, 'Lichfield': true, 'Lincoln': true,
      'Milton Keynes': true, 'Norwich': true, 'Oxford': true, 'Peterborough': true, 'Plymouth': true,
      'Portsmouth': true, 'Preston': true, 'Ripon': true, 'Salford': true, 'Salisbury': true, 'Southampton': true,
      'Southend-on-Sea': true, 'St Albans': true, 'Stoke-on-Trent': true, 'Sunderland': true, 'Truro': true,
      'Wakefield': true, 'Wells': true, 'Winchester': true, 'Wolverhampton': true, 'Worcester': true, 'York': true,
      'Edinburgh': true, 'Glasgow': true, 'Aberdeen': true, 'Dundee': true, 'Dunfermline': true,
      'Inverness': true, 'Perth': true, 'Stirling': true,
      'Cardiff': true, 'Swansea': true, 'Newport': 'W', 'Wrexham': true, 'Saint Asaph': true, 'Saint Davids': true,
      'Belfast': true, 'Armagh': true, 'Bangor': true, 'Lisburn': true, 'Derry': 'N', 'Newry': true
    };
    // True for the one places.json entry (of possibly several sharing a name) that MUST_SHOW actually
    // means: a plain `true` needs a real population (screens out a zero-population placeholder duplicate
    // of a city's name); a country letter needs that letter to match (screens out an unrelated same-named
    // town or village elsewhere in the UK or Ireland).
    function isCity(p0) {
      var v = MUST_SHOW[p0[0]];
      if (!v) return false;
      return v === true ? p0[3] > 0 : v === p0[4];
    }
    var DISPLAY_NAME = { 'Newcastle upon Tyne': 'Newcastle' }; // shorter label on the map; the full name still matches in search
    var cand = [];
    for (var i = 0; i < places.length && cand.length < 2000; i++) {
      var p0 = places[i];
      if (p0[4] === 'I') continue; // Republic of Ireland: out of scope for this UK map (no shop data shown there either) - 'N' (Northern Ireland) still shows, it's part of the UK
      if (p0[3] < min && !isCity(p0)) continue;
      if (b.contains([p0[1], p0[2]])) cand.push(p0);
    }
    // Reserve the exact spots of the biggest towns first, so no name is ever drawn over another town's position.
    cand.slice(0, 260).forEach(function (p0) { var d = map.latLngToContainerPoint([p0[1], p0[2]]); taken.push([d.x - 4, d.y - 4, 8, 8]); });
    var maxTowns = size.x < 700 ? 130 : 260; // phones: fewer town names, so the small screen stays readable and quick to redraw
    for (var ci = 0; ci < cand.length && made < maxTowns; ci++) {
      var p = cand[ci];
      var pt2 = map.latLngToContainerPoint([p[1], p[2]]), big = isCity(p) || (p[4] === 'E' && p[3] >= 450000) || (p[4] === 'I' && p[3] >= 80000) || (p[4] !== 'E' && p[4] !== 'I' && p[3] >= 150000);
      var dispName = DISPLAY_NAME[p[0]] || p[0];
      var w2 = dispName.length * (big ? 10 : 6.8) + 12, h2 = big ? 17 : 16;
      var gap = big ? 10 : 8; // a little extra clearance for city names, so neighbouring cities (Leeds/Liverpool, Glasgow/Newcastle) don't crowd together
      // right, left, above, below, then the corners
      var spots = [[gap, -h2 / 2], [-w2 - gap, -h2 / 2], [-w2 / 2, -h2 - gap + 2], [-w2 / 2, gap - 2],
        [gap + 2, -h2 - gap + 2], [-w2 - gap - 2, -h2 - gap + 2], [gap + 2, gap - 2], [-w2 - gap - 2, gap - 2]], placed = false; // always beside the dot that marks the exact spot
      var size = map.getSize();
      // Big cities are allowed to sit on top of a pin/cluster badge if they must (see below), but they
      // shouldn't default to it: a big city is exactly the place with the most nearby listings, so without
      // this pass the busiest cities (Liverpool, Aberdeen, Nottingham...) were also the ones whose name was
      // most often stamped straight over a cluster badge, since the old code never even tried a cluster-free
      // spot first. Try the 8 spots once requiring both taken and pins/clusters to be clear, same as a small town.
      if (big) {
        for (var kb = 0; kb < spots.length && !placed; kb++) {
          var lxb = pt2.x + spots[kb][0], lyb = pt2.y + spots[kb][1];
          if (lxb < 4 || lyb < 4 || lxb + w2 > size.x - 4 || lyb + h2 > size.y - 4) continue;
          if (!overlaps(lxb, lyb, w2, h2, taken) && !overlaps(lxb, lyb, w2, h2, soft)) {
            label([p[1], p[2]], dispName, 'plc big', spots[kb][0], spots[kb][1], null, true);
            taken.push([lxb, lyb, w2, h2]); bigTaken.push([lxb, lyb, w2, h2]); placed = true; made++;
          }
        }
      }
      for (var k = 0; k < spots.length && !placed; k++) {
        var lx = pt2.x + spots[k][0], ly = pt2.y + spots[k][1];
        if (lx < 4 || ly < 4 || lx + w2 > size.x - 4 || ly + h2 > size.y - 4) continue; // keep names fully on screen
        if (free(lx, ly, w2, h2, big)) { label([p[1], p[2]], dispName, big ? 'plc big' : 'plc', spots[k][0], spots[k][1], null, big); placed = true; made++; }
      }
      // Capitals and big cities: a dense cluster of pins can block every nearby spot (this happens over London),
      // so try the same 8 spots again ignoring pins/clusters — but never ignoring another big city's name, or
      // two of them end up stamped on top of each other (this happened with London/Cardiff/Bristol when packed
      // close together). If even that fails, skip the label this frame rather than render an unreadable overlap.
      if (!placed && isCity(p)) {
        for (var k3 = 0; k3 < spots.length && !placed; k3++) {
          var lx3 = pt2.x + spots[k3][0], ly3 = pt2.y + spots[k3][1];
          if (lx3 < 4 || ly3 < 4 || lx3 + w2 > size.x - 4 || ly3 + h2 > size.y - 4) continue;
          if (!overlaps(lx3, ly3, w2, h2, bigTaken)) {
            label([p[1], p[2]], dispName, 'plc big', spots[k3][0], spots[k3][1], null, true);
            taken.push([lx3, ly3, w2, h2]); bigTaken.push([lx3, ly3, w2, h2]); placed = true; made++;
          }
        }
      }
    }
    if (z >= 9) { // farm and shop names, from regional zoom; crowded areas show fewer until you zoom in
      shown.forEach(function (e) {
        var s = e[0], pt = e[1], w = Math.min(s.name.length, 28) * 7.2 + 14, sz = map.getSize(), txt = s.name.length > 30 ? s.name.slice(0, 29) + '…' : s.name;
        // right of the pin if it fits on screen, otherwise left of it; never cut off at the edge
        if (pt.x < 0 || pt.y < 0 || pt.x > sz.x || pt.y > sz.y) return; // pin is off screen
        if (pt.x + 9 + w < sz.x - 4 && free(pt.x + 9, pt.y - 9, w, 18)) label([s.lat, s.lon], txt, 'shl');
        else if (pt.x - 9 - w > 4 && free(pt.x - 9 - w, pt.y - 9, w, 18)) label([s.lat, s.lon], txt, 'shl', -9 - w, -9, w);
      });
    }
  }

  function listInView() {
    if (!map || !$('inview')) return;
    var vis = visible(), b = map.getBounds(), list = vis.filter(function (s) { return b.contains([s.lat, s.lon]); });
    if (!vis.length && all.length) {
      $('inviewn').textContent = 'No places match';
      $('inview').innerHTML = '<li class="none">Nothing matches these filters. <button type="button" class="reset" data-reset>Clear all filters</button></li>';
      return;
    }
    $('inviewn').textContent = list.length + (list.length === 1 ? ' place' : ' places') + ' on the map';
    if (origin) list.forEach(function (s) { s._d = origin.distanceTo([s.lat, s.lon]); });
    list.sort(function (a, z) { return origin ? a._d - z._d : a.name.localeCompare(z.name, 'en'); });
    // Used to stop at the first 60 and tell you to zoom in for the rest, even though this only
    // rebuilds once per completed pan/zoom (not on every frame) - listing every match actually in
    // view is cheap, so nothing is held back any more.
    $('inview').innerHTML = list.length ? list.map(function (s) {
      return '<li><button type="button" data-id="' + esc(s.id) + '"><b>' + esc(s.name) + '</b><small><i style="background:' + KINDS[s.kind].color + '"></i>' +
        esc(KINDS[s.kind].label + (s.town || s.area ? ' · ' + (s.town || s.area) : '') + (origin ? ' · ' + (s._d / 1609.34 < 10 ? (s._d / 1609.34).toFixed(1) : Math.round(s._d / 1609.34)) + ' mi' : '')) + '</small></button></li>';
    }).join('') : '<li class="none">Nothing in this part of the map. Zoom out or move the map.</li>';
  }

  // Place finder: type a town, village or postcode, or use your location. The list then sorts by distance.
  var accMark = null;
  function nearIdsFor(radiusM) { return all.filter(function (s) { return origin.distanceTo([s.lat, s.lon]) <= radiusM; }).map(function (s) { return s.id; }); }
  function goTo(lat, lon, label, acc, mi, skipSave) {
    origin = L.latLng(lat, lon);
    originLabel = label; originAcc = acc || null;
    // Searching a place while a region was still selected would otherwise leave the region
    // dropdown showing a stale name even though the map has moved on to the new search.
    var regionSelG = $('regionSel'); if (regionSelG) regionSelG.value = '';
    if (mi) radiusMi = mi;
    if (originMark) map.removeLayer(originMark);
    if (accMark) map.removeLayer(accMark), accMark = null;
    originMark = L.circleMarker(origin, { radius: 6, color: '#fff', weight: 2, fillColor: '#1d4ed8', fillOpacity: 1, interactive: false }).addTo(map);
    if (acc) accMark = L.circle(origin, { radius: acc, color: '#1d4ed8', weight: 1, fillColor: '#1d4ed8', fillOpacity: 0.08, interactive: false }).addTo(map);
    var nearIds = nearIdsFor(radiusMi * 1609.34);
    setFocus(nearIds);
    var b = nearIds.length ? cluster.getBounds() : null;
    if (b && b.isValid()) flyToRegion(b.pad(0.2), { duration: 1, easeLinearity: 0.35, maxZoom: 14 });
    else map.flyTo(origin, acc && acc < 1000 ? 13 : 11, { duration: 1, easeLinearity: 0.35 });
    $('pfmsg').textContent = label + ': ' + nearIds.length + (nearIds.length === 1 ? ' place' : ' places') + ' within ' + radiusMi + ' miles, shown on the map. Nearest first in the list.';
    var radSel = $('pfradius'), radRow = $('radrow'); if (radSel) radSel.value = String(radiusMi); if (radRow) radRow.hidden = false;
    if (!skipSave) saveLoc(lat, lon, label, acc, radiusMi);
    updateLabels();
  }
  // Changing the radius re-filters around the same origin without a new geolocation prompt or text search.
  // A free number field (1-100 mi) rather than a fixed list of choices, so any distance in that
  // range can be typed directly instead of picking the nearest preset.
  function setupRadius() {
    var sel = $('pfradius'); if (!sel) return;
    function apply() {
      var v = Math.round(Number(sel.value));
      if (!isFinite(v)) v = 15;
      v = Math.max(1, Math.min(100, v));
      sel.value = String(v);
      radiusMi = v;
      if (!origin) return;
      var nearIds = nearIdsFor(radiusMi * 1609.34);
      setFocus(nearIds);
      var b = nearIds.length ? cluster.getBounds() : null;
      if (b && b.isValid()) flyToRegion(b.pad(0.2), { duration: 0.8, easeLinearity: 0.35, maxZoom: 14 });
      $('pfmsg').textContent = (originLabel || 'Your area') + ': ' + nearIds.length + (nearIds.length === 1 ? ' place' : ' places') + ' within ' + radiusMi + ' miles, shown on the map. Nearest first in the list.';
      saveLoc(origin.lat, origin.lng, originLabel, originAcc, radiusMi);
      updateLabels();
    }
    // 'change' (blur/Enter) applies the typed number; the up/down spinner arrows also fire 'change'.
    sel.addEventListener('change', apply);
  }
  // "Browse by region" dropdown: same jump as clicking a shaded region on the map or typing its name,
  // just more discoverable for anyone who'd rather pick from a list.
  function setupRegionSel() {
    var sel = $('regionSel'); if (!sel) return;
    sel.addEventListener('change', function () {
      var name = sel.value;
      if (!name) {
        // Picking "Choose a region..." again clears whichever region was selected before and
        // releases the pan/zoom lock flyToRegion() set, back to the full UK view - otherwise the
        // map stayed stuck on the last region picked, with no way back except reloading the page.
        preSelectView = null; map.closePopup();
        if (originMark) { map.removeLayer(originMark); originMark = null; }
        if (accMark) { map.removeLayer(accMark); accMark = null; }
        origin = null;
        var radRowG = $('radrow'); if (radRowG) radRowG.hidden = true;
        setFocus(null);
        lockView();
        var pfmsg = $('pfmsg'); if (pfmsg) pfmsg.textContent = 'Showing all places on the map.';
        updateLabels();
        return;
      }
      if (!regions) return;
      var f = regions.features.filter(function (ft) { return ft.properties.name === name; })[0];
      if (!f) return;
      preSelectView = null; map.closePopup();
      if (originMark) { map.removeLayer(originMark); originMark = null; }
      if (accMark) { map.removeLayer(accMark); accMark = null; }
      origin = null;
      var radRow = $('radrow'); if (radRow) radRow.hidden = true;
      var ids = all.filter(function (s) { return regionOf(s.lat, s.lon, f.properties.tier) === f; }).map(function (s) { return s.id; });
      setFocus(ids);
      flyToRegion(f._bb || L.geoJSON(f).getBounds(), { padding: [20, 20], duration: 0.9, easeLinearity: 0.35, cage: true });
      // Count what's actually shown (region AND any active type filter, e.g. "Beef"), not just the
      // region's raw total - otherwise picking a region while a filter is on says e.g. "99 places"
      // while the map and the "In view" list beneath it only show the 52 that also match the filter.
      var shownCount = visible().length;
      $('pfmsg').textContent = name + ': ' + shownCount + (shownCount === 1 ? ' place' : ' places') + ' shown on the map.';
      updateLabels();
    });
  }
  function setupSuggest() {
    var openLink = $('suggestOpen'), wrap = $('suggestWrap'), back = $('suggestBack'), closeBtn = $('suggestClose'), form = $('suggestForm'), status = $('sStatus'), lastFocus = null;
    if (!openLink || !wrap || !form) return;
    var CONTACT_EMAIL = 'hello@findfarmsnearyou.uk'; // placeholder: swap for the real inbox this should reach
    function open() {
      lastFocus = document.activeElement;
      wrap.hidden = false;
      requestAnimationFrame(function () { wrap.classList.add('show'); });
      status.textContent = '';
      setTimeout(function () { var el = $('sName'); if (el) el.focus(); }, 60);
      document.addEventListener('keydown', onKey);
    }
    function close() {
      wrap.classList.remove('show');
      document.removeEventListener('keydown', onKey);
      setTimeout(function () { wrap.hidden = true; if (lastFocus && lastFocus.focus) lastFocus.focus(); }, 220);
    }
    function onKey(e) { if (e.key === 'Escape') close(); }
    openLink.addEventListener('click', function (e) { e.preventDefault(); open(); });
    closeBtn.addEventListener('click', close);
    back.addEventListener('click', close);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var name = $('sName').value.trim(), place = $('sPlace').value.trim();
      if (!name || !place) return;
      var kind = $('sKind').value, link = $('sLink').value.trim(), note = $('sNote').value.trim(), email = $('sEmail').value.trim();
      var lines = ['New place suggested on Find Farms Near You: UK', '', 'Name: ' + name, 'Town or postcode: ' + place, 'Type: ' + kind];
      if (link) lines.push('Website/social: ' + link);
      if (note) lines.push('Notes: ' + note);
      if (email) lines.push('Submitted by (reply-to): ' + email);
      var body = lines.join('\n');
      var subject = 'Farm shop suggestion: ' + name;
      var mailto = 'mailto:' + encodeURIComponent(CONTACT_EMAIL) + '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body);
      window.location.href = mailto;
      status.textContent = "Opening your email app to send this. If nothing opens, copy the details below and email them to us.";
      var pre = document.createElement('pre');
      pre.style.cssText = 'white-space:pre-wrap;font-size:12px;background:var(--field);border:1px solid var(--ink);padding:10px;margin-top:10px;user-select:all';
      pre.textContent = 'To: ' + CONTACT_EMAIL + '\nSubject: ' + subject + '\n\n' + body;
      var old = $('sFallback'); if (old) old.remove();
      pre.id = 'sFallback';
      form.appendChild(pre);
    });
  }
  function setupFinder() {
    var inp = $('pf'), list = $('pfl'), seq = 0;
    function hide() { list.hidden = true; list.innerHTML = ''; }
    // One search box for farms and places. Farms are ranked by how well their name matches (whole name, start of name,
    // start of a word, every word, then near misses such as a typo), then towns and villages.
    function near1(a, b) { // true when a and b differ by at most one letter (typo, missing or extra letter)
      if (Math.abs(a.length - b.length) > 1) return false;
      var i = 0, j = 0, d = 0;
      while (i < a.length && j < b.length) { if (a[i] === b[j]) { i++; j++; continue; } if (++d > 1) return false; if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; } }
      return d + (a.length - i) + (b.length - j) <= 1;
    }
    function farmScore(sx, v, toks) {
      var n = sx._n || (sx._n = norm(sx.name)), words = sx._w || (sx._w = n.split(' ')), where = sx._t || (sx._t = norm([sx.town, sx.area, sx.county, sx.postcode, sx.region, sx.address, KINDS[sx.kind].label, sx.description, sx.species, (sx.also || []).join(' ')].join(' ')));
      if (n === v) return 100;
      if (n.indexOf(v) === 0) return 90;
      if (words.some(function (w) { return w.indexOf(v) === 0; })) return 80;
      var inName = toks.filter(function (t) { return n.indexOf(t) !== -1; }).length;
      if (inName === toks.length) return 70;
      var inAll = toks.filter(function (t) { return n.indexOf(t) !== -1 || where.indexOf(t) !== -1; }).length;
      if (inName && inAll === toks.length) return 60; // name word plus the town, e.g. "home farm elwick"
      if (inAll === toks.length) return 50; // products and place, e.g. "raw milk preston", "goat cheese kent"
      // near misses: every word must match the name or place exactly, or the name with one typo
      var typo = function (t) { return t.length >= 4 && words.some(function (w) { return near1(t, w) || near1(t, w.slice(0, t.length)); }); };
      var ok = toks.every(function (t) { return n.indexOf(t) !== -1 || where.indexOf(t) !== -1 || typo(t); });
      var nameHit = toks.some(function (t) { return n.indexOf(t) !== -1 || typo(t); });
      return ok && nameHit && toks.some(typo) ? 40 : 0;
    }
    function suggest() {
      var v = norm(inp.value).trim(); if (v.length < 2) return hide();
      var toks = v.split(' ').filter(function (t) { return t.length > 1; }), i;
      var regionHits = regions ? regions.features.filter(function (f) { return norm(f.properties.name).indexOf(v) === 0; })
        .sort(function (a, b) { return a.properties.name.length - b.properties.name.length; }).slice(0, 3) : [];
      var scored = all.map(function (sx) { return [farmScore(sx, v, toks), sx]; }).filter(function (x) { return x[0] > 0; })
        .sort(function (a, b) { return b[0] - a[0] || a[1].name.localeCompare(b[1].name, 'en'); });
      var farmTop = scored.length ? scored[0][0] : 0;
      var farms = scored.slice(0, 6).map(function (x) { return x[1]; });
      if (!farms.length && toks.length > 1) { // nothing matched every word: show the closest names (all words but one)
        farms = all.map(function (sx) { var n = sx._n || norm(sx.name); return [toks.filter(function (t) { return n.indexOf(t) !== -1; }).length, sx]; })
          .filter(function (x) { return x[0] >= toks.length - 1; }).sort(function (a, b) { return b[0] - a[0] || a[1].name.localeCompare(b[1].name, 'en'); })
          .slice(0, 6).map(function (x) { return x[1]; });
        farmTop = 0; // these are near-misses on the name only, never strong enough to beat an exact place match
      }
      var hit = [];
      for (i = 0; i < places.length && hit.length < 5; i++) if (norm(places[i][0]).indexOf(v) === 0) hit.push(places[i]);
      for (i = 0; i < places.length && hit.length < 5; i++) if (hit.indexOf(places[i]) < 0 && norm(places[i][0]).indexOf(v) > 0) hit.push(places[i]);
      // An exact town/village match (you typed its full name) means "show me what's there", which should
      // win over a farm that only matched because the word happens to appear somewhere in its address —
      // a farm only takes priority when it matched by its own name (score 70+).
      var hitExact = hit.length > 0 && norm(hit[0][0]) === v;
      var rg = { E: 'England', I: 'Ireland', W: 'Wales', S: 'Scotland', N: 'Northern Ireland' };
      var farmsHtml = farms.map(function (sx, k) {
        return '<li><button type="button" data-f="' + k + '"><span class="sf"></span>' + esc(sx.name) + '<small>' + esc([KINDS[sx.kind].label, sx.town || sx.area].filter(Boolean).join(' · ')) + '</small></button></li>';
      }).join('');
      var hitHtml = hit.map(function (p, k) {
        return '<li><button type="button" data-k="' + k + '"><span class="sf"></span>' + esc(p[0]) + '<small>' + rg[p[4]] + (k === 0 && hitExact ? ' — show on map &amp; list all places' : '') + '</small></button></li>';
      }).join('');
      var regionHtml = regionHits.map(function (f, k) {
        return '<li><button type="button" data-rg="' + k + '"><span class="sf"></span>' + esc(f.properties.name) + '<small>' + (f.properties.tier === 'county' ? 'County' : 'Region') + ' — show on map &amp; list all places</small></button></li>';
      }).join('');
      // An exact place name goes first (that's clearly what you meant); otherwise a matching farm name comes first.
      list.innerHTML = regionHtml + (hitExact ? hitHtml + farmsHtml : farmsHtml + hitHtml);
      list._hit = hit; list._farms = farms; list._regions = regionHits; list._farmTop = farmTop; list._hitExact = hitExact;
      list.hidden = !(hit.length + farms.length + regionHits.length);
    }
    function openFarm(sx) {
      hide(); inp.value = sx.name;
      setFocus(null);
      rememberViewBeforeSelect();
      map.flyTo([sx.lat, sx.lon], Math.max(map.getZoom(), 14), { duration: 0.9, easeLinearity: 0.35 });
      L.popup({ offset: [0, -6] }).setLatLng([sx.lat, sx.lon]).setContent(popup(sx)).openOn(map);
      $('pfmsg').textContent = '';
    }
    function openRegion(f) {
      hide(); inp.value = f.properties.name;
      preSelectView = null; map.closePopup();
      if (originMark) { map.removeLayer(originMark); originMark = null; }
      if (accMark) { map.removeLayer(accMark); accMark = null; }
      origin = null;
      var radRow2 = $('radrow'); if (radRow2) radRow2.hidden = true;
      var regionSel2 = $('regionSel'); if (regionSel2) regionSel2.value = '';
      var ids = all.filter(function (s) { return regionOf(s.lat, s.lon, f.properties.tier) === f; }).map(function (s) { return s.id; });
      setFocus(ids);
      flyToRegion(f._bb || L.geoJSON(f).getBounds(), { padding: [20, 20], duration: 0.9, easeLinearity: 0.35, cage: true });
      // Count what's actually shown (region AND any active type filter), not the region's raw total - see the matching fix in setupRegionSel().
      var shownCount2 = visible().length;
      $('pfmsg').textContent = f.properties.name + ': ' + shownCount2 + (shownCount2 === 1 ? ' place' : ' places') + ' shown on the map.';
      updateLabels();
    }
    inp.addEventListener('input', suggest);
    list.addEventListener('click', function (e) {
      var rgb = e.target.closest && e.target.closest('button[data-rg]');
      if (rgb) return openRegion(list._regions[+rgb.getAttribute('data-rg')]);
      var f = e.target.closest && e.target.closest('button[data-f]');
      if (f) return openFarm(list._farms[+f.getAttribute('data-f')]);
      var b = e.target.closest && e.target.closest('button[data-k]'); if (!b) return;
      var p = list._hit[+b.getAttribute('data-k')]; inp.value = p[0]; hide(); goTo(p[1], p[2], p[0]);
    });
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') return hide();
      if (e.key !== 'Enter') return;
      e.preventDefault();
      var v = inp.value.trim(), first = list._hit && list._hit[0];
      if (/^[A-Za-z]{1,2}\d[A-Za-z\d]?\s*\d[A-Za-z]{2}$/.test(v)) { // UK postcode
        var my = ++seq;
        fetch('https://api.postcodes.io/postcodes/' + encodeURIComponent(v.replace(/\s+/g, ''))).then(function (r) { return r.json(); }).then(function (d) {
          if (my !== seq) return;
          if (d && d.result) { hide(); goTo(d.result.latitude, d.result.longitude, v.toUpperCase()); } else $('pfmsg').textContent = 'No match for that postcode.';
        }).catch(function () { $('pfmsg').textContent = 'Postcode lookup is unavailable. Try a town name.'; });
      } else if (list._regions && list._regions.length) openRegion(list._regions[0]);
      // An exact city/town match always wins on Enter, same as it's already shown first in the dropdown —
      // otherwise a shop literally named "Nottingham Fishmonger" etc. can outscore the city itself (90 vs
      // the old 70 cutoff) and hitting Enter after typing "Nottingham" opens one shop instead of showing
      // the whole city, which is never what someone typing just a city name means.
      else if (first && list._hitExact) { inp.value = first[0]; hide(); goTo(first[1], first[2], first[0]); }
      else if (list._farms && list._farms.length) openFarm(list._farms[0]);
      else if (first) { inp.value = first[0]; hide(); goTo(first[1], first[2], first[0]); }
      else $('pfmsg').textContent = 'No farm or place by that name. Try fewer words or a nearby town.';
    });
    document.addEventListener('click', function (e) { if (!e.target.closest || !e.target.closest('.find')) hide(); });
    $('near').addEventListener('click', function () {
      if (!navigator.geolocation) { $('pfmsg').textContent = 'Your browser cannot share its location.'; return; }
      $('pfmsg').textContent = 'Finding you…';
      // Ask for the GPS-quality fix (not a Wi-Fi guess) and never reuse an old position.
      navigator.geolocation.getCurrentPosition(function (pos) {
        var ll = L.latLng(pos.coords.latitude, pos.coords.longitude), acc = Math.round(pos.coords.accuracy || 0);
        if (!map.options.maxBounds || !map.options.maxBounds.contains(ll)) { $('pfmsg').textContent = 'You are outside the UK, so there is nothing to show near you.'; return; }
        goTo(ll.lat, ll.lng, 'Your location', acc);
        if (acc > 1000) $('pfmsg').textContent += ' Your position is only accurate to about ' + acc + ' m, so type a town or postcode for a precise result.';
        else if (acc) $('pfmsg').textContent += ' (accurate to about ' + acc + ' m)';
      }, function (err) {
        $('pfmsg').textContent = err && err.code === 1 ? 'Location was blocked. Allow location for this site, or type a town or postcode.' : 'Could not get a precise position. Type a town or postcode instead.';
      }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
    });
  }

  function add(data, c) {
    (data.shops || []).forEach(function (s) {
      if (typeof s.lat !== 'number' || typeof s.lon !== 'number' || !KINDS[s.kind]) return;
      s._c = c;
      s._h = norm([s.name, s.address, s.town, s.area, s.county, s.region, s.postcode, c].join(' '));
      s._pc = String(s.postcode || '').replace(/\s+/g, '').toUpperCase();
      s.id = c.charAt(0) + ':' + s.id;
      // A little bigger on a touchscreen (8px vs 6px radius) so pins are easier to pick out
      // individually with a fingertip before they'd merge into a cluster; canvasR's own
      // tolerance (see init()) pads the actual tap target further still, invisibly.
      if (map) markerOf[s.id] = L.circleMarker([s.lat, s.lon], {
        renderer: canvasR, radius: isTouch ? 8 : 6, color: '#fff', weight: 1.5, dashArray: null, fillColor: KINDS[s.kind].color, fillOpacity: s.approx ? 0.55 : 1
      }).bindPopup(function () { return popup(s); });
      dataOf[s.id] = s;
      all.push(s);
    });
  }

  // The app ships with its own copy of the listings (data-bundle.json), built from the same
  // verified data as the live API. If the live API isn't reachable - no signal, the backend
  // isn't deployed yet, or it errors - the map falls back to that bundled copy instead of
  // showing nothing. This is what makes the app work standalone in an app-store build.
  function fetchBundled() {
    return fetch('data-bundle.json').then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }

  function fetchSource(src, attempt) {
    return fetch(src.url).then(function (r) {
      if (r.status === 503 && attempt < 12) {
        $('mstatus').textContent = 'Some data is still being prepared on the server. The map will update by itself.';
        return new Promise(function (res) { setTimeout(res, 15000); }).then(function () { return fetchSource(src, attempt + 1); });
      }
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).catch(function () {
      return fetchBundled();
    });
  }

  // The view, filters and open listing live in the address, so any view can be shared or bookmarked.
  var openId = '', restoring = false, ready = false, START = location.hash; // the shared link, kept until the data is in
  var profileOpen = false; // whether showProfilePage() is currently showing in place of the map
  function writeHash() {
    if (!map || restoring || !ready || !history.replaceState) return;
    var c = map.getCenter(), parts = [], off = Object.keys(on).filter(function (k) { return on[k] === false; });
    if (country) parts.push('c=' + encodeURIComponent(country));
    if (animal) parts.push('a=' + animal);
    if (extra) parts.push('x=' + extra);
    if (q) parts.push('q=' + encodeURIComponent(q));
    if (off.length) parts.push('off=' + off.join(','));
    if (openId) parts.push('p=' + encodeURIComponent(openId));
    if (profileOpen && openId) parts.push('pg=profile');
    history.replaceState(null, '', '#' + map.getZoom() + '/' + c.lat.toFixed(4) + '/' + c.lng.toFixed(4) + (parts.length ? '?' + parts.join('&') : ''));
  }
  // Shows one seller's full profile page (description, price list, contact) in place of the map -
  // reached from a pin's popup ("Full profile") or a direct ...&p=<id>&pg=profile link.
  function showProfilePage(s) {
    var page = $('placePage'); if (!page || !s) return;
    map.closePopup();
    $('ppType').textContent = KINDS[s.kind] ? KINDS[s.kind].label : '';
    $('ppName').textContent = s.name;
    $('ppWhere').textContent = [s.address, s.town || s.area, s.postcode].filter(Boolean).join(', ');
    var actions = [];
    if (httpUrl(s.website)) actions.push('<a href="' + esc(s.website) + '" target="_blank" rel="noopener nofollow">↗ Visit their website</a>');
    actions.push('<a href="https://www.google.com/maps/dir/?api=1&destination=' + mapsDest(s) + '" target="_blank" rel="noopener">Get directions ↗</a>');
    actions.push('<a href="javascript:void(0)" data-pp-back>← Back to the map</a>');
    $('ppActions').innerHTML = actions.join(' · ');
    var desc = s.profile || s.description || (s.note && s.note !== 'Butcher: Google Maps listing checked.' ? s.note : '') ||
      ('No description yet for this ' + (KINDS[s.kind] ? KINDS[s.kind].label.toLowerCase() : 'seller') + ' - phone or check their website for details.');
    $('ppDesc').textContent = desc;
    var priceWrap = $('ppPriceWrap'), priceTable = $('ppPrices'), priceNote = $('ppPriceNote');
    if ((s.priceList || []).length) {
      priceWrap.hidden = false;
      priceTable.innerHTML = '<tr><th>Item</th><th>Price</th></tr>' + s.priceList.map(function (p) {
        return '<tr><td>' + esc(p.item) + '</td><td class="pr">' + esc(p.price) + (p.unit ? ' / ' + esc(p.unit) : '') + '</td></tr>';
      }).join('');
      priceNote.textContent = 'Prices as published by the seller' + (s.priceAsOf ? ' (checked ' + esc(s.priceAsOf) + ')' : '') + ' - always confirm before you go.';
    } else {
      priceWrap.hidden = true;
    }
    var contact = [];
    if (/^\+?[\d\s()-]{7,}$/.test(s.phone || '')) contact.push(['Phone', '<a href="tel:' + esc(String(s.phone).replace(/[^\d+]/g, '')) + '">' + esc(s.phone) + '</a>']);
    if (/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(s.email || '')) contact.push(['Email', '<a href="mailto:' + esc(s.email) + '">' + esc(s.email) + '</a>']);
    if (s.hours) contact.push(['Hours', esc(s.hours)]);
    (s.social || []).forEach(function (u) {
      var m = /^(https:\/\/(?:www\.)?(facebook|instagram|tiktok|youtube|twitter|x|linkedin)\.com\/)/i.exec(u || '');
      if (m) contact.push([m[2].charAt(0).toUpperCase() + m[2].slice(1).toLowerCase(), '<a href="' + esc(u) + '" target="_blank" rel="noopener nofollow">Visit ↗</a>']);
    });
    if (s.verified) contact.push(['Verified', 'Checked against an official register']);
    $('ppContact').innerHTML = contact.length ? contact.map(function (c) { return '<dt>' + c[0] + '</dt><dd>' + c[1] + '</dd>'; }).join('') : '<dd>No contact details on file - try their website or social links above.</dd>';
    document.querySelector('.bigmap').hidden = true;
    document.querySelectorAll('.whybuy').forEach(function (w) { w.hidden = true; }); // there are two of these essay sections
    page.hidden = false;
    page.scrollIntoView({ behavior: 'instant', block: 'start' });
    openId = s.id; profileOpen = true; writeHash();
  }
  function hideProfilePage() {
    var page = $('placePage'); if (!page) return;
    page.hidden = true;
    document.querySelector('.bigmap').hidden = false;
    document.querySelectorAll('.whybuy').forEach(function (w) { w.hidden = false; });
    profileOpen = false; writeHash();
    var m = $('bigmap'); if (m && m.scrollIntoView) m.scrollIntoView({ behavior: 'instant', block: 'start' });
  }
  function readHash() {
    ready = true;
    var h = START.replace(/^#/, ''); if (!h) return false;
    var m = h.split('?'), v = m[0].split('/').map(Number), o = {};
    (m[1] || '').split('&').forEach(function (kv) { var i = kv.indexOf('='); if (i > 0) o[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1)); });
    restoring = true;
    if (o.c === 'UK') { country = o.c; }
    if (/^(cow|goat|sheep|buffalo)$/.test(o.a || '')) animal = o.a;
    if (/^(eggs|beef|pork|chicken|butter|cream|organic)$/.test(o.x || '')) extra = o.x;
    if (o.q) { q = o.q; $('q').value = o.q; }
    if (o.off) o.off.split(',').forEach(function (k) { if (KINDS[k]) on[k] = false; });
    renderTypes(); renderAnimals(); render(false);
    if (v.length === 3 && v.every(isFinite)) map.setView([v[1], v[2]], v[0], { animate: false });
    var s = o.p && dataOf[o.p];
    if (s) {
      map.setView([s.lat, s.lon], Math.max(map.getZoom(), 14), { animate: false });
      if (o.pg === 'profile') { showProfilePage(s); } else { L.popup({ offset: [0, -6] }).setLatLng([s.lat, s.lon]).setContent(popup(s)).openOn(map); openId = s.id; }
    }
    restoring = false; writeHash();
    return true;
  }

  function done() {
    if (--pending > 0) return;
    renderTypes();
    renderAnimals();
    $('mstatus').textContent = failed.length ? 'Could not load data for: ' + failed.join(', ') + '.' : '';
    if (!readHash()) render(true);
    // Every visit opens on the whole UK, not zoomed into whatever was searched last time - a
    // returning visit should never look "stuck" on an old search with red pins and a mile radius
    // the person didn't just ask for.
    var ml = $('maploader');
    if (ml) { ml.classList.add('gone'); setTimeout(function () { if (ml.parentNode) ml.parentNode.removeChild(ml); }, 400); }
  }

  function init() {
    if (!window.L) { $('mcount').textContent = 'The map library did not load. Check your connection and reload.'; return; }
    // minZoom/maxBounds are set here, at creation, rather than only once lockView() runs later -
    // lockView() depends on the map's data/layout finishing first, and if that's ever slow, stuck,
    // or fails (e.g. the page's own data fetches not loading), scroll-zooming out should still never
    // be able to leave the UK and show the whole world. This is the hard floor; lockView() tightens
    // it further once everything has actually loaded.
    map = L.map('bigmap', { preferCanvas: true, scrollWheelZoom: !isTouch, zoomControl: false, zoomSnap: 0.5, zoomDelta: 0.5, zoomAnimation: true, easeLinearity: 0.25, maxBoundsViscosity: 1, wheelPxPerZoomLevel: 120, wheelDebounceTime: 60, minZoom: 4, maxBounds: BOUNDS.pad(0.6) }).setView([53.6, -4.5], 5);
    // County/unitary-authority boundaries (used for "search a county" - e.g. typing "Buckinghamshire")
    // are ONS data under the Open Government Licence, which requires credit - given in full on the
    // terms page rather than cluttering the on-map attribution strip.
    map.attributionControl.addAttribution('<a href="terms.html">Map data &amp; licensing</a>');
    // Visible + / − buttons so the map is easy to zoom without a mouse wheel or pinch
    L.control.zoom({ position: 'topright', zoomInTitle: 'Zoom in', zoomOutTitle: 'Zoom out' }).addTo(map);
    // On a touchscreen, a finger covers far more than the 6px dots are drawn at, so without this
    // most taps landed just next to a pin and missed it entirely - tolerance pads out the invisible
    // hit area around every shape on this canvas (the dots, the region shading) without changing how
    // big anything is actually drawn, so the map doesn't look more cluttered on a phone.
    canvasR = L.canvas({ padding: 0.5, tolerance: isTouch ? 10 : 0 });
  // Scroll-wheel zoom is handled by Leaflet itself (scrollWheelZoom + wheelPxPerZoomLevel/
  // wheelDebounceTime above) - a custom accelerator used to live here but made one scroll
  // gesture jump several zoom levels at once, which read as the map "zooming too fast".
    // Basemap. First choice: a vector map (OpenFreeMap "Liberty", OpenStreetMap data) with every road and lane, buildings,
    // road numbers and place and street names at all zooms. If WebGL or the vector map is unavailable, the raster road map is used.
    var OSM_ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
    function rasterBase() {
      // Plain OpenStreetMap raster tiles: no API key, no usage cap tied to one account.
      // (The CARTO raster tiles this used to use now require a key and otherwise just
      // watermark every tile "API KEY REQUIRED" - not worth depending on for a fallback path.)
      // Labels are baked into these tiles already, so no separate labels overlay is needed.
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, subdomains: 'abc', attribution: OSM_ATTR }).addTo(map);
    }
    function boostRoads(m) {
      var MAJOR = /motorway|trunk|primary/, MID = /secondary|tertiary/;
      (m.getStyle().layers || []).forEach(function (ly) {
        if (ly['source-layer'] !== 'transportation' || ly.type !== 'line') return;
        var id = ly.id, f = JSON.stringify(ly.filter || '') + id;
        var from = MAJOR.test(f) ? 4 : MID.test(f) ? 7 : /minor|service|track|path/.test(f) ? 10 : 8;
        try { m.setLayerZoomRange(id, Math.min(ly.minzoom || 0, from), 24); } catch (e) { /* keep style default */ }
        try {
          var w = m.getPaintProperty(id, 'line-width');
          var k = MAJOR.test(f) ? 1.6 : MID.test(f) ? 1.4 : 1.25;
          if (typeof w === 'number') m.setPaintProperty(id, 'line-width', w * k);
          else if (w) m.setPaintProperty(id, 'line-width', ['*', k, w]);
          m.setPaintProperty(id, 'line-opacity', 1);
        } catch (e) { /* expression the style does not allow scaling: leave it */ }
        // Google-like road colours: orange motorways, amber main roads, yellow B roads, white minor roads with grey edges
        if (/rail|path|track|ferry/.test(id)) return;
        var col = /motorway/.test(f) ? '#e8762d' : /trunk|primary/.test(f) ? '#f0a63a' : MID.test(f) ? '#f3c95a' : '#ffffff';
        if (/casing/.test(id)) col = MAJOR.test(f) ? '#b5531a' : '#a8a39a';
        try { m.setPaintProperty(id, 'line-color', col); } catch (e) { /* leave the style's colour */ }
      });
    }
    var webgl = false;
    try { var cv = document.createElement('canvas'); webgl = !!(window.WebGLRenderingContext && (cv.getContext('webgl2') || cv.getContext('webgl'))); } catch (e) { /* no WebGL */ }
    if (L.maplibreGL && window.maplibregl && webgl) {
      try {
        var gl = L.maplibreGL({ style: 'https://tiles.openfreemap.org/styles/liberty', attribution: '<a href="https://openfreemap.org">OpenFreeMap</a> &copy; <a href="https://www.openmaptiles.org/">OpenMapTiles</a> ' + OSM_ATTR }).addTo(map);
        vectorBase = true;
        var glm = gl.getMaplibreMap && gl.getMaplibreMap();
        // Roads stand out at every zoom: main roads from country level, every road and lane from town level, drawn wider and darker.
        if (glm) glm.on('load', function () { boostRoads(glm); });
        if (glm) glm.on('error', function (ev) { if (vectorBase && !glm.isStyleLoaded()) { map.removeLayer(gl); vectorBase = false; rasterBase(); updateLabels(); } });
      } catch (e) { vectorBase = false; rasterBase(); }
    } else rasterBase();
    if (L.control.scale) L.control.scale({ position: 'bottomright', maxWidth: 110, imperial: true, metric: true }).addTo(map);
    cluster = L.markerClusterGroup ? L.markerClusterGroup({
      // No disableClusteringAtZoom: a few listings share the exact same postcode/town-centre geocode (two shops,
      // one building) and would otherwise sit stacked with only the top pin clickable at any zoom. Leaving
      // clustering on at every zoom means a pixel-tight group like that stays a small badge you can tap to
      // spiderfy open — every pin reachable — while distinct locations still separate into plain dots once
      // you're zoomed in past the 28px radius between them.
      showCoverageOnHover: false, removeOutsideVisibleBounds: true, maxClusterRadius: 28, spiderfyOnMaxZoom: true, spiderfyDistanceMultiplier: 1.6, chunkedLoading: true,
      iconCreateFunction: function (c) {
        var n = c.getChildCount(), d = n < 10 ? 28 : n < 100 ? 34 : 42;
        return L.divIcon({ html: '<div class="fcluster" style="width:' + d + 'px;height:' + d + 'px">' + n + '</div>', className: '', iconSize: [d, d] });
      }
    }) : L.layerGroup();
    if (!cluster.addLayers) cluster.addLayers = function (a) { a.forEach(function (m) { cluster.addLayer(m); }); };
    if (!cluster.getBounds) cluster.getBounds = function () { return L.featureGroup(cluster.getLayers()).getBounds(); };
    map.addLayer(cluster);
    map.createPane('names').style.zIndex = 620; // town and farm names sit above the pins and cluster badges (Leaflet's own marker pane is 600, so this must clear it for city names to be clickable)
    labelLayer = L.layerGroup().addTo(map);
    lockView();
    var rz; window.addEventListener('resize', function () { clearTimeout(rz); rz = setTimeout(function () { map.invalidateSize(); lockView(); }, 150); });
    map.createPane('regions').style.zIndex = 350;
    // The side list is rebuilt after movement settles, not on every pan step
    var listTimer = 0;
    function listSoon() { clearTimeout(listTimer); listTimer = setTimeout(listInView, 120); }
    map.on('moveend', listSoon);
    // Place names fade out while the map is moving and come back once it stops, so pans and zooms stay smooth
    var namesPane = map.getPane('names');
    map.on('movestart zoomstart', function () { if (namesPane) { namesPane.style.transition = 'none'; namesPane.style.opacity = '0'; } });
    map.on('moveend zoomend', function () { if (namesPane) { namesPane.style.transition = 'opacity .18s'; namesPane.style.opacity = '1'; } });
    map.on('zoomend', toggleRegions);
    fetch('regions.json').then(function (r) { return r.ok ? r.json() : null; }).then(function (g) {
      if (g && g.features) g.features = g.features.filter(function (f) { return f.properties.c !== 'I'; }); // Irish counties are not part of the UK map
      if (!g || !Array.isArray(g.features)) return; regions = g;
      regions.features.forEach(function (f) { f._bb = L.geoJSON(f).getBounds(); });
      render(false);
    }).catch(function () {});
    // Labels are redrawn at most once per frame, and only when movement has settled, instead of once per event.
    // Cluster badges are snapped onto a real member pin (see snapClusterBadges) at the same points, and
    // always before labels are placed, since labels read each badge's position to avoid drawing over it.
    var labelFrame = 0;
    function labelsSoon() { if (!labelFrame) labelFrame = requestAnimationFrame(function () { labelFrame = 0; snapClusterBadges(); updateLabels(); }); }
    map.on('moveend zoomend', labelsSoon);
    if (cluster.on) cluster.on('animationend', labelsSoon);
    map.on('layeradd layerremove', function (e) { if (e.layer === cluster) labelsSoon(); });
    // While the map is zooming, marker and path fades are switched off so the frame does not repaint hundreds of nodes.
    map.on('zoomstart', function () { el_bigmap().classList.add('zooming'); });
    map.on('zoomend', function () { el_bigmap().classList.remove('zooming'); });
    function el_bigmap() { return document.getElementById('bigmap'); }
    fetch('places.json').then(function (r) { return r.ok ? r.json() : []; }).then(function (a) { places = a; updateLabels(); }).catch(function () {});
    // Shared by the "UK"/England/Wales jump buttons and the always-visible reset control: clears any
    // search, "near me" origin, or region focus that could otherwise leave the map looking stuck on
    // one small area with no obvious way back out.
    function resetBase() {
      preSelectView = null; map.closePopup();
      // A full reset, not just a fly-out: also drop any remembered "near me" search, so a returning
      // visit shows the whole country again instead of snapping straight back to the last place searched.
      try { localStorage.removeItem(LOC_KEY); } catch (e2) { /* storage unavailable: nothing to clear */ }
      if (originMark) { map.removeLayer(originMark); originMark = null; }
      if (accMark) { map.removeLayer(accMark); accMark = null; }
      origin = null; originLabel = ''; originAcc = null;
      // Also drop any existing region selection: picking a region doesn't just zoom in, it narrows
      // which places are shown at all (searchFocus), so without this a "full" reset would still only
      // ever show that region's places, just at a wider zoom.
      paintFocus([]); searchFocus = null;
      var regionSel = $('regionSel'); if (regionSel) regionSel.value = '';
      // The "Show places within X mi" box only makes sense while a "near me" search is active -
      // left visible after a reset, it reads as if the map is still capped to that radius even
      // though the filter itself has actually been cleared.
      var radRow = $('radrow'); if (radRow) radRow.hidden = true;
      renderAnimals();
    }
    // Full reset to the whole-UK view: whatever is selected, wherever the view is clamped to, this
    // always gets back out. Used by the dedicated reset control so no region/search can leave the
    // map looking stuck, even if someone never notices the "UK" jump button.
    function resetToUK() {
      resetBase();
      country = 'UK'; render(false);
      lockView();
      $('pfmsg').textContent = all.length + ' places shown across the UK.';
    }
    L.Control.Reset = L.Control.extend({
      options: { position: 'topright' },
      onAdd: function () {
        var el = L.DomUtil.create('div', 'leaflet-control-reset leaflet-bar');
        var a = L.DomUtil.create('a', '', el);
        a.href = '#'; a.title = 'Reset to the whole UK view'; a.setAttribute('aria-label', 'Reset to the whole UK view');
        a.innerHTML = '&#8634;';
        L.DomEvent.on(a, 'click', function (e) { L.DomEvent.preventDefault(e); L.DomEvent.stopPropagation(e); resetToUK(); });
        L.DomEvent.disableClickPropagation(el);
        return el;
      }
    });
    new L.Control.Reset().addTo(map);
    $('inview').addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('button[data-id]');
      var s = b && dataOf[b.getAttribute('data-id')];
      if (!s) return;
      rememberViewBeforeSelect();
      map.flyTo([s.lat, s.lon], Math.max(map.getZoom(), 15), { duration: 0.9, easeLinearity: 0.35 });
      L.popup({ offset: [0, -6] }).setLatLng([s.lat, s.lon]).setContent(popup(s)).openOn(map);
    });
    setupFinder();
    setupRadius();
    setupRegionSel();
    setupSuggest();
    var ring = null;
    function unring() { if (ring) { map.removeLayer(ring); ring = null; } }
    $('inview').addEventListener('mouseover', function (e) {
      var b = e.target.closest && e.target.closest('button[data-id]'), s = b && dataOf[b.getAttribute('data-id')];
      unring(); if (s) ring = L.circleMarker([s.lat, s.lon], { radius: 14, color: '#173c29', weight: 2, fillOpacity: 0, interactive: false }).addTo(map);
    });
    $('inview').addEventListener('mouseleave', unring);
    var t;
    $('q').addEventListener('input', function (e) { clearTimeout(t); t = setTimeout(function () { q = e.target.value; render(true); writeHash(); }, 200); });
    // The search box also filters the online butcher and online meat lists, so it works in those views too.
    var onlineCat = 'all';
    function filterOnline() {
      var term = ($('q').value || '').trim().toLowerCase();
      var cat = onlineCat;
      document.querySelectorAll('#butcherPicks .olist > li').forEach(function (r) {
        var miss = !!term && r.textContent.toLowerCase().indexOf(term) < 0;
        var notBulk = cat === 'bulk' && !/bulk/i.test(r.textContent);
        r.hidden = miss || notBulk;
      });
      document.querySelectorAll('#butcherPicks .ogroup').forEach(function (g) {
        var catOk = cat === 'all' || cat === 'bulk' || (g.getAttribute('data-cat') || '').indexOf(cat) >= 0;
        var any = g.querySelectorAll('.olist > li:not([hidden])').length > 0;
        g.hidden = !catOk || (!!term && !any) || (cat === 'bulk' && !any);
      });
      document.querySelectorAll('#butcherPicks .ocats button').forEach(function (b) {
        b.setAttribute('aria-pressed', b.getAttribute('data-cat') === cat ? 'true' : 'false');
      });
    }
    var catBar = document.querySelector('#butcherPicks .ocats');
    if (catBar) catBar.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('button[data-cat]'); if (!b) return;
      onlineCat = b.getAttribute('data-cat'); filterOnline();
    });
    $('q').addEventListener('input', filterOnline);
    // "Cheapest per kg first": re-sorts each group's own list by the per-kg rate already printed in its price text,
    // so the curated groupings and notes stay put — only the order within each one changes.
    function priceToKg(li) {
      // some sellers list several pack sizes in one line; take the cheapest £/kg mentioned, not just the first
      var txt = (li.querySelector('.oprice') || {}).textContent || '';
      var all = txt.match(/£\s*[\d.]+\s*(?:\/|per)\s*kg/gi);
      if (!all) return null;
      var vals = all.map(function (s) { return parseFloat(s.match(/[\d.]+/)[0]); });
      return Math.min.apply(null, vals);
    }
    var sortBox = $('osortcheap');
    function applySort() {
      var on = sortBox && sortBox.checked;
      document.querySelectorAll('#butcherPicks .olist').forEach(function (ul) {
        var items = Array.prototype.slice.call(ul.children);
        if (!on) { items.sort(function (a, b) { return (+a.getAttribute('data-oi') || 0) - (+b.getAttribute('data-oi') || 0); }); items.forEach(function (li) { ul.appendChild(li); }); return; }
        var priced = items.filter(function (li) { return priceToKg(li) !== null; });
        var rest = items.filter(function (li) { return priceToKg(li) === null; });
        priced.sort(function (a, b) { return priceToKg(a) - priceToKg(b); });
        priced.concat(rest).forEach(function (li) { ul.appendChild(li); });
      });
    }
    document.querySelectorAll('#butcherPicks .olist').forEach(function (ul) {
      Array.prototype.slice.call(ul.children).forEach(function (li, i) { li.setAttribute('data-oi', i); });
    });
    if (sortBox) sortBox.addEventListener('change', applySort);
    map.on('moveend', writeHash);
    // Copy link (popups) and Clear all filters (empty list)
    document.addEventListener('click', function (e) {
      var pb = e.target.closest && e.target.closest('[data-pp-back]');
      if (pb) { hideProfilePage(); return; }
      var pp = e.target.closest && e.target.closest('[data-profile]');
      if (pp) {
        var s = dataOf[pp.getAttribute('data-profile')];
        if (s) showProfilePage(s);
        return;
      }
      var sh = e.target.closest && e.target.closest('button[data-share]');
      if (sh) {
        openId = sh.getAttribute('data-share'); writeHash();
        var url = location.href, done2 = function () { sh.textContent = 'Link copied'; };
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done2, function () { window.prompt('Copy this link', url); });
        else window.prompt('Copy this link', url);
        return;
      }
      if (e.target.closest && e.target.closest('button[data-reset]')) {
        animal = ''; extra = ''; q = ''; $('q').value = ''; country = 'UK'; on = {};
        paintFocus([]); searchFocus = null;
        if (originMark) { map.removeLayer(originMark); originMark = null; }
        if (accMark) { map.removeLayer(accMark); accMark = null; }
        origin = null;
        var radRow3 = $('radrow'); if (radRow3) radRow3.hidden = true;
        var regionSel3 = $('regionSel'); if (regionSel3) regionSel3.value = '';
        $('pfmsg').textContent = '';
        renderTypes(); renderAnimals(); render(false); lockView(); writeHash();
      }
    });
    if ($('animals')) $('animals').addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('button[data-an]'); if (!b) return;
      animal = b.getAttribute('data-an'); renderAnimals(); render(false);
    });
    if ($('extras')) $('extras').addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('button[data-ex]'); if (!b) return;
      var v = b.getAttribute('data-ex'); extra = extra === v ? '' : v; renderAnimals(); render(false);
    });
    // Ring the pin whose popup is open, so it stands out among its neighbours.
    map.on('popupopen', function (e) {
      var sb = e.popup.getElement && e.popup.getElement() && e.popup.getElement().querySelector('button[data-share]');
      openId = sb ? sb.getAttribute('data-share') : ''; writeHash();
      if (selRing) map.removeLayer(selRing);
      selRing = L.circleMarker(e.popup.getLatLng(), { radius: 13, color: '#173c29', weight: 2.5, fillOpacity: 0, interactive: false }).addTo(map);
    });
    map.on('popupclose', function () { if (selRing) { map.removeLayer(selRing); selRing = null; } openId = ''; writeHash(); restoreViewAfterSelect(); });
    $('types').addEventListener('change', function (e) { var k = e.target.getAttribute('data-kind'); if (k) { on[k] = e.target.checked; pressPreset(''); render(false); } });
    // Quick choice buttons: show only farm shops, only butchers, only raw milk sources, or everything.
    var PRESET = { farm_shop: { farm_shop: 1 }, butcher: { butcher: 1 }, fish: { fishmonger: 1 }, milk: { raw_milk: 1, milk_vending: 1, stockist: 1, cheese: 1 } };
    function pressPreset(p) { var bs = document.querySelectorAll('.presets button'); for (var i = 0; i < bs.length; i++) bs[i].setAttribute('aria-pressed', bs[i].getAttribute('data-preset') === p ? 'true' : 'false'); }
    var pr = document.querySelector('.presets');
    document.addEventListener('click', function (e) { // nav and footer links that open a filter on the map
      var a = e.target.closest && e.target.closest('a[data-show]'); if (!a) return;
      e.preventDefault();
      var b = document.querySelector('.presets button[data-preset="' + a.getAttribute('data-show') + '"]');
      if (b) { b.click(); var m = document.getElementById('bigmap'); if (m && m.scrollIntoView) m.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    });
    if (pr) pr.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('button[data-preset]'); if (!b) return;
      var p = b.getAttribute('data-preset');
      on = {};
      if (p === 'butcherPicks') { on = {}; Object.keys(KINDS).forEach(function (k) { on[k] = false; }); extra = ''; animal = ''; }
      else if (p === 'eggs' || p === 'beef') { // one product: every listing type, filtered to places that sell it
        Object.keys(KINDS).forEach(function (k) { on[k] = true; }); extra = p; animal = '';
      } else {
        Object.keys(KINDS).forEach(function (k) { on[k] = p === 'all' || !!(PRESET[p] && PRESET[p][k]); }); extra = ''; animal = '';
      }
      pressPreset(p); renderTypes(); renderAnimals(); render(true);
      var bp = document.getElementById('butcherPicks'); if (bp) bp.hidden = p !== 'butcherPicks';
      // Online butchers replaces the map: hide the map, filters and count in that view.
      var inOnline = p === 'butcherPicks';
      ['.filters', '.stage', '#mcount'].forEach(function (sel) { var el = document.querySelector(sel); if (el) el.hidden = inOnline; });
      filterOnline();
    });
    SOURCES.forEach(function (src) {
      fetchSource(src, 0).then(function (d) { add(d, src.country); }).catch(function () { failed.push(src.country); }).then(done);
    });
  }
  init();
})();
