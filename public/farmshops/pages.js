/* Map for the server-rendered directory pages. The points are in <script id="pts">: [lat, lon, name, url, kind, approx]. */
(function () {
  'use strict';
  var el = document.getElementById('pmap'), data = document.getElementById('pts');
  if (!el || !data || !window.L) return;
  var cfg = JSON.parse(data.textContent), pts = cfg.pts || [];
  if (!pts.length) { el.hidden = true; return; }
  var COLORS = { farm_shop: '#3f7a52', butcher: '#8b2e2e', fishmonger: '#2f6f8f', farm: '#8a8f3a', raw_milk: '#b5651d', milk_vending: '#3d5a80', stockist: '#7a6a3a', cheese: '#8a6d9b' };
  var esc = function (s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var map = L.map(el, { scrollWheelZoom: false, preferCanvas: pts.length > 400 });
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, subdomains: 'abc',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
  }).addTo(map);
  var focus = cfg.focus != null ? pts[cfg.focus] : null, bounds = [];
  pts.forEach(function (p, i) {
    var main = focus && i === cfg.focus;
    var m = L.circleMarker([p[0], p[1]], {
      radius: main ? 10 : 6, color: main ? '#173c29' : '#fff', weight: main ? 3 : 1.5,
      fillColor: COLORS[p[4]] || '#173c29', fillOpacity: p[5] ? 0.5 : 0.95, dashArray: p[5] ? '3 3' : null
    }).addTo(map);
    m.bindPopup('<b>' + esc(p[2]) + '</b>' + (p[3] && !main ? '<br><a href="' + esc(p[3]) + '">View listing →</a>' : ''));
    bounds.push([p[0], p[1]]);
  });
  if (focus) map.setView([focus[0], focus[1]], 13);
  else if (bounds.length === 1) map.setView(bounds[0], 12);
  else map.fitBounds(bounds, { padding: [24, 24], maxZoom: 13 });
  // Wheel zoom only after the map has been clicked, so the page still scrolls past it.
  map.once('focus click', function () { map.scrollWheelZoom.enable(); });
})();
