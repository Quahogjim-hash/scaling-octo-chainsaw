// Hivemind 4 — PayPal subscriptions: $14.99/month with a 7-day free trial.
// Needs only two secrets: PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET (Live app).
// The product, plan and webhook are created automatically on first use and saved in hm4_settings.
//
//   GET                                    -> { configured, client_id, plan_id, mode }  (public info only)
//   POST {action:"activate", token, subscription_id}   -> verify with PayPal, turn on Premium
//   POST {action:"refresh",  token}                     -> re-check this user's subscription
//   POST (PayPal webhook, signed)                       -> renewals / cancels / failed payments
import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const env = (k: string) => Deno.env.get(k) ?? "";
const SB_URL = env("SUPABASE_URL"), SB_KEY = env("SUPABASE_SERVICE_ROLE_KEY");
const CLIENT_ID = env("PAYPAL_CLIENT_ID"), SECRET = env("PAYPAL_CLIENT_SECRET");
const MODE = env("PAYPAL_MODE") === "sandbox" ? "sandbox" : "live";
const API = MODE === "sandbox" ? "https://api-m.sandbox.paypal.com" : "https://api-m.paypal.com";
const PRICE = "14.99", TRIAL_DAYS = 7;
const SELF_URL = `${SB_URL}/functions/v1/hm4-paypal`;
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

async function rpc(fn: string, args: unknown) {
  const r = await fetch(`${SB_URL}/rest/v1/rpc/${fn}`, { method: "POST", headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json" }, body: JSON.stringify(args) });
  if (!r.ok) throw new Error(`db ${fn} ${r.status}`);
  const t = await r.text(); return t ? JSON.parse(t) : null;
}

let tok: { value: string; exp: number } | null = null;
async function pp(path: string, init: RequestInit = {}) {
  if (!tok || Date.now() > tok.exp) {
    const r = await fetch(`${API}/v1/oauth2/token`, { method: "POST", headers: { Authorization: "Basic " + btoa(`${CLIENT_ID}:${SECRET}`), "Content-Type": "application/x-www-form-urlencoded" }, body: "grant_type=client_credentials" });
    const b = await r.json(); if (!r.ok) throw new Error(`paypal auth ${r.status}: ${b.error_description ?? ""}`);
    tok = { value: b.access_token, exp: Date.now() + (b.expires_in - 60) * 1000 };
  }
  const r = await fetch(`${API}${path}`, { ...init, headers: { Authorization: `Bearer ${tok.value}`, "Content-Type": "application/json", Prefer: "return=representation", ...(init.headers ?? {}) } });
  const t = await r.text(); const b = t ? JSON.parse(t) : {};
  if (!r.ok) throw new Error(`paypal ${path.split("?")[0]} ${r.status}: ${b.message ?? b.name ?? t.slice(0, 150)}`);
  return b;
}

// One-time setup: product -> plan (7-day free trial, then $14.99/mo) -> webhook. Idempotent.
async function ensureSetup() {
  const k = (n: string) => `paypal_${n}_${MODE}`;
  let plan = await rpc("hm4_setting_get", { p_key: k("plan") });
  if (!plan) {
    let product = await rpc("hm4_setting_get", { p_key: k("product") });
    if (!product) {
      product = (await pp("/v1/catalogs/products", { method: "POST", body: JSON.stringify({ name: "Hivemind 4 Premium", description: "Daily Hive Oracle reading, unlimited groups and a Premium badge. Entertainment only.", type: "SERVICE", category: "SOFTWARE" }) })).id;
      await rpc("hm4_setting_set", { p_key: k("product"), p_value: product });
    }
    plan = (await pp("/v1/billing/plans", { method: "POST", body: JSON.stringify({
      product_id: product, name: `Hivemind 4 Premium — $${PRICE}/mo`, status: "ACTIVE",
      description: `${TRIAL_DAYS}-day free trial, then $${PRICE}/month. Cancel anytime.`,
      billing_cycles: [
        { frequency: { interval_unit: "DAY", interval_count: TRIAL_DAYS }, tenure_type: "TRIAL", sequence: 1, total_cycles: 1 },
        { frequency: { interval_unit: "MONTH", interval_count: 1 }, tenure_type: "REGULAR", sequence: 2, total_cycles: 0, pricing_scheme: { fixed_price: { value: PRICE, currency_code: "USD" } } },
      ],
      payment_preferences: { auto_bill_outstanding: true, payment_failure_threshold: 1 },
    }) })).id;
    await rpc("hm4_setting_set", { p_key: k("plan"), p_value: plan });
  }
  let webhook = await rpc("hm4_setting_get", { p_key: k("webhook") });
  if (!webhook) {
    try {
      webhook = (await pp("/v1/notifications/webhooks", { method: "POST", body: JSON.stringify({ url: SELF_URL, event_types: [
        "BILLING.SUBSCRIPTION.ACTIVATED", "BILLING.SUBSCRIPTION.RE-ACTIVATED", "BILLING.SUBSCRIPTION.UPDATED",
        "BILLING.SUBSCRIPTION.CANCELLED", "BILLING.SUBSCRIPTION.SUSPENDED", "BILLING.SUBSCRIPTION.EXPIRED",
        "BILLING.SUBSCRIPTION.PAYMENT.FAILED", "PAYMENT.SALE.COMPLETED"].map((name) => ({ name })) }) })).id;
    } catch (e) {
      // already registered for this URL (e.g. setup re-run): find it
      const list = await pp("/v1/notifications/webhooks");
      webhook = (list.webhooks ?? []).find((w: { url: string }) => w.url === SELF_URL)?.id;
      if (!webhook) throw e;
    }
    await rpc("hm4_setting_set", { p_key: k("webhook"), p_value: webhook });
  }
  return { plan, webhook };
}

// Read the subscription from PayPal and record it. Premium runs to the next bill (+1 day grace).
async function sync(subId: string, userId: string | null) {
  const s = await pp(`/v1/billing/subscriptions/${encodeURIComponent(subId)}`);
  const { plan } = await ensureSetup();
  if (s.plan_id !== plan) throw new Error("subscription is for a different plan");
  if (userId && s.custom_id !== userId) throw new Error("subscription belongs to another account");
  const next = s.billing_info?.next_billing_time ? new Date(new Date(s.billing_info.next_billing_time).getTime() + 86400000).toISOString() : null;
  const live = ["ACTIVE", "APPROVED"].includes(s.status);
  return await rpc("hm4_paypal_apply", { p_user: userId, p_sub: subId, p_status: s.status, p_until: live ? next : null });
}

async function verifyWebhook(req: Request, event: unknown, raw: string) {
  const webhook = await rpc("hm4_setting_get", { p_key: `paypal_webhook_${MODE}` });
  if (!webhook) return false;
  const h = (n: string) => req.headers.get(n) ?? "";
  const r = await pp("/v1/notifications/verify-webhook-signature", { method: "POST", body: JSON.stringify({
    auth_algo: h("paypal-auth-algo"), cert_url: h("paypal-cert-url"), transmission_id: h("paypal-transmission-id"),
    transmission_sig: h("paypal-transmission-sig"), transmission_time: h("paypal-transmission-time"),
    webhook_id: webhook, webhook_event: event }) });
  return r.verification_status === "SUCCESS" && raw.length > 0;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const configured = !!(CLIENT_ID && SECRET);
  try {
    if (req.method === "GET") {
      if (!configured) return json({ configured: false, mode: MODE });
      const { plan } = await ensureSetup();
      return json({ configured: true, mode: MODE, client_id: CLIENT_ID, plan_id: plan, price: PRICE, trial_days: TRIAL_DAYS });
    }
    if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
    if (!configured) return json({ error: "Payments aren't set up yet" }, 503);
    const raw = await req.text(); let body: Record<string, unknown> = {};
    try { body = JSON.parse(raw); } catch { return json({ error: "bad request" }, 400); }

    // PayPal webhook
    if (req.headers.get("paypal-transmission-id")) {
      if (!(await verifyWebhook(req, body, raw))) return json({ error: "bad signature" }, 400);
      const type = String(body.event_type ?? ""), res = (body.resource ?? {}) as Record<string, unknown>;
      const subId = type.startsWith("BILLING.SUBSCRIPTION") ? String(res.id ?? "") : String(res.billing_agreement_id ?? "");
      if (subId) {
        const out = await sync(subId, null);
        if (!out?.ok) console.warn("webhook for unbound subscription", type, subId);   // bound on activate
      }
      return json({ received: true });
    }

    const token = String(body.token ?? "");
    if (!/^[0-9a-f]{64}$/.test(token)) return json({ error: "bad request" }, 400);
    const ctx = await rpc("hm4_paypal_ctx", { p_token: token });

    if (body.action === "activate") {
      const subId = String(body.subscription_id ?? "");
      if (!/^I-[A-Z0-9]{6,30}$/.test(subId)) return json({ error: "bad subscription id" }, 400);
      return json(await sync(subId, ctx.user_id));
    }
    if (body.action === "refresh") {
      if (!ctx.subscription) return json({ ok: true, premium: false, reason: "no subscription" });
      return json(await sync(ctx.subscription, null));
    }
    return json({ error: "unknown action" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: String((e as Error).message ?? e).slice(0, 200) }, 502);
  }
});
