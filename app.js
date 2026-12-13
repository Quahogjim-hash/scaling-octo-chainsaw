// Hivemind 4 — front end (vanilla JS, no build step)
const CFG = window.HIVEMIND_CONFIG || {};
const DEMO = !CFG.SUPABASE_URL || !CFG.SUPABASE_ANON_KEY;

// Launch states — each runs a daily 4-digit numbers game.
export const STATES = {
  FL: { name: "Florida",        game: "Pick 4",   tz: "America/New_York" },
  TX: { name: "Texas",          game: "Daily 4",  tz: "America/Chicago" },
  NY: { name: "New York",       game: "Win 4",    tz: "America/New_York" },
  PA: { name: "Pennsylvania",   game: "Pick 4",   tz: "America/New_York" },
  IL: { name: "Illinois",       game: "Pick 4",   tz: "America/Chicago" },
  OH: { name: "Ohio",           game: "Pick 4",   tz: "America/New_York" },
  GA: { name: "Georgia",        game: "Cash 4",   tz: "America/New_York" },
  NC: { name: "North Carolina", game: "Pick 4",   tz: "America/New_York" },
  MI: { name: "Michigan",       game: "Daily 4",  tz: "America/Detroit" },
  NJ: { name: "New Jersey",     game: "Pick-4",   tz: "America/New_York" },
  VA: { name: "Virginia",       game: "Pick 4",   tz: "America/New_York" },
  IN: { name: "Indiana",        game: "Daily 4",  tz: "America/Indiana/Indianapolis" },
  MD: { name: "Maryland",       game: "Pick 4",   tz: "America/New_York" },
};

const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const app = $("#app");
function toast(msg) { const t = $("#toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove("show"), 2800); }
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

// ---------- Time helpers (group's own timezone) ----------
function partsInTz(tz, date = new Date()) {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, secs: +p.hour * 3600 + +p.minute * 60 + +p.second };
}
const toSecs = (hhmm) => { const [h, m, s] = String(hhmm).split(":").map(Number); return h * 3600 + m * 60 + (s || 0); };
export function sessionInfo(group, now = new Date()) {
  const { date, secs } = partsInTz(group.tz, now);
  const start = toSecs(group.focus_time), end = start + (group.window_secs || 60);
  const open = secs >= start && secs < end;
  const closed = secs >= end;
  const untilOpen = open ? 0 : (start - secs + 86400) % 86400;
  return { date, open, closed, untilOpen, remaining: open ? end - secs : 0 };
}
const fmtCountdown = (s) => [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((n) => String(n).padStart(2, "0")).join(":");
const fmtTime = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
export function matchType(mine, official) {
  if (!official) return null;
  if (mine === official) return "straight";
  return [...mine].sort().join("") === [...official].sort().join("") ? "box" : "miss";
}

// ---------- Backend: Supabase (device-token identity, all calls via RPC) ----------
function deviceToken() {
  let t = store.get("hm4_token", null);
  if (!t || !/^[0-9a-f]{64}$/.test(t)) {
    t = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
    store.set("hm4_token", t);
  }
  return t;
}
async function supabaseApi() {
  const { createClient } = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.49.4/+esm");
  const sb = createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY, { auth: { persistSession: false } });
  const token = deviceToken();
  const rpc = async (fn, args = {}) => {
    const { data, error } = await sb.rpc(fn, { p_token: token, ...args });
    if (error) throw new Error(error.message.replace(/^PREMIUM_REQUIRED: /, ""));
    return data;
  };
  const me = await rpc("hm4_me");
  let channel = null, poll = null;
  return {
    get uid() { return me.id; }, me,
    async refreshMe() { Object.assign(me, await rpc("hm4_me")); return me; },
    account: () => rpc("hm4_account"),
    createKey: () => rpc("hm4_create_key"),
    async linkDevice(key) {
      const r = await rpc("hm4_link_device", { p_key: key });
      if (r?.error) throw new Error(r.error);
      await this.refreshMe();
      return r;
    },
    myGroups: () => rpc("hm4_my_groups"),
    createGroup: (name, display, state, focus_time, tz) => rpc("hm4_create_group", { p_name: name, p_display_name: display, p_state: state, p_focus_time: focus_time, p_tz: tz }),
    joinGroup: (code, display) => rpc("hm4_join_group", { p_code: code, p_display_name: display }),
    submitPulse: (gid, ms) => rpc("hm4_submit_pulse", { gid, p_held_ms: ms }),
    revealDraw: (gid) => rpc("hm4_reveal", { gid }),
    setOfficial: (gid, date, result) => rpc("hm4_set_official", { gid, p_date: date, p_result: result }),
    updateSchedule: (gid, t, tz) => rpc("hm4_update_schedule", { gid, p_focus_time: t, p_tz: tz }),
    draws: (gid) => rpc("hm4_draws_for", { gid }),
    memberCount: (gid) => rpc("hm4_member_count", { gid }),
    async oracle(gid) {
      const r = await fetch(`${CFG.SUPABASE_URL}/functions/v1/hm4-oracle`, {
        method: "POST", headers: { "Content-Type": "application/json", apikey: CFG.SUPABASE_ANON_KEY },
        body: JSON.stringify({ token, gid }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || "Oracle unavailable");
      return j.reading;
    },
    subscribe(gid, display, { onDraw, onPresence }) {
      this.unsubscribe();
      channel = sb.channel(`hm4:${gid}`, { config: { presence: { key: me.id } } });
      channel.on("presence", { event: "sync" }, () => {
        const all = Object.values(channel.presenceState()).map((v) => v[0]);
        onPresence({ online: all.length, focusing: all.filter((p) => p.focusing).length });
      }).subscribe((s) => { if (s === "SUBSCRIBED") channel.track({ name: display, focusing: false, premium: !!me.premium }); });
      // New draws: light polling (reveal is idempotent, everyone converges on the same row)
      let last = "";
      poll = setInterval(async () => {
        try { const d = await rpc("hm4_draws_for", { gid }); const sig = JSON.stringify(d.slice(0, 2)); if (last && sig !== last) onDraw(); last = sig; } catch {}
      }, 8000);
    },
    setFocusing(display, focusing) { channel?.track({ name: display, focusing, premium: !!me.premium }); },
    unsubscribe() { if (channel) sb.removeChannel(channel); channel = null; clearInterval(poll); },
  };
}

// ---------- Backend: Demo (this device only) ----------
function demoApi() {
  const db = () => store.get("hm4_demo", { groups: [], pulses: [], draws: [] });
  const save = (d) => store.set("hm4_demo", d);
  const uid = store.get("hm4_uid", null) || (store.set("hm4_uid", crypto.randomUUID()), store.get("hm4_uid"));
  let timer = null;
  const sha256 = async (s) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const me = { id: uid, premium: false };
  return {
    uid, me,
    async refreshMe() { return me; },
    async myGroups() { return db().groups; },
    async createGroup(name, me, state, focus_time, tz) {
      const d = db();
      const g = { id: crypto.randomUUID(), name, me, state, focus_time, tz, window_secs: 60, owner: uid, code: Math.random().toString(36).slice(2, 8).toUpperCase() };
      d.groups.push(g); save(d); return g;
    },
    async joinGroup() { throw new Error("Joining other phones needs the live backend (Supabase). Demo mode is single-device."); },
    async submitPulse(gid, ms) {
      const g = db().groups.find((x) => x.id === gid); const s = sessionInfo(g);
      if (!s.open) throw new Error("Focus window is not open");
      const d = db(); d.pulses.push({ gid, date: s.date, uid, ms, t: performance.now() + Date.now() }); save(d);
    },
    async revealDraw(gid) {
      const d = db(); const g = d.groups.find((x) => x.id === gid); const s = sessionInfo(g);
      let dr = d.draws.find((x) => x.group_id === gid && x.session_date === s.date);
      if (dr) return dr;
      if (!s.closed) throw new Error("Focus window has not closed yet");
      const ps = d.pulses.filter((p) => p.gid === gid && p.date === s.date);
      const rnd = [...crypto.getRandomValues(new Uint8Array(16))].join(",");
      const seed = await sha256(gid + s.date + ps.map((p) => `${p.uid}:${p.ms}:${p.t}`).join("|") + rnd);
      const n = Number(BigInt("0x" + seed.slice(0, 14)) % 10000n);
      dr = { group_id: gid, session_date: s.date, numbers: String(n).padStart(4, "0"), pulse_count: ps.length, focuser_count: new Set(ps.map((p) => p.uid)).size, seed_hex: seed, official_result: null };
      d.draws.push(dr); save(d); return dr;
    },
    async setOfficial(gid, date, result) {
      if (!/^\d{4}$/.test(result)) throw new Error("Result must be 4 digits");
      const d = db(); const dr = d.draws.find((x) => x.group_id === gid && x.session_date === date); if (dr) dr.official_result = result; save(d);
    },
    async updateSchedule(gid, t, tz) { const d = db(); const g = d.groups.find((x) => x.id === gid); g.focus_time = t; g.tz = tz; save(d); },
    async draws(gid) { return db().draws.filter((x) => x.group_id === gid).sort((a, b) => b.session_date.localeCompare(a.session_date)); },
    async memberCount() { return 1; },
    async account() { return { id: uid, premium: false, has_key: false, devices: 1, groups: db().groups.length }; },
    async createKey() { throw new Error("Hive Keys need the live backend — demo mode is single-device."); },
    async linkDevice() { throw new Error("Hive Keys need the live backend — demo mode is single-device."); },
    async oracle() { throw new Error("PREMIUM_REQUIRED"); },
    subscribe(gid, me, { onPresence }) {
      clearInterval(timer);
      const tick = () => { const g = db().groups.find((x) => x.id === gid); const s = g && sessionInfo(g); const base = 1 + Math.floor(Math.random() * 3); onPresence({ online: base + (s?.open ? 6 : 0), focusing: s?.open ? Math.floor(Math.random() * 6) : 0 }); };
      tick(); timer = setInterval(tick, 2500);
    },
    setFocusing() {},
    unsubscribe() { clearInterval(timer); },
  };
}

// ---------- UI ----------
let api, state = { view: "loading", group: null, draws: [], presence: { online: 0, focusing: 0 }, members: 1, holdStart: 0, revealing: false };
let loop = null;

const brand = () => `<div class="brand"><div class="dot"></div><strong>Hivemind 4</strong></div>`;
const demoBanner = () => DEMO ? `<div class="demo">Demo mode — saved on this device only. Add your Supabase keys in config.js to go live.</div>` : "";

function render() {
  clearInterval(loop);
  ({ gate: renderGate, home: renderHome, group: renderGroup, loading: () => (app.innerHTML = `<div class="gate">${brand()}<p>Connecting…</p></div>`), error: renderError })[state.view]();
}

function renderError() {
  app.innerHTML = `<div class="gate">${brand()}<h1>Something went wrong</h1><p>${esc(state.error)}</p><button id="retry">Try again</button></div>`;
  $("#retry").onclick = () => location.reload();
}

function renderGate() {
  app.innerHTML = `<div class="gate">
    ${brand()}
    <h1>One mind.<br>Four digits.</h1>
    <p>Every day your group syncs up at the same moment and holds focus together. Your collective pulse becomes the group's shared 4‑digit number.</p>
    <div class="card">
      <label class="check"><input type="checkbox" id="age"> I'm 18 or older (21+ where my state requires).</label>
      <label class="check"><input type="checkbox" id="ent"> I understand this is entertainment. It does not predict or change lottery results, and every number is equally likely to be drawn.</label>
      <button id="go" disabled>Enter</button>
    </div></div>`;
  const upd = () => ($("#go").disabled = !($("#age").checked && $("#ent").checked));
  $("#age").onchange = upd; $("#ent").onchange = upd;
  $("#go").onclick = () => { store.set("hm4_gate", true); boot(); };
}

async function renderHome() {
  const groups = await api.myGroups().catch(() => []);
  const join = new URLSearchParams(location.search).get("join") || "";
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const stateOpts = Object.entries(STATES).map(([k, v]) => `<option value="${k}">${v.name} — ${v.game}</option>`).join("");
  app.innerHTML = `
    ${demoBanner()}${brand()}
    ${groups.length ? `<h2>Your groups</h2><div class="grouplist">${groups.map((g) => `<button class="ghost" data-g="${g.id}"><span>${esc(g.name)}</span><span class="muted">${esc(STATES[g.state]?.game || "")} · ${fmtTime(g.focus_time)}</span></button>`).join("")}</div>` : `<h1>Start a hivemind</h1><p>Create a group, invite your people, and focus together once a day.</p>`}
    <div class="tabs"><button class="${join ? "" : "on"}" data-t="create">Create group</button><button class="${join ? "on" : ""}" data-t="join">Join with code</button></div>
    <div class="card" id="pane"></div>
    ${premiumCard()}
    <div class="card" id="acct"><strong>🔑 Your account</strong><p class="muted" id="acctInfo">Loading…</p><div id="acctBody"></div></div>`;
  wirePremium();
  wireAccount();
  const pane = $("#pane");
  const showCreate = () => {
    pane.innerHTML = `
      <label>Group name</label><input id="gname" maxlength="40" placeholder="Corner Store Crew">
      <label>Your name</label><input id="me" maxlength="24" value="${esc(store.get("hm4_name", ""))}" placeholder="Keno">
      <label>State game</label><select id="st">${stateOpts}</select>
      <label>Daily focus time</label><input id="ft" type="time" value="18:30">
      <p class="muted">Pick a time before your state's draw so you can buy tickets after. Time zone: <span id="tzl"></span></p>
      <button id="mk">Create group</button>
      ${DEMO ? `<button class="ghost" id="mkdemo">Quick demo: focus session starts in 15 seconds</button>` : ""}`;
    const st = $("#st"); const setTz = () => ($("#tzl").textContent = STATES[st.value].tz); st.onchange = setTz; setTz();
    const create = async (time) => {
      const name = $("#gname").value.trim() || "My Hivemind", me = $("#me").value.trim();
      if (!me) return toast("Enter your name");
      store.set("hm4_name", me);
      try { const g = await api.createGroup(name, me, st.value, time, STATES[st.value].tz); openGroup({ ...g, me }); }
      catch (e) { toast(e.message); if (/Premium/i.test(e.message)) $("#upgrade")?.scrollIntoView({ behavior: "smooth" }); }
    };
    $("#mk").onclick = () => create($("#ft").value || "18:30");
    if (DEMO) $("#mkdemo").onclick = () => {
      const p = partsInTz(STATES[st.value].tz, new Date(Date.now() + 15000));
      create([Math.floor(p.secs / 3600), Math.floor((p.secs % 3600) / 60), p.secs % 60].map((n) => String(n).padStart(2, "0")).join(":"));
    };
  };
  const showJoin = () => {
    pane.innerHTML = `
      <label>Invite code</label><input id="code" maxlength="6" value="${esc(join)}" placeholder="A1B2C3" style="text-transform:uppercase;letter-spacing:3px">
      <label>Your name</label><input id="me" maxlength="24" value="${esc(store.get("hm4_name", ""))}">
      <button id="jn">Join group</button>`;
    $("#jn").onclick = async () => {
      const me = $("#me").value.trim(); if (!me) return toast("Enter your name");
      store.set("hm4_name", me);
      try { const g = await api.joinGroup($("#code").value, me); history.replaceState(null, "", location.pathname); openGroup({ ...g, me }); } catch (e) { toast(e.message); }
    };
  };
  app.querySelectorAll("[data-t]").forEach((b) => (b.onclick = () => { app.querySelectorAll("[data-t]").forEach((x) => x.classList.toggle("on", x === b)); b.dataset.t === "create" ? showCreate() : showJoin(); }));
  app.querySelectorAll("[data-g]").forEach((b) => (b.onclick = () => openGroup(groups.find((g) => g.id === b.dataset.g))));
  join ? showJoin() : showCreate();
}

async function openGroup(g) {
  state.group = g; state.view = "group"; store.set("hm4_last", g.id);
  state.draws = await api.draws(g.id).catch(() => []);
  state.members = await api.memberCount(g.id).catch(() => 1);
  api.subscribe(g.id, g.me, {
    onDraw: async () => { state.draws = await api.draws(g.id); renderGroup(); },
    onPresence: (p) => { state.presence = p; const el = $("#pres"); if (el) el.innerHTML = presenceHtml(); },
  });
  render();
}

const presenceHtml = () => `<span class="live"></span>${state.presence.online} online${state.presence.focusing ? ` · ${state.presence.focusing} focusing now` : ""}`;

function renderGroup() {
  clearInterval(loop);
  const g = state.group, info = STATES[g.state] || { name: "", game: "Pick 4" };
  const isOwner = g.owner === api.uid;
  const draws = state.draws;
  const graded = draws.filter((d) => d.official_result);
  const straights = graded.filter((d) => matchType(d.numbers, d.official_result) === "straight").length;
  const boxes = graded.filter((d) => matchType(d.numbers, d.official_result) === "box").length;

  app.innerHTML = `
    ${demoBanner()}
    <div class="topbar"><button class="ghost small" id="back">← Groups</button><span class="code" title="Invite code">${esc(g.code)}</span><button class="small" id="share">Invite</button></div>
    <h1>${esc(g.name)}${api.me?.premium ? ' <span class="badge straight">★</span>' : ""}</h1>
    <p>${esc(info.name)} ${esc(info.game)} · focus daily at ${fmtTime(g.focus_time)} <span class="muted">(${esc(g.tz)})</span></p>
    <div class="pill" id="pres">${presenceHtml()}</div>
    <div class="stage" id="stage"></div>
    <h2>Track record</h2>
    <div class="stats">
      <div class="stat"><b>${draws.length}</b><span>Sessions</span></div>
      <div class="stat"><b>${straights}</b><span>Straight hits</span></div>
      <div class="stat"><b>${boxes}</b><span>Box hits</span></div>
    </div>
    <p class="muted">By pure chance, expect about 1 straight hit per 10,000 draws, and roughly 1 box hit per 400–2,500 depending on the digits.</p>
    <div class="card"><ul class="hist">${draws.length ? draws.map((d) => {
      const m = matchType(d.numbers, d.official_result);
      return `<li><div><div class="n">${d.numbers}</div><div class="meta">${d.session_date} · ${d.focuser_count} focused · ${d.pulse_count} pulses</div></div>
        <div style="text-align:right">${d.official_result ? `<div class="meta">Drawn: <b>${d.official_result}</b></div><span class="badge ${m}">${m === "miss" ? "No match" : m.toUpperCase()}</span>`
          : isOwner ? `<button class="ghost small" data-off="${d.session_date}">Enter result</button>` : `<span class="meta">Awaiting result</span>`}</div></li>`;
    }).join("") : `<li><span class="muted">No sessions yet. Your first one is coming up.</span></li>`}</ul></div>
    ${isOwner ? `<div class="card"><strong>Owner settings</strong><label>Daily focus time</label><input type="time" id="nt" value="${g.focus_time.slice(0, 5)}"><button class="ghost" id="saveT">Save time</button></div>` : ""}`;

  $("#back").onclick = () => { api.unsubscribe(); state.view = "home"; store.set("hm4_last", null); render(); };
  $("#share").onclick = shareGroup;
  app.querySelectorAll("[data-off]").forEach((b) => (b.onclick = async () => {
    const r = prompt(`Official ${info.game} result for ${b.dataset.off} (4 digits):`);
    if (r == null) return;
    try { await api.setOfficial(g.id, b.dataset.off, r.trim()); state.draws = await api.draws(g.id); renderGroup(); } catch (e) { toast(e.message); }
  }));
  if (isOwner) $("#saveT").onclick = async () => { try { await api.updateSchedule(g.id, $("#nt").value, g.tz); g.focus_time = $("#nt").value + ":00"; toast("Focus time updated"); renderGroup(); } catch (e) { toast(e.message); } };

  let lastMode = "";
  const tick = async () => {
    const s = sessionInfo(g);
    const today = draws.find((d) => d.session_date === s.date);
    const mode = s.open ? "open" : today ? "revealed" : s.closed ? "reveal" : "waiting";
    const stage = $("#stage"); if (!stage) return;
    if (mode !== lastMode) {
      lastMode = mode;
      if (mode === "waiting") stage.innerHTML = `<div class="orb idle"><span class="label">Next session</span></div><div class="countdown" id="cd"></div><p>Be here when the countdown hits zero.</p>`;
      if (mode === "open") { stage.innerHTML = `<div class="orb open" id="orb"><span class="label">Hold to focus</span></div><div class="countdown" id="cd"></div><p>Press and hold the orb. Release, then hold again — every hold adds to the group pulse.</p>`; wireOrb(); }
      if (mode === "reveal") { stage.innerHTML = `<div class="orb"><span class="label">Combining…</span></div><p>Merging the group pulse…</p>`; revealNow(); }
      if (mode === "revealed") stage.innerHTML = `<p class="muted">Today's group number</p><div class="digits">${[...today.numbers].map((n) => `<div class="digit">${n}</div>`).join("")}</div>
        <p>${today.focuser_count} focused · ${today.pulse_count} pulses</p><button class="ghost" id="shareN">Share today's number</button>
        <div class="card oracle" id="oracle"><span class="muted">🔮 Consulting the Hive Oracle…</span></div>
        <p class="muted">Next session in <span id="cd"></span></p>`;
      if (mode === "revealed") loadOracle(g.id);
      $("#shareN") && ($("#shareN").onclick = () => shareNumber(today.numbers));
    }
    const cd = $("#cd");
    if (cd) cd.textContent = mode === "open" ? `0:${String(s.remaining).padStart(2, "0")} left` : fmtCountdown(mode === "revealed" ? (s.untilOpen || 86400) : s.untilOpen);
  };
  tick(); loop = setInterval(tick, 500);
}

function wireOrb() {
  const orb = $("#orb"); if (!orb) return;
  const down = (e) => { e.preventDefault(); state.holdStart = performance.now(); orb.classList.add("holding"); orb.querySelector(".label").textContent = "Focusing…"; navigator.vibrate?.(30); api.setFocusing(state.group.me, true); };
  const up = async () => {
    if (!state.holdStart) return;
    const ms = Math.min(300000, Math.round(performance.now() - state.holdStart)); state.holdStart = 0;
    orb.classList.remove("holding"); orb.querySelector(".label").textContent = "Hold to focus"; api.setFocusing(state.group.me, false);
    if (ms < 150) return;
    try { await api.submitPulse(state.group.id, ms); toast(`Pulse sent · ${(ms / 1000).toFixed(1)}s`); } catch (e) { toast(e.message); }
  };
  orb.addEventListener("pointerdown", down);
  orb.addEventListener("pointerup", up); orb.addEventListener("pointerleave", up); orb.addEventListener("pointercancel", up);
}

async function loadOracle(gid) {
  const box = $("#oracle"); if (!box) return;
  const teaser = () => {
    box.innerHTML = `<strong>🔮 Hive Oracle</strong><p>Premium members get a mystical reading of the group's number every day — the vibe of each digit and a message for the crew.</p>` +
      (!DEMO ? `<button class="small" id="goPremium" style="width:100%;margin-top:8px">Try Premium free for 7 days</button>` : "");
    const gp = box.querySelector("#goPremium");
    if (gp) gp.onclick = () => { api.unsubscribe(); state.view = "home"; store.set("hm4_last", null); render(); setTimeout(() => $("#upgrade")?.scrollIntoView({ behavior: "smooth" }), 400); };
  };
  if (!api.me?.premium) return teaser();
  try {
    const text = await api.oracle(gid);
    box.innerHTML = `<strong>🔮 Hive Oracle</strong><p class="reading"></p><p class="muted">For entertainment only.</p>`;
    box.querySelector(".reading").textContent = text;
  } catch (e) {
    if (/PREMIUM/.test(e.message)) return teaser();
    box.innerHTML = `<strong>🔮 Hive Oracle</strong><p class="muted"></p>`; box.querySelector("p").textContent = e.message;
  }
}

async function revealNow() {
  if (state.revealing) return; state.revealing = true;
  try { await api.revealDraw(state.group.id); state.draws = await api.draws(state.group.id); renderGroup(); }
  catch (e) { toast(e.message); }
  finally { state.revealing = false; }
}

async function share(data) {
  try { if (navigator.share) return await navigator.share(data); } catch (e) { if (e.name === "AbortError") return; }
  try { await navigator.clipboard.writeText(`${data.text} ${data.url}`); toast("Copied to clipboard"); } catch { prompt("Copy this:", `${data.text} ${data.url}`); }
}
const shareGroup = () => share({ title: "Join my Hivemind 4 group", text: `Join "${state.group.name}" on Hivemind 4 — we focus together daily. Code ${state.group.code}:`, url: `${location.origin}${location.pathname}?join=${state.group.code}` });
const shareNumber = (n) => share({ title: "Hivemind 4", text: `Our hivemind focused on ${n} today 🔮 #Hivemind4 #Pick4`, url: `${location.origin}${location.pathname}?join=${state.group.code}` });

// ---------- Premium (PayPal subscription: 7-day free trial, then $14.99/mo) ----------
const PAYPAL_FN = CFG.SUPABASE_URL ? `${CFG.SUPABASE_URL}/functions/v1/hm4-paypal` : "";
let paypalCfg = null, paypalSdk = null;
async function getPaypalCfg() {
  if (paypalCfg) return paypalCfg;
  const r = await fetch(PAYPAL_FN, { headers: { apikey: CFG.SUPABASE_ANON_KEY } });
  paypalCfg = await r.json(); return paypalCfg;
}
function loadPaypalSdk(clientId) {
  return paypalSdk ??= new Promise((ok, fail) => {
    const sc = document.createElement("script");
    sc.src = `https://www.paypal.com/sdk/js?client-id=${encodeURIComponent(clientId)}&vault=true&intent=subscription&components=buttons`;
    sc.onload = () => ok(window.paypal); sc.onerror = () => { paypalSdk = null; fail(new Error("PayPal didn't load — check your connection")); };
    document.head.appendChild(sc);
  });
}
async function paypalCall(action, extra = {}) {
  const r = await fetch(PAYPAL_FN, { method: "POST", headers: { "Content-Type": "application/json", apikey: CFG.SUPABASE_ANON_KEY },
    body: JSON.stringify({ action, token: store.get("hm4_token", ""), ...extra }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(j.error || "Payment check failed");
  return j;
}
function premiumCard() {
  if (!api?.me) return "";
  if (api.me.premium) return `<div class="card" id="upgrade"><span class="badge straight">★ PREMIUM</span> <span class="muted">Oracle + unlimited groups unlocked${api.me.premium_until ? ` · paid through ${String(api.me.premium_until).slice(0, 10)}` : ""}</span>
    <p class="muted">Manage or cancel anytime in <a href="https://www.paypal.com/myaccount/autopay/" target="_blank" rel="noopener">PayPal → Automatic payments</a>.</p></div>`;
  if (DEMO) return "";
  return `<div class="card" id="upgrade"><strong>Hivemind 4 Premium</strong>
    <div class="price"><b>7 days free</b>, then $14.99/month</div>
    <p>🔮 A daily Hive Oracle reading of your group's number, unlimited groups (free runs 1), and a ★ badge. Cancel anytime in PayPal before the trial ends and you pay nothing.</p>
    <div id="pp-btn"><p class="muted">Loading PayPal…</p></div>
    <button class="ghost" id="chk">I already subscribed — refresh</button></div>`;
}
async function wirePremium() {
  const chk = $("#chk");
  if (chk) chk.onclick = async () => {
    try { await paypalCall("refresh"); } catch {}
    await api.refreshMe(); toast(api.me.premium ? "Premium active ★" : "No active subscription found on this account yet");
    if (api.me.premium) render();
  };
  const box = $("#pp-btn"); if (!box || DEMO) return;
  try {
    const cfg = await getPaypalCfg();
    if (!cfg.configured) { box.innerHTML = `<p class="muted">Premium checkout opens soon.</p>`; return; }
    const paypal = await loadPaypalSdk(cfg.client_id);
    if (!$("#pp-btn")) return;
    box.innerHTML = "";
    await paypal.Buttons({
      style: { shape: "pill", color: "gold", layout: "vertical", label: "subscribe" },
      createSubscription: (_d, actions) => actions.subscription.create({ plan_id: cfg.plan_id, custom_id: api.uid }),
      onApprove: async (data) => {
        box.innerHTML = `<p class="muted">Activating your Premium…</p>`;
        try {
          await paypalCall("activate", { subscription_id: data.subscriptionID });
          await api.refreshMe(); toast("Welcome to Premium ★ — your 7-day trial has started");
          render();
          setTimeout(() => toast("Tip: create a Hive Key so you never lose Premium"), 3500);
        } catch (e) { box.innerHTML = `<p class="muted"></p>`; box.firstChild.textContent = `${e.message}. Tap "refresh" below in a minute.`; }
      },
      onError: () => toast("PayPal hit a snag — please try again"),
    }).render("#pp-btn");
  } catch (e) { box.innerHTML = `<p class="muted"></p>`; box.firstChild.textContent = e.message; }
}
document.addEventListener("visibilitychange", async () => {
  if (document.visibilityState === "visible" && api?.me && !api.me.premium && !DEMO) {
    const was = api.me.premium; await api.refreshMe().catch(() => {});
    if (!was && api.me.premium) { toast("Premium active ★"); if (state.view === "home") render(); }
  }
});

// ---------- Account (Hive Key) ----------
async function wireAccount(justMade) {
  const info = $("#acctInfo"), body = $("#acctBody"); if (!info) return;
  let a;
  try { a = await api.account(); } catch (e) { info.textContent = "Couldn't load your account — try again in a moment."; return; }
  if (!$("#acctInfo")) return;
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  info.textContent = a.has_key
    ? `Protected with a Hive Key · ${plural(a.devices, "device")} · ${plural(a.groups, "group")}${a.premium ? " · ★ Premium" : ""}`
    : `Your groups${a.premium ? " and Premium" : ""} live only on this device right now. Create a Hive Key so you can get them back on a new phone.`;
  body.innerHTML = `
    ${justMade ? `<div class="keybox"><div class="muted">Your Hive Key — save it now. We can't show it again.</div>
      <div class="hivekey" id="hk"></div>
      <button class="small" id="copyKey">Copy key</button>
      <p class="muted">Screenshot it or save it in your notes. Anyone with this key can use your account, so keep it private.</p></div>` : ""}
    ${a.has_key ? `<button class="ghost" id="mkKey">Make a new Hive Key</button>` : `<button id="mkKey">Create my Hive Key</button>`}
    <details ${a.has_key || a.groups ? "" : "open"}><summary>Already have a Hive Key? Use it on this device</summary>
      <label for="keyIn">Hive Key</label>
      <input id="keyIn" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="HIVE-XXXXX-XXXXX-XXXXX-XXXXX">
      <button class="ghost" id="linkKey">Use this key</button>
      <p class="muted">Anything on this device gets added to that account.</p>
    </details>`;
  if (justMade) {
    $("#hk").textContent = justMade;
    $("#copyKey").onclick = async () => {
      try { await navigator.clipboard.writeText(justMade); toast("Hive Key copied"); }
      catch { prompt("Copy your Hive Key:", justMade); }
    };
  }
  $("#mkKey").onclick = async () => {
    if (a.has_key && !confirm("Make a new Hive Key? Your old key will stop working. Devices already signed in stay signed in.")) return;
    try { const k = await api.createKey(); wireAccount(k); } catch (e) { toast(e.message); }
  };
  $("#linkKey").onclick = async () => {
    const k = $("#keyIn").value.trim(); if (!k) return toast("Enter your Hive Key");
    const btn = $("#linkKey"); btn.disabled = true;
    try { await api.linkDevice(k); toast("You're signed in on this device ✔"); render(); }
    catch (e) { toast(e.message); btn.disabled = false; }
  };
}

// ---------- Boot ----------
async function boot() {
  if (!store.get("hm4_gate", false)) { state.view = "gate"; return render(); }
  state.view = "loading"; render();
  try { api = DEMO ? demoApi() : await supabaseApi(); }
  catch (e) { state.view = "error"; state.error = e.message; return render(); }
  if (!DEMO && PAYPAL_FN) paypalCall("refresh").then(async (r) => { if (r?.ok) { const was = api.me.premium; await api.refreshMe(); if (was !== api.me.premium && state.view === "home") render(); } }).catch(() => {});
  const last = store.get("hm4_last", null);
  const groups = await api.myGroups().catch(() => []);
  const g = groups.find((x) => x.id === last);
  if (g && !new URLSearchParams(location.search).get("join")) return openGroup(g);
  state.view = "home"; render();
}
if (typeof window !== "undefined" && !window.__HM4_TEST__) boot();
if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
