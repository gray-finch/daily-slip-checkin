// Daily slip voice-note relay (Cloudflare Worker).
//
// Takes a voice note from the Pebble Index 01 ring (multipart webhook) or from an
// iPhone Shortcut (JSON or plain text) and saves it to the private repo as
//   checkin/voice/inbox/<recordedAt>.json
// The check-in page shows it for review; nothing happens to the slip until you confirm.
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
    return reply(200, {ok: true, id, msg: `Saved: ${rec.text ? rec.text.slice(0, 60) : "recording"}`});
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
