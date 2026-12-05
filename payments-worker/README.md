# Optional-support payments — deploy steps

The code is done. These are the only steps left, and only you can do them
(they need your own identity, bank details, and accounts).

## 1. Create a Stripe account
https://dashboard.stripe.com/register — free, takes a few minutes.
You'll eventually need to verify your identity and add a bank account
before Stripe will pay real money out to you, but you can get the API
keys and test everything before that's done.

## 2. Get your secret key
Stripe Dashboard → Developers → API keys → "Secret key".
- Starts with `sk_test_...` while you're testing (no real money moves).
- Starts with `sk_live_...` once you flip to live mode (real money moves).
Never share this key or paste it into the site's HTML — it must only
live in the Worker's environment variable (step 4).

## 3. Install the Cloudflare Workers CLI (one-time)
```
npm install -g wrangler
wrangler login
```
This opens a browser window to log into (or create) a free Cloudflare
account.

## 4. Deploy the worker
From the `payments-worker/` folder:
```
wrangler deploy
wrangler secret put STRIPE_SECRET_KEY
```
The second command prompts you to paste the secret key from step 2 —
it's stored encrypted on Cloudflare's side, never written to a file.

`wrangler deploy` prints a URL like:
```
https://find-farms-payments.YOUR-SUBDOMAIN.workers.dev
```
That's the address the website needs to call.

## 5. Point the website at it
In `public/farmshops/optional-payment.html`, find this line near the top
of the `<script>` block:
```js
const WORKER_URL = "REPLACE_WITH_YOUR_WORKER_URL";
```
Replace it with the URL from step 4, then send me the file (or tell me
the URL) and I'll rebuild and republish the site.

## Testing before going live
While your Stripe key is a `sk_test_...` key, use Stripe's test card
`4242 4242 4242 4242`, any future expiry date, any 3-digit CVC. No real
money moves. Switch to your `sk_live_...` key only once you've checked
a test payment goes through correctly.

## What this does NOT do yet
- Does not email you when someone pays (set up Stripe email
  notifications in the Dashboard, or ask me to add a webhook later).
- Does not show a "you're a supporter" badge anywhere — there's no login
  system on this site, so there's nothing to unlock. This is pure
  "say thanks with money," same as before.
