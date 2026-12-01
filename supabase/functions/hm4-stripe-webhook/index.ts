// Hivemind 4 — Stripe webhook: verifies the Stripe signature, then grants/extends/ends Premium.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const PAYMENT_LINK = "plink_1UhgJT56E7E1w4siaAUJTTNQ";
const SECRET = Deno.env.get("HM4_STRIPE_WEBHOOK_SECRET") ?? "";
const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const enc = new TextEncoder();
const DAY = 86400;

async function verify(body: string, header: string | null): Promise<boolean> {
  if (!SECRET || !header) return false;
  const parts = Object.fromEntries(header.split(",").map((kv) => kv.split("=") as [string, string]));
  const t = parts["t"];
  const sigs = header.split(",").filter((kv) => kv.startsWith("v1=")).map((kv) => kv.slice(3));
  if (!t || !sigs.length || Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${body}`)));
  const hex = [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
  return sigs.some((s) => s.length === hex.length && [...s].reduce((d, c, i) => d | (c.charCodeAt(0) ^ hex.charCodeAt(i)), 0) === 0);
}

async function apply(p_event: string, p_user: string | null, p_customer: string | null, p_subscription: string | null, untilSecs: number | null) {
  const r = await fetch(`${SB_URL}/rest/v1/rpc/hm4_stripe_apply`, {
    method: "POST",
    headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ p_event, p_user, p_customer, p_subscription, p_until: untilSecs ? new Date(untilSecs * 1000).toISOString() : null }),
  });
  if (!r.ok) throw new Error(`db ${r.status}: ${await r.text()}`);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("method not allowed", { status: 405 });
  const body = await req.text();
  if (!(await verify(body, req.headers.get("stripe-signature")))) return new Response("bad signature", { status: 400 });
  const ev = JSON.parse(body);
  const o = ev.data?.object ?? {};
  try {
    if (ev.type === "checkout.session.completed" && o.payment_link === PAYMENT_LINK) {
      if (o.client_reference_id && UUID.test(o.client_reference_id)) {
        await apply("activate", o.client_reference_id, o.customer, o.subscription, Math.floor(Date.now() / 1000) + 35 * DAY);
      }
    } else if (ev.type === "invoice.paid") {
      const sub = o.subscription ?? o.parent?.subscription_details?.subscription;
      const end = o.lines?.data?.[0]?.period?.end;
      if (sub && end) await apply("renew", null, null, typeof sub === "string" ? sub : sub.id, end + 3 * DAY);
    } else if (ev.type === "customer.subscription.deleted") {
      await apply("cancel", null, null, o.id, null);
    }
  } catch (e) {
    console.error(e);
    return new Response("error", { status: 500 }); // Stripe retries
  }
  return new Response(JSON.stringify({ received: true }), { headers: { "Content-Type": "application/json" } });
});
