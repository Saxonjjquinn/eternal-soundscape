// Accounts for people who make Little HumBub’s: passwordless sign-in by an emailed
// code + link (and Google, when GOOGLE_CLIENT_ID is set). Everything lives in
// small JSON files on the app's own disk (DATA_DIR, /var/data on Render):
//   users.json     one entry per email: consent, dates, soundscapes made
//   sessions.json  signed-in browsers (random token -> user)
//   stats.json     share-link opens and plays per soundscape
// Listeners opening a share link never need any of this.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

module.exports = function accounts(DATA) {
  const FILES = { users: path.join(DATA, 'users.json'), sessions: path.join(DATA, 'sessions.json'), stats: path.join(DATA, 'stats.json') };
  const load = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
  const save = (f, v) => { const tmp = `${f}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(v, null, 1)); fs.renameSync(tmp, f); };
  const db = { users: load(FILES.users, {}), sessions: load(FILES.sessions, {}), stats: load(FILES.stats, {}) };
  const persist = (k) => { try { save(FILES[k], db[k]); } catch (e) { console.error('save failed', k, e.message); } };
  // stats change often (every play); write them at most every few seconds
  let statsTimer = null;
  const persistStats = () => { if (!statsTimer) statsTimer = setTimeout(() => { statsTimer = null; persist('stats'); }, 3000); };

  const sha = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');
  const now = () => new Date().toISOString();
  const cleanEmail = (e) => String(e || '').trim().toLowerCase().slice(0, 200);
  const emailOk = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e);
  const userId = (email) => sha(`le-user:${email}`).slice(0, 16);

  // ---------- users ----------
  function upsertUser(email, { marketing, via, verified }) {
    const id = userId(email);
    let u = db.users[id];
    if (!u) u = db.users[id] = { id, email, createdAt: now(), marketing: false, marketingAt: null, verified: false, via, soundscapes: [] };
    if (typeof marketing === 'boolean' && marketing !== u.marketing) { u.marketing = marketing; u.marketingAt = now(); }
    if (verified) u.verified = true;
    u.lastSignIn = now();
    persist('users');
    return u;
  }
  const getUser = (id) => (id && db.users[id]) || null;
  function setMarketing(u, on) { u.marketing = !!on; u.marketingAt = now(); persist('users'); }
  function deleteUser(u) {
    delete db.users[u.id];
    for (const [t, s] of Object.entries(db.sessions)) if (s.user === u.id) delete db.sessions[t];
    persist('users'); persist('sessions');
  }
  function addSoundscape(u, id) {
    if (!u || u.soundscapes.includes(id)) return;
    u.soundscapes.push(id);
    persist('users');
  }

  // ---------- sessions (cookie le_s = random token; only its hash is stored) ----------
  const SESSION_DAYS = 365;
  // `proven`: they showed the email is theirs (code, link or Google) this time
  function startSession(res, u, proven) {
    const token = crypto.randomBytes(24).toString('base64url');
    db.sessions[sha(token)] = { user: u.id, at: now(), proven: !!proven };
    persist('sessions');
    res.cookie('le_s', token, { httpOnly: true, sameSite: 'lax', secure: res.req.secure, maxAge: SESSION_DAYS * 864e5, path: '/' });
  }
  function readCookie(req, name) {
    const m = String(req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
    return m ? decodeURIComponent(m[1]) : null;
  }
  function currentUser(req) {
    const t = readCookie(req, 'le_s');
    const s = t && db.sessions[sha(t)];
    return s ? getUser(s.user) : null;
  }
  // Only for people who proved the email is theirs. While no email service is set
  // up, anyone can type any address, so that must not open someone's library.
  function provenUser(req) {
    const t = readCookie(req, 'le_s');
    const s = t && db.sessions[sha(t)];
    return s && s.proven ? getUser(s.user) : null;
  }
  function endSession(req, res) {
    const t = readCookie(req, 'le_s');
    if (t) { delete db.sessions[sha(t)]; persist('sessions'); }
    res.clearCookie('le_s', { path: '/' });
  }

  // ---------- sign-in codes (kept in memory; they last 15 minutes) ----------
  const pending = new Map(); // email -> { codeHash, linkHash, marketing, expires, tries }
  const sendLog = new Map(); // key -> [times] for rate limits
  function limited(key, max, ms) {
    const t = Date.now();
    const list = (sendLog.get(key) || []).filter((x) => t - x < ms);
    list.push(t);
    sendLog.set(key, list);
    return list.length > max;
  }
  function newChallenge(email, marketing) {
    const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
    const link = crypto.randomBytes(24).toString('base64url');
    pending.set(email, { codeHash: sha(code), linkHash: sha(link), marketing: !!marketing, expires: Date.now() + 15 * 60e3, tries: 0 });
    return { code, link };
  }
  function checkCode(email, code) {
    const p = pending.get(email);
    if (!p || p.expires < Date.now()) return { error: 'That code has expired. Tap "Send a new code".' };
    if (++p.tries > 6) { pending.delete(email); return { error: 'Too many tries. Tap "Send a new code".' }; }
    if (sha(String(code).replace(/\D/g, '')) !== p.codeHash) return { error: 'That code isn\'t right. Check the email and try again.' };
    pending.delete(email);
    return { ok: true, marketing: p.marketing };
  }
  function checkLink(email, link) {
    const p = pending.get(email);
    if (!p || p.expires < Date.now() || sha(link) !== p.linkHash) return null;
    pending.delete(email);
    return { marketing: p.marketing };
  }
  setInterval(() => { const t = Date.now(); for (const [k, p] of pending) if (p.expires < t) pending.delete(k); sendLog.clear(); }, 3 * 3600e3).unref();

  // ---------- email (Resend) ----------
  const emailReady = () => !!process.env.RESEND_API_KEY;
  async function sendSignInEmail(to, code, url) {
    const from = process.env.EMAIL_FROM || 'Little HumBub’s <onboarding@resend.dev>';
    const html = `<div style="font-family:system-ui,sans-serif;max-width:460px;margin:0 auto;padding:24px;color:#852D2B">
<h2 style="margin:0 0 12px">Your Little HumBub’s code</h2>
<p style="margin:0 0 16px">Type this code in Little HumBub’s to finish signing in:</p>
<p style="font-size:32px;letter-spacing:6px;font-weight:700;margin:0 0 20px">${code}</p>
<p style="margin:0 0 20px">Or tap here: <a href="${url}" style="color:#D63A32">Sign in to Little HumBub’s</a></p>
<p style="color:#7a7085;font-size:13px;margin:0">The code works for 15 minutes. If you didn't ask for it, you can ignore this email.</p></div>`;
    const text = `Your Little HumBub’s code is ${code}\n\nOr open this link to sign in: ${url}\n\nIt works for 15 minutes. If you didn't ask for it, ignore this email.`;
    const r = await fetch(process.env.RESEND_API_URL || 'https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [to], subject: `${code} is your Little HumBub’s code`, html, text, ...(process.env.EMAIL_REPLY_TO ? { reply_to: process.env.EMAIL_REPLY_TO } : {}) }),
    });
    if (!r.ok) throw new Error(`email ${r.status}: ${(await r.text()).slice(0, 300)}`);
  }

  // ---------- Google (only when GOOGLE_CLIENT_ID is set) ----------
  async function verifyGoogle(credential) {
    const cid = process.env.GOOGLE_CLIENT_ID;
    if (!cid || !credential) return null;
    const r = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`);
    if (!r.ok) return null;
    const t = await r.json();
    if (t.aud !== cid || !['accounts.google.com', 'https://accounts.google.com'].includes(t.iss) || String(t.email_verified) !== 'true' || Number(t.exp) * 1000 < Date.now()) return null;
    return cleanEmail(t.email);
  }

  // ---------- metrics ----------
  function bump(id, field) {
    const s = db.stats[id] || (db.stats[id] = { opens: 0, plays: 0 });
    s[field] = (s[field] || 0) + 1;
    s.last = now();
    persistStats();
  }
  const statsFor = (id) => db.stats[id] || { opens: 0, plays: 0 };
  const allUsers = () => Object.values(db.users).sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  return { cleanEmail, emailOk, upsertUser, getUser, setMarketing, deleteUser, addSoundscape, startSession, currentUser, provenUser, endSession, limited, newChallenge, checkCode, checkLink, emailReady, sendSignInEmail, verifyGoogle, bump, statsFor, allUsers };
};
