// Hivemind 4 promo team: Grok writes for X, Kimi writes for Discord/Telegram and the daily
// Reddit + TikTok/IG drafts that go privately to the owner. Runs 3x a day (ET), one post per
// platform per run, locked per time slot so it can never double-post or spam.
//   GET  -> which platforms are configured (true/false only; never shows key values)
//   POST {}                -> normal run (posts)
//   POST {"dry_run": true} -> writes everything, posts nothing, returns the text (max once an hour)
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { oauth1Header } from "./oauth1.ts";

const env = (k: string) => Deno.env.get(k) ?? "";
const SB_URL = env("SUPABASE_URL"), SB_KEY = env("SUPABASE_SERVICE_ROLE_KEY");
const APP_URL = "https://quahogjim-hash.github.io/scaling-octo-chainsaw/";

const AI = {
  kimi: { key: env("HM4_KIMI_API_KEY"), url: env("HM4_KIMI_URL") || "https://api.moonshot.ai/v1/chat/completions", model: env("HM4_KIMI_MODEL") || "kimi-k3" },
  grok: { key: env("XAI_API_KEY"), url: "https://api.x.ai/v1/chat/completions", model: env("XAI_MODEL") || "grok-4.7" },
};
const X = { consumerKey: env("X_API_KEY"), consumerSecret: env("X_API_SECRET"), token: env("X_ACCESS_TOKEN"), tokenSecret: env("X_ACCESS_TOKEN_SECRET") };
const TG = { bot: env("TELEGRAM_BOT_TOKEN"), channel: env("TELEGRAM_CHANNEL_ID"), owner: env("TELEGRAM_OWNER_CHAT_ID") };
const DC = { post: env("DISCORD_WEBHOOK_URL"), drafts: env("DISCORD_DRAFTS_WEBHOOK_URL") };

const configured = () => ({
  kimi: !!AI.kimi.key, grok: !!AI.grok.key,
  x: !!(X.consumerKey && X.consumerSecret && X.token && X.tokenSecret),
  telegram: !!(TG.bot && TG.channel), discord: !!DC.post,
  drafts_to: TG.bot && TG.owner ? "telegram" : DC.drafts ? "discord" : null,
});

const json = (b: unknown, s = 200) => new Response(JSON.stringify(b, null, 2), { status: s, headers: { "Content-Type": "application/json" } });

async function rpc(fn: string, args: unknown) {
  const r = await fetch(`${SB_URL}/rest/v1/rpc/${fn}`, {
    method: "POST", headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json" }, body: JSON.stringify(args),
  });
  if (!r.ok) throw new Error(`db ${fn} ${r.status}`);
  const t = await r.text(); return t ? JSON.parse(t) : null;
}

// ---------- Guardrails ----------
const BANNED = /(guarantee|sure[- ]?(win|thing)|can'?t lose|win big|beat the odds|(increase|boost|improve|raise)s? (your )?(odds|chances)|lucky numbers that (hit|win)|get rich|will hit|hits tonight|financial advice)/i;
const BRIEF = `PRODUCT: Hivemind 4 (${APP_URL}). A free web app: every day a group picks a time, everyone holds a glowing orb together for 60 seconds, and the group's combined "pulse" becomes one shared 4-digit number for Pick 4-style daily numbers games (FL, TX, NY, PA, IL, OH, GA, NC, MI, NJ, VA, IN, MD). It tracks straight and box hits honestly. Inspired by the Global Consciousness Project idea. Premium ($2.99/mo) adds a daily "Hive Oracle" mystical reading and unlimited groups.
HARD RULES: It's entertainment. Never claim or hint that it predicts, improves odds, or helps anyone win. Never invent users, wins, reviews or stats. Never pressure anyone to buy tickets or spend. Mention it's just for fun / 18+ when natural. No more than 2 hashtags. Fun, curious, community vibe.`;

async function ask(who: "kimi" | "grok", system: string, user: string, maxTokens = 900): Promise<string> {
  const a = AI[who];
  const r = await fetch(a.url, {
    method: "POST", headers: { Authorization: `Bearer ${a.key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: a.model, max_tokens: maxTokens, messages: [{ role: "system", content: system }, { role: "user", content: user }] }),
  });
  if (!r.ok) throw new Error(`${who} ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const out = await r.json();
  return String(out.choices?.[0]?.message?.content ?? "").trim().replace(/^["']|["']$/g, "");
}

async function write(who: "kimi" | "grok", system: string, user: string, maxTokens?: number) {
  let text = await ask(who, system, user, maxTokens);
  if (BANNED.test(text)) text = await ask(who, system, user + "\n\nYour last draft broke the HARD RULES (it implied winning or better odds). Rewrite with zero claims about winning.", maxTokens);
  if (BANNED.test(text) || !text) throw new Error("draft failed guardrails");
  return text;
}

// X charges far more for posts that contain a link, so by default X posts carry no URL
// ("link in bio"). Set X_INCLUDE_LINK=true to include it.
const X_LINK = env("X_INCLUDE_LINK") === "true";
function fitX(text: string) {
  let t = text.replace(/https?:\/\/\S+/g, "").replace(/[ \t]+\n/g, "\n").trim();
  if (X_LINK) t = `${t}\n${APP_URL}`;
  else if (!/link in bio/i.test(t)) t = `${t}\nLink in bio 🔮`;
  const len = (s: string) => s.replace(/https?:\/\/\S+/g, "x".repeat(23)).length;
  while (len(t) > 280) {
    const tail = X_LINK ? `\n${APP_URL}` : "\nLink in bio 🔮";
    const body = t.slice(0, t.length - tail.length);
    t = body.slice(0, body.length - (len(t) - 280) - 2).trimEnd() + "…" + tail;
  }
  return t;
}

// ---------- Platforms ----------
async function postX(text: string) {
  const url = "https://api.x.com/2/tweets";
  const r = await fetch(url, { method: "POST", headers: { Authorization: await oauth1Header("POST", url, X), "Content-Type": "application/json" }, body: JSON.stringify({ text }) });
  const b = await r.text(); if (!r.ok) throw new Error(`x ${r.status}: ${b.slice(0, 200)}`);
  return `id ${JSON.parse(b).data?.id ?? "?"}`;
}
async function postTelegram(chat: string, text: string) {
  const r = await fetch(`https://api.telegram.org/bot${TG.bot}/sendMessage`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chat, text: text.slice(0, 4000), disable_web_page_preview: false }),
  });
  const b = await r.json(); if (!b.ok) throw new Error(`telegram: ${b.description ?? r.status}`);
  return `msg ${b.result?.message_id}`;
}
async function postDiscord(hook: string, text: string, username: string) {
  const r = await fetch(hook + (hook.includes("?") ? "&" : "?") + "wait=true", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content: text.slice(0, 1990), username, allowed_mentions: { parse: [] } }),
  });
  if (!r.ok) throw new Error(`discord ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return "sent";
}

// ---------- Run ----------
function slotNow() {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date()).map((x) => [x.type, x.value]));
  const h = +p.hour, date = `${p.year}-${p.month}-${p.day}`;
  const n = h >= 8 && h < 13 ? 1 : h >= 13 && h < 18 ? 2 : h >= 18 && h <= 23 ? 3 : 0;
  return { date, hour: h, n, id: `${date}#${n}`, dryId: `dry:${date}T${String(h).padStart(2, "0")}` };
}

Deno.serve(async (req) => {
  if (req.method === "GET") return json({ configured: configured(), slot: slotNow() });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  let body: { dry_run?: boolean } = {};
  try { body = await req.json(); } catch { /* empty body ok */ }
  const dry = !!body.dry_run, cfg = configured(), slot = slotNow();

  if (!cfg.kimi && !cfg.grok) return json({ skipped: "no AI keys set yet (HM4_KIMI_API_KEY / XAI_API_KEY)", configured: cfg });
  if (!dry && slot.n === 0) return json({ skipped: "quiet hours (midnight–8am ET)", slot });
  if (!(await rpc("hm4_promo_claim", { p_slot: dry ? slot.dryId : slot.id }))) return json({ skipped: "this time slot already ran", slot });

  const xWriter = cfg.grok ? "grok" : "kimi", chatWriter = cfg.kimi ? "kimi" : "grok";
  const recent: string[] = await rpc("hm4_promo_recent", { p_limit: 12 }).catch(() => []);
  const avoid = recent.length ? `\nRecent posts (do NOT repeat their angle or wording):\n- ${recent.join("\n- ")}` : "";
  const angles = ["the 60-second group ritual", "tonight's focus countdown", "the Global Consciousness Project inspiration", "inviting your crew with a code", "the honest hit tracker", "the Hive Oracle reading", "which state games it works with", "why group play is more fun", "a playful 'what's your hive called?' question"];
  const angle = angles[Math.floor(Math.random() * angles.length)];
  const results: Record<string, unknown> = { slot: slot.id, dry_run: dry, angle };

  const job = async (platform: string, author: "kimi" | "grok", make: () => Promise<string>, send: (t: string) => Promise<string>) => {
    let text = "";
    try {
      text = await make();
      const detail = dry ? "dry run" : await send(text);
      results[platform] = { author, ok: true, detail, text };
      if (!dry) await rpc("hm4_promo_log", { p_slot: slot.id, p_platform: platform, p_author: author, p_body: text, p_ok: true, p_detail: detail });
    } catch (e) {
      results[platform] = { author, ok: false, error: String((e as Error).message ?? e), text };
      if (!dry) await rpc("hm4_promo_log", { p_slot: slot.id, p_platform: platform, p_author: author, p_body: text || "(none)", p_ok: false, p_detail: String((e as Error).message ?? e) }).catch(() => {});
    }
  };

  const tasks: Promise<void>[] = [];
  if (cfg.x || dry) tasks.push(job("x", xWriter,
    async () => fitX(await write(xWriter, `You are ${xWriter === "grok" ? "Grok" : "Kimi"}, writing ONE post for X (Twitter) for this product.\n${BRIEF}\nFormat: plain text, under 240 characters, punchy. ${X_LINK ? `Include ${APP_URL}.` : 'Do NOT include any URL; end with "Link in bio 🔮".'} No quotes around it.`,
      `Angle for this post: ${angle}.${avoid}`, 400)),
    (t) => postX(t)));
  if (cfg.telegram || cfg.discord || dry) tasks.push(job("community", chatWriter,
    () => write(chatWriter, `You are ${chatWriter === "kimi" ? "Kimi" : "Grok"}, the friendly host of the Hivemind 4 community channel.\n${BRIEF}\nFormat: plain text, 250-450 characters, warm and conversational, end with the link ${APP_URL}. Can use 1-2 emoji.`,
      `Angle: ${angle}.${avoid}`),
    async (t) => {
      const out: string[] = [];
      if (cfg.telegram) out.push(await postTelegram(TG.channel, t));
      if (cfg.discord) out.push(await postDiscord(DC.post, t, `${chatWriter === "kimi" ? "Kimi" : "Grok"} · Hivemind 4`));
      return out.join(", ");
    }));
  if (slot.n === 1 && (cfg.drafts_to || dry)) tasks.push(job("drafts", chatWriter,
    async () => "📝 Today's drafts for YOU to post (by hand):\n\n" + await write(chatWriter,
      `You write ready-to-post drafts for the owner of Hivemind 4 to post manually.\n${BRIEF}\nReturn exactly two sections:\nREDDIT POST — a title line and a 80-150 word honest body for a side-project / lottery-hobby subreddit (say it's the maker sharing it, invite feedback, no hype).\nTIKTOK/REELS SCRIPT — a 15-20 second shot-by-shot script with on-screen text and a caption.`,
      `Theme: ${angle}.${avoid}`, 1500) + "\n\n⚠️ Check each subreddit's self-promo rules first.",
    (t) => cfg.drafts_to === "telegram" ? postTelegram(TG.owner, t) : postDiscord(DC.drafts, t, "Hivemind 4 drafts")));

  await Promise.all(tasks);
  return json(results);
});
