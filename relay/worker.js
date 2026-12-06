// Daily slip voice-note relay (Cloudflare Worker).
//
// Takes a voice note from the Pebble Index 01 ring (multipart webhook) or from an
// iPhone Shortcut (JSON or plain text) and saves it to the private repo as
//   checkin/voice/inbox/<recordedAt>.json
// If the note clearly says a class did (or didn't get to) something on that day's slip,
// the relay checks it off right away ("auto"). Anything less clear waits for review
// on the check-in page.
//
// Settings (Worker → Settings → Variables and Secrets):
//   RELAY_TOKEN   secret  any long random string; the ring/Shortcut send it as
//                         "Authorization: Bearer <RELAY_TOKEN>"
//   GITHUB_TOKEN  secret  fine-grained token, Contents read/write on the daily-slip repo only
//   REPO          text    gray-finch/daily-slip

const TZ = "America/Chicago";
const MAX_TEXT = 4000;
const MAX_AUDIO = 10 * 1024 * 1024;

export default {
  async fetch(req, env) {
    if (req.method === "GET") return reply(200, {ok: true, msg: "Daily slip relay is running."});
    if (req.method !== "POST") return reply(405, {ok: false, error: "Use POST"});
    if (!env.RELAY_TOKEN || !env.GITHUB_TOKEN || !env.REPO)
      return reply(500, {ok: false, error: "Relay is missing RELAY_TOKEN, GITHUB_TOKEN or REPO"});
    if (!same(req.headers.get("Authorization") || "", "Bearer " + env.RELAY_TOKEN))
      return reply(401, {ok: false, error: "Wrong or missing token"});

    let note;
    try { note = await readNote(req); } catch (e) { return reply(400, {ok: false, error: "Couldn't read the note: " + e.message}); }
    if (!note.text && !note.audio) return reply(400, {ok: false, error: "Empty note"});
    if (note.text.length > MAX_TEXT) note.text = note.text.slice(0, MAX_TEXT);

    const id = String(note.recordedAt);
    const when = new Date(note.recordedAt);
    const rec = {
      id,
      text: note.text,
      recordedAt: note.recordedAt,
      date: new Intl.DateTimeFormat("en-CA", {timeZone: TZ}).format(when),
      time: new Intl.DateTimeFormat("en-US", {timeZone: TZ, hour: "numeric", minute: "2-digit"}).format(when),
      client: note.client,
    };

    // Clear check-offs happen now; everything else waits for review.
    let summary = "";
    if (note.text) {
      const day = await getDay(env, rec.date);
      if (day) {
        const a = autoMatch(note.text, day);
        if (a.done.length || a.push.length) {
          rec.auto = {date: rec.date, done: a.done, push: a.push, labels: a.labels};
          summary = a.labels.join("; ");
        }
        rec.review = !(a.done.length || a.push.length) || a.other;
      }
    }

    // Keep the recording only when there's no transcript to read.
    if (!note.text && note.audio) {
      if (note.audio.size > MAX_AUDIO) return reply(413, {ok: false, error: "Recording too long"});
      rec.audio = `checkin/voice/audio/${id}.m4a`;
      const r = await put(env, rec.audio, b64(new Uint8Array(await note.audio.arrayBuffer())), `Voice recording ${id}`);
      if (!r.ok && r.status !== 422) return reply(502, {ok: false, error: `GitHub said ${r.status}`});
    }

    const r = await put(env, `checkin/voice/inbox/${id}.json`,
                        b64(new TextEncoder().encode(JSON.stringify(rec, null, 1) + "\n")),
                        `Voice note ${rec.date} ${rec.time}`);
    // 422 = this note is already saved (the ring retried); that's fine.
    if (!r.ok && r.status !== 422) return reply(502, {ok: false, error: `GitHub said ${r.status}`});
    const msg = summary ? summary + (rec.review ? " (rest saved for review)" : "")
                        : `Saved for review: ${rec.text ? rec.text.slice(0, 60) : "recording"}`;
    return reply(200, {ok: true, id, msg, auto: rec.auto || null});
  },
};

async function readNote(req) {
  const ct = (req.headers.get("Content-Type") || "").toLowerCase();
  const out = {text: "", recordedAt: Date.now(), client: "shortcut", audio: null};
  if (ct.includes("multipart/form-data")) {
    const f = await req.formData();
    out.text = str(f.get("transcription") ?? f.get("text"));
    out.client = str(f.get("client")) || "ring";
    const a = f.get("audio");
    if (a && typeof a !== "string") out.audio = a;
    setTime(out, f.get("recordedAt"));
  } else if (ct.includes("application/json")) {
    const j = await req.json();
    out.text = str(j.text ?? j.transcription);
    out.client = str(j.client) || "shortcut";
    setTime(out, j.recordedAt);
  } else {
    out.text = str(await req.text());
  }
  return out;
}

async function getDay(env, date) {
  const r = await fetch(`https://api.github.com/repos/${env.REPO}/contents/checkin/days/${date}.json`, {
    headers: {"Authorization": "Bearer " + env.GITHUB_TOKEN, "Accept": "application/vnd.github.raw", "User-Agent": "daily-slip-relay"},
  });
  if (!r.ok) return null;
  try { return JSON.parse(await r.text()); } catch (e) { return null; }
}

// ---------------------------------------------------------------- matching
// Only acts when the note names a class (or a prep task like "graded") and says it was
// done / not gotten to, and the words line up with items on that day's slip.
const STOP = new Set(("the a an and or of to in on for with from at by is it its this that my our we i you they them was were be been " +
  "have has had do did done finished finish complete completed got get all class block today kids students just also so then they're " +
  "went over through need needs some more please").split(" "));
function toks(s) {
  return s.toLowerCase().replace(/\.(?=[a-z])/g, "").replace(/[^a-z0-9.+]+/g, " ").split(" ")
    .map(w => w.replace(/^\.+|\.+$/g, "")).filter(w => w.length >= 2 && !STOP.has(w))
    .map(w => w.length > 4 ? w.replace(/(ing|ed|es|s)$/, "") : w);
}
function classAliases(c, all) {
  const b = c.block, name = c.name.toLowerCase();
  const a = [`block ${b}`, `block ${["", "one", "two", "three", "four"][b] || "x"}`, `b${b}`, `period ${b}`, `${["", "first", "second", "third", "fourth"][b] || "x"} block`, `${["", "1st", "2nd", "3rd", "4th"][b] || "x"} block`];
  const acr = c.name.split(/\s+/).filter(w => /^[A-Z0-9]/.test(w)).map(w => /^\d/.test(w) ? w : w[0]).join("").toLowerCase();
  if (acr.length >= 2) a.push(acr);
  if (/aerospace/.test(name)) a.push("aerospace", "aero", "ae", "flight");
  if (/engineering design/.test(name)) a.push("ied", "intro to engineering", "engineering design");
  if (/construction/.test(name)) a.push("construction", "con 1", "con one", "carpentry");
  const others = all.filter(o => o !== c).map(o => o.name.toLowerCase()).join(" ");
  for (const w of name.split(/\s+/)) if (w.length >= 6 && !others.includes(w)) a.push(w);
  return [...new Set(a)];
}
function hasWord(text, phrase) { return new RegExp("(^|[^a-z0-9])" + phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "($|[^a-z0-9])").test(text); }
function hits(itemText, noteToks) {
  const t = [...new Set(toks(itemText))]; if (!t.length) return false;
  const h = t.filter(w => noteToks.has(w)).length;
  return (h >= 2 && h / t.length >= 0.5) || (h >= 1 && h === t.length && t.length <= 2);
}

function autoMatch(text, day) {
  const whole = text.toLowerCase().replace(/\.(?=[a-z])/g, "").replace(/[’]/g, "'");
  const classes = day.classes || [];
  const other = /\b(amazon|menards|home depot|lowe'?s|walmart|buy|purchase|pick up|grab|get more|need more|we need|running low|out of (?!time)|restock|remind|reminder|don't forget|make sure|to-?do|tomorrow|next week|next year|note to self)\b|^(note|journal|reflection)\b/.test(whole);
  const out = {done: [], push: [], labels: [], other};
  const got = {};                       // label -> [item texts]
  const add = (it, where) => { if (!out.done.includes(it.id)) { out.done.push(it.id); (got[where] = got[where] || []).push(it.text); } };

  // Work clause by clause so "finished X, and remind me to Y" only checks off X.
  let named = [];
  for (const clause of whole.split(/[,;!?]+|\.(?!\d)|\s+(?:and then|but|also|plus|then)\s+/)) {
    const low = clause.trim(); if (!low) continue;
    const here = classes.filter(c => classAliases(c, classes).some(a => hasWord(low, a)));
    if (here.length) named = here;
    if (/\b(remind|reminder|don't forget|make sure|to-?do|tomorrow|next week|need to|have to)\b/.test(low)) continue;
    const doneCue = /\b(done|finished|finish|did|got through|covered|completed|complete|went over|handed out|passed out|collected|gave|took|printed|graded|entered|posted|checked off|wrapped up|created|made|presented|introduced|showed|reviewed)\b/.test(low);
    const notDone = /\b(didn't|did not|never|couldn't) (get to|get through|finish|start|do|cover)\b|ran out of time/.test(low);
    // Only a clear "push it back" / "didn't get to the lesson" moves the whole plan.
    const pushCue = /\bpush(ed)? (it |the plan |the lesson |everything |this )?back\b|\b(didn't|did not|never) (get to|start|do) (the |today's )?(lesson|plan|anything)\b|\bbehind a day\b/.test(whole) && notDone || /\bpush(ed)? (it |the plan |the lesson |everything |this )?back\b/.test(low);
    const allCue = /\b(everything|all of it|all items|whole (lesson|plan|thing|list)|all done|all of today)\b/.test(low);
    const nt = new Set(toks(low));
    if (doneCue && !notDone && !pushCue) {
      for (const c of named) {
        if (allCue) { for (const it of c.items) add(it, "B" + c.block); continue; }
        const today = c.items.filter(it => hits(it.text, nt));
        for (const it of (today.length ? today : c.carry.filter(it => hits(it.text, nt)))) add(it, "B" + c.block);
      }
      const groups = [];
      if (/\b(printed|copies|copied)\b/.test(low)) groups.push("Print");
      if (/\bgraded\b/.test(low)) groups.push("Grade");
      if (/\b(powerschool|entered)\b/.test(low)) groups.push("PowerSchool");
      if (/\b(ordered|bought)\b/.test(low)) groups.push("Buy");
      for (const g of groups) for (const it of (day.prep || {})[g] || []) if (hits(it.text, nt)) add(it, g);
    } else if (pushCue) {
      for (const c of named) if (!out.push.includes(c.key)) { out.push.push(c.key); out.labels.push(`B${c.block} pushed back a day`); }
    }
  }
  for (const [where, list] of Object.entries(got))
    out.labels.push(`${where} ✓ ` + (list.length > 3 ? `${list.length} items` : list.join(", ")));
  return out;
}

function setTime(out, v) {
  const n = Number(v);
  if (n > 1e12 && n < 1e13) out.recordedAt = Math.round(n);   // ms since 1970
}

function str(v) { return v == null ? "" : String(v).trim(); }

function put(env, path, content, message) {
  return fetch(`https://api.github.com/repos/${env.REPO}/contents/${path}`, {
    method: "PUT",
    headers: {
      "Authorization": "Bearer " + env.GITHUB_TOKEN,
      "Accept": "application/vnd.github+json",
      "User-Agent": "daily-slip-relay",
    },
    body: JSON.stringify({message, content}),
  });
}

function b64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function same(a, b) {            // constant-time compare
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

function reply(status, obj) {
  return new Response(JSON.stringify(obj) + "\n", {status, headers: {"Content-Type": "application/json"}});
}
