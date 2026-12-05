/**
 * Find Farms Near You: UK — optional-support payment endpoint.
 *
 * What this does:
 *   The visitor types any amount + picks Monthly, Yearly or One-time on the
 *   site. The site POSTs that to this worker. This worker creates a
 *   brand-new Stripe Price for that exact amount, creates a Checkout
 *   Session using it — subscription mode for Monthly/Yearly, one-off
 *   payment mode for One-time — and returns the Stripe-hosted payment
 *   page URL. The site then redirects the browser there. Stripe handles
 *   the actual card/bank charge (and the recurring billing, for the
 *   subscription case) from then on — this worker never touches card
 *   details itself.
 *
 * Deploy target: Cloudflare Workers (free tier is enough for this).
 *
 * --- The 3 things ONLY Alfred can do (nothing here works without these) ---
 *   1. Create a Stripe account at https://dashboard.stripe.com/register
 *   2. Get the SECRET key (Developers -> API keys -> "Secret key", starts
 *      with sk_test_... while testing, sk_live_... when ready for real money)
 *   3. Deploy this file to Cloudflare Workers and set that key as a secret
 *      environment variable called STRIPE_SECRET_KEY (never paste it
 *      directly into this file). Full steps in payments-worker/README.md.
 *
 * Until those 3 things happen, this file does nothing by itself — it is
 * not deployed anywhere yet.
 */

const ALLOWED_ORIGIN = "*"; // tighten to your real domain once you have one, e.g. "https://findfarms.co.uk"
const CURRENCY = "gbp";
const MIN_AMOUNT = 1;     // £1 minimum (Stripe's own floor for GBP is about £0.30)
const MAX_AMOUNT = 2000;  // £2000 ceiling, just a sanity cap against typos

function cors(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    },
  });
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return cors({});
    if (request.method !== "POST") return cors({ error: "POST only" }, 405);

    if (!env.STRIPE_SECRET_KEY) {
      return cors({ error: "Server isn't configured with a Stripe key yet." }, 500);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return cors({ error: "Bad request body." }, 400);
    }

    const amount = Number(body.amount);
    const interval = body.interval === "year" ? "year" : body.interval === "month" ? "month" : body.interval === "once" ? "once" : null;

    if (!interval) return cors({ error: "interval must be 'month', 'year' or 'once'." }, 400);
    if (!Number.isFinite(amount) || amount < MIN_AMOUNT || amount > MAX_AMOUNT) {
      return cors({ error: `amount must be between £${MIN_AMOUNT} and £${MAX_AMOUNT}.` }, 400);
    }

    const unitAmount = Math.round(amount * 100); // pence
    const origin = request.headers.get("Origin") || "https://claude.ai";

    const stripe = async (path, params) => {
      const res = await fetch(`https://api.stripe.com/v1/${path}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams(params),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error?.message || "Stripe request failed");
      return json;
    };

    const isOneTime = interval === "once";

    try {
      // 1. Create a one-off Price object for this exact amount (+ billing interval, unless one-time).
      const priceParams = {
        currency: CURRENCY,
        unit_amount: String(unitAmount),
        "product_data[name]": "Find Farms Near You: UK — optional support",
      };
      if (!isOneTime) priceParams["recurring[interval]"] = interval;
      const price = await stripe("prices", priceParams);

      // 2. Create a Checkout Session (Stripe's hosted payment page) using it. A one-time amount is
      //    a single "payment" mode charge with nothing to cancel afterwards; Monthly/Yearly are a
      //    "subscription" that bills again each period until the supporter cancels it themselves.
      const sessionParams = {
        mode: isOneTime ? "payment" : "subscription",
        "line_items[0][price]": price.id,
        "line_items[0][quantity]": "1",
        success_url: `${origin}/optional-payment.html?thanks=1`,
        cancel_url: `${origin}/optional-payment.html?cancelled=1`,
      };
      if (isOneTime) sessionParams["payment_intent_data[description]"] = "Optional support (one-time) — Find Farms Near You: UK";
      else sessionParams["subscription_data[description]"] = "Optional support — Find Farms Near You: UK";
      const session = await stripe("checkout/sessions", sessionParams);

      return cors({ url: session.url });
    } catch (err) {
      return cors({ error: String(err.message || err) }, 500);
    }
  },
};
