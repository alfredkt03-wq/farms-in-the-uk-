# Store listing copy — Find Farms Near You: UK

Paste these straight into App Store Connect / Google Play Console. Character counts noted where the stores enforce a limit.

---

## App name
**Find Farms Near You: UK**
(23 chars — well under Apple's 30 and Google's 30)

## Subtitle (Apple only, 30 chars max)
**Farm shops, butchers & milk**
(29 chars)

## Short description (Google Play, 80 chars max)
**Find farm shops, butchers, fishmongers & raw milk sellers near you in the UK.**
(79 chars)

## Full description (both stores)

Find Farms Near You: UK is a free map of farm shops, butchers, fishmongers, egg sellers and raw milk producers across England, Wales, Scotland and Northern Ireland.

No more guessing where to buy direct from the people who actually raise, grow or catch it. Search by what you're looking for, filter by type, and see everything within walking or driving distance on one map.

WHAT'S ON THE MAP
• Farm shops — fresh produce, meat and dairy sold where it's made
• Butchers — independent and farm-direct, including online delivery options
• Fishmongers — fresh catch sellers across the UK coast
• Raw milk sellers — vending machines and farm-gate sales
• Egg sellers and other farm-gate produce

WHY BUY DIRECT
Buying from a farm shop, butcher or raw milk seller puts more of your money in the hands of the people who actually produced it, usually means fresher food with a shorter trip from field to table, and lets you ask the seller directly how something was raised or grown.

FEATURES
• One map covering the whole UK, searchable by location or place name
• Filter by type — farm shop, butcher, fishmonger, raw milk, eggs
• "Near me" search using your location
• Know a place we're missing? Suggest it in one tap

This is an independent, volunteer-curated directory — not affiliated with any single farm, shop or supermarket.

## Keywords (Apple, 100 chars max, comma-separated, no spaces needed after commas)
farm shop,raw milk,butcher,fishmonger,local food,farm to table,UK farms,eggs,dairy,farmers market

## Google Play category
Food & Drink

## Apple category
Primary: Food & Drink
Secondary: Travel (optional — covers the "near me" / map-browsing use case)

## Content rating
No objectionable content. UK raw milk sales are legal for farm-gate/vending-machine purchase in England and Wales (banned in Scotland) — the app is a directory, not a seller, so this is informational only, not an age-gated purchase.

## Privacy policy URL
(once deployed) https://<your-domain>/farmshops/terms.html

## Support URL
(once deployed) https://<your-domain>/farmshops/support.html

## Promotional text (Apple only, 170 chars, can be updated without a new build)
Just added: dozens of new farm shops and raw milk sellers across Scotland, Wales and Cornwall, plus a one-tap way to suggest a place we're missing.

---

## Screenshots needed (both stores require actual device screenshots, not mockups)
1. Map view zoomed to a UK region with pins visible
2. A place detail popup open (name, type, address)
3. The filter/search panel
4. "Near me" results list
5. The "Why buy from the farm" section

These have to be taken from a real build (the Android TWA or a browser at the right viewport size) — I can't generate authentic device screenshots without that build existing. Once there's a working app shell (Render deployment + wrapper), I can help capture these via the browser tools.

---

## Full requirements checklist (verified against current Apple/Google docs, Dec 2026)

### Google Play Console

| Requirement | Status |
|---|---|
| Developer account ($25 one-time) | You started this — pick up where you left off |
| App icon, 512×512, 32-bit PNG with alpha | **Done** — `store-assets/playstore-icon-512.png` |
| Feature graphic, 1024×500 | **Done** — `store-assets/play-feature-graphic-1024x500.png` |
| Phone screenshots (min 2, 1080×1920 recommended) | **Blocked** — needs a real running build |
| Short description (80 char max) | **Done** — in the copy doc |
| Full description | **Done** — in the copy doc |
| Privacy policy URL | **Blocked** — needs the domain (Render) |
| Data Safety section (what data you collect, share, how it's secured) | **Not started** — see note below, this one's quick once you're in Play Console |
| Content rating questionnaire | **Not started** — done inside Play Console directly, 5 minutes, can't be pre-filled outside it |
| Account-deletion URL | **Not applicable** — the app has no accounts/logins |
| App package registered + signed .aab upload | **Blocked** — needs the Bubblewrap/TWA build, which itself needs the domain for `assetlinks.json` |

**Data Safety, answered honestly for this app:** no personal data is collected or sold. Location is used only on-device for "near me" (never transmitted anywhere). The one place real data could move is the optional email field in the suggestion form — and that's sent via the visitor's own email app (mailto:), not through your server, so there's nothing to declare as "collected by the app" there either. This should be close to the simplest possible Data Safety form.

### Apple App Store Connect

| Requirement | Status |
|---|---|
| Developer account ($99/year) | You started this — pick up where you left off |
| App icon, 1024×1024, opaque, no alpha | **Done** — `store-assets/appstore-icon-1024.png` |
| Screenshots: iPhone 6.9" (1320×2868) and 6.7" (1290×2796) | **Blocked** — needs a real running build |
| App name / subtitle / keywords / description | **Done** — in the copy doc |
| Privacy policy URL | **Blocked** — needs the domain (Render) |
| Support URL | **Blocked** — needs the domain (Render) |
| App Privacy "nutrition label" (data types collected) | **Not started** — done inside App Store Connect directly; answer is "no data collected" per the Data Safety note above |
| Age rating questionnaire | **Not started** — quick, done in-console; nothing in this app should trigger a restriction |
| Native app binary built with Xcode on a Mac | **Hard blocker** — no Mac in this environment, can't be worked around |

### Bottom line
Everything that's just writing, wording or image assets is done. What's left splits into three buckets:
1. **Five-minute in-console forms** (Data Safety, content/age rating) — these live inside each console and can't be filled out ahead of time from here.
2. **Needs the domain** (privacy/support/policy URLs, Google's `assetlinks.json` verification) — unblocked the moment Render goes live.
3. **Needs a Mac** (the actual iOS binary) — no way around this one regardless of what else happens.
