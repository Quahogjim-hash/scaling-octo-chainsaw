// Hivemind 4 — Hive Oracle: Premium-only AI reading of the group's daily number, via Kimi (Moonshot).
// One reading per group per day, cached in hm4_oracles. The Kimi key never leaves the server.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const KIMI_KEY = Deno.env.get("HM4_KIMI_API_KEY") ?? "";
const KIMI_MODEL = Deno.env.get("HM4_KIMI_MODEL") ?? "kimi-k3";
const KIMI_URL = Deno.env.get("HM4_KIMI_URL") ?? "https://api.moonshot.ai/v1/chat/completions";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });

async function rpc(fn: string, args: unknown) {
  const r = await fetch(`${SB_URL}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  if (!r.ok) throw new Error(`db ${r.status}`);
  return r.json();
}

const SYSTEM = `You are the Hive Oracle inside Hivemind 4, an entertainment app where a group "focuses" together each day and their combined pulse produces a shared 4-digit number.
Write a playful, mystical reading of today's number for the group: the vibe of each digit, a dash of numerology, and end with a one-line "hive message" for the crew.
Rules: 60-90 words. Plain text, no markdown headings. Never claim or imply the number is more likely to win, never give betting advice or suggest spending more money, and never mention odds of winning. It's for fun.`;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  let body: { token?: string; gid?: string };
  try { body = await req.json(); } catch { return json({ error: "bad request" }, 400); }
  if (!body.token || !/^[0-9a-f]{64}$/.test(body.token) || !body.gid) return json({ error: "bad request" }, 400);

  try {
    const ctx = await rpc("hm4_oracle_ctx", { p_token: body.token, gid: body.gid });
    if (ctx.error) return json({ error: ctx.error }, 400);
    if (!ctx.premium) return json({ error: "PREMIUM_REQUIRED" }, 402);
    if (ctx.reading) return json({ reading: ctx.reading, numbers: ctx.numbers });
    if (!KIMI_KEY) return json({ error: "Oracle is warming up — try again soon." }, 503);

    const r = await fetch(KIMI_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${KIMI_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: KIMI_MODEL,
        max_tokens: 1500,
        messages: [
          { role: "system", content: SYSTEM },
          { role: "user", content: `Group: "${String(ctx.group_name).slice(0, 40)}" (${ctx.state}). Today's number: ${ctx.numbers}. ${ctx.focuser_count} people focused, ${ctx.pulse_count} pulses.` },
        ],
      }),
    });
    if (!r.ok) { console.error("kimi", r.status, (await r.text()).slice(0, 300)); return json({ error: "The Oracle is quiet right now — try again in a minute." }, 502); }
    const out = await r.json();
    const text = String(out.choices?.[0]?.message?.content ?? "").trim();
    if (!text) return json({ error: "The Oracle is quiet right now — try again in a minute." }, 502);
    const saved = await rpc("hm4_oracle_save", { gid: body.gid, p_date: ctx.session_date, p_reading: text });
    return json({ reading: saved, numbers: ctx.numbers });
  } catch (e) {
    console.error(e);
    return json({ error: "Something went wrong" }, 500);
  }
});
