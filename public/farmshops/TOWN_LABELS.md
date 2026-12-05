# Town/city labels on the map — status notes

Kept here per Alfred's request, so there's a record of what's already in and what's
still open, instead of it all living only in chat.

## Included (live)

- **All 76 officially city-status UK places** (gov.uk's Aug 2022 list) are
  guaranteed to show a label whenever they're on screen, at any zoom, regardless
  of population — see the `MUST_SHOW` map in `map.js`. This includes the small
  ones people don't usually think of as "a city": Ely, Wells, Ripon, Lichfield,
  Truro, St Albans, St Asaph, St Davids.
- **All 4,577 towns/villages in `places.json`** are now candidates for a label
  at every zoom level (the population floor that used to hide smaller places
  was removed entirely — see the `min` variable in `map.js`). Whether a given
  one actually renders at a given moment depends only on whether there's screen
  room for it without overlapping another label — the same collision-avoidance
  logic as before, just no longer gated by population first. Zoom out and only
  the biggest nearby names win the available space; zoom in and smaller ones
  fill in automatically. Verified on screen at whole-UK zoom (Kirkwall, Wick,
  Stornoway, Sligo, Galway, Dundalk, Lerwick all appearing) and zoomed into a
  rural area (Devon: Porlock, Minehead, Watchet, Tiverton, Crediton, Honiton,
  Sidmouth all appearing alongside shop names, no overlaps).
- Ambiguous place names (several UK towns share a name — 7 different
  "Newport"s, 3 "Preston"s, 2 "Derry"s) are disambiguated so the *right* one
  gets forced-shown as a city and the others are treated as ordinary towns.

## Included (live) — county/region boundary search

- Typing a current UK county or unitary authority name — e.g. **"Buckinghamshire"**,
  "Kent", "Devon", "Highland", "Powys" — now matches a *real* boundary polygon,
  not just a label point. It's sourced from the ONS's current (May 2023) county/
  unitary-authority boundaries, 218 areas covering the whole of Great Britain and
  Northern Ireland (replacing the old 9 broad English government regions, which
  were too coarse to answer "where does this county end" at all). Searching a
  county flies the map to its real outline and filters the list to shops that are
  actually geometrically inside it — verified against Buckinghamshire (17 places,
  correctly excluding nearby Oxford/Milton Keynes/St Albans which sit just
  outside it), plus spot-checks on Kent, Devon, Surrey, Highland, Powys, Belfast
  and Nottingham (its own unitary authority, distinct from Nottinghamshire).
  Ireland's counties are deliberately out of scope here (unchanged, pre-existing
  behaviour) — Ireland has always been kept to its own separate page/data file,
  not this UK map.
- The old broad regions (South East, North West, etc.) still work exactly as
  before for the "choose a region" dropdown and the shaded density overlay —
  those weren't touched, to avoid breaking what already worked; the new,
  finer county search sits alongside them, reachable by typing a name into the
  search box.

## Not done — needs a decision first

- **Real city/town boundary lines** (as opposed to county/unitary-authority
  lines, done above) are not implemented, and I'd want to check with you
  before taking that on — it's a separate, larger piece of work (~4,000+
  settlement polygons), and a shop search already works by straight-line
  distance from a point (see note below) rather than "is this shop inside
  city X's legal boundary" — distance-based search is arguably the *better*
  fit for a farm/food directory, since most farm shops sit just outside a
  city's formal line, in the surrounding countryside, which is exactly what
  the business is about. A hard boundary cutoff would hide shops that
  distance search correctly includes today.
- What label coordinates mean: every town/city label sits at that place's real
  centre-point coordinate from `places.json` (sourced from population data),
  not at a boundary edge — there's no separate "border" concept behind the dot
  a label is anchored to.

## Related, already fixed this session (for context)

- 52 shops that were rendering a few hundred metres to a few kilometres out
  in the sea (mostly harbour-front fishmongers in Whitby, Fleetwood, Grimsby,
  Portsmouth, Oban, Kilkeel) — root-caused to the simplified coastline
  polygon being too coarse right at the water's edge, fixed by buffering the
  coastline out ~5.5km (verified against major firths/estuaries to confirm
  they still read as distinct inlets, not filled in).
- The Isles of Scilly were missing from the land outline entirely — added.
