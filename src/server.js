const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const { THEMES, MOMENTS, COMBOS, TIERS, MAX_CLIP_SECONDS } = require('./themes');
const { mix } = require('./mixer');
const { execFile } = require('child_process');
const ffmpegPath = require('./ffmpeg-path');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const DATA = process.env.DATA_DIR || path.join(ROOT, 'data');
const STORE = path.join(DATA, 'soundscapes');
const UPLOADS = path.join(DATA, 'uploads');
const WORK = path.join(DATA, 'work');
[STORE, UPLOADS, WORK].forEach((d) => fs.mkdirSync(d, { recursive: true }));

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true); // so share links use https behind a host's proxy

// ---------- helpers ----------
const newId = () => crypto.randomBytes(9).toString('base64url'); // 12 chars, unguessable
const validId = (id) => /^[A-Za-z0-9_-]{12}$/.test(id);
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const slug = (s) => String(s).toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'soundscape';
const baseUrl = (req) => process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;

function readMeta(id) {
  if (!validId(id)) return null;
  try { return JSON.parse(fs.readFileSync(path.join(STORE, id, 'meta.json'), 'utf8')); } catch { return null; }
}

// One or two mixes at a time keeps a small server responsive.
const MAX_JOBS = Number(process.env.MAX_JOBS || 2);
let running = 0;
const waiting = [];
function queue(task) {
  return new Promise((resolve, reject) => {
    const go = async () => {
      running++;
      try { resolve(await task()); } catch (e) { reject(e); } finally {
        running--;
        if (waiting.length) waiting.shift()();
      }
    };
    running < MAX_JOBS ? go() : waiting.push(go);
  });
}

// ---------- uploads ----------
const upload = multer({
  dest: UPLOADS,
  limits: { fileSize: 250 * 1024 * 1024, files: TIERS.plus.maxClips + 1 }, // videos can be big if the browser couldn't extract the sound
  fileFilter: (req, file, cb) => {
    if (file.fieldname === 'photo') {
      const img = /^image\//.test(file.mimetype);
      return cb(img ? null : new Error('The photo needs to be an image file.'), img);
    }
    const ok = /^(audio|video)\//.test(file.mimetype) || /\.(m4a|mp3|wav|aac|ogg|opus|webm|mp4|mov|caf|amr|3gp|flac)$/i.test(file.originalname);
    cb(ok ? null : new Error(`"${file.originalname}" doesn't look like an audio or video file.`), ok);
  },
});

// ---------- API ----------
app.get('/api/config', (req, res) => {
  const examplesFile = path.join(PUBLIC, 'examples', 'examples.json');
  let examples = [];
  try { examples = JSON.parse(fs.readFileSync(examplesFile, 'utf8')); } catch {}
  res.json({ themes: THEMES, moments: MOMENTS, combos: COMBOS, tiers: TIERS, maxClipSeconds: MAX_CLIP_SECONDS, examples });
});

app.post('/api/soundscapes', upload.fields([{ name: 'clips', maxCount: TIERS.plus.maxClips }, { name: 'photo', maxCount: 1 }]), async (req, res) => {
  const files = (req.files && req.files.clips) || [];
  const photoFile = req.files && req.files.photo && req.files.photo[0];
  const cleanup = () => [...files, ...(photoFile ? [photoFile] : [])].forEach((f) => fs.rm(f.path, { force: true }, () => {}));
  try {
    // PROTOTYPE: "plus" is trusted from the browser. Replace with a real
    // account/payment check before launch.
    const tierName = req.body.plus === '1' ? 'plus' : 'free';
    const tier = TIERS[tierName];
    // 'auto' = as long as the recordings, plus a few seconds either side
    const auto = req.body.minutes === 'auto';
    const minutes = auto ? 0 : Number(req.body.minutes);
    const title = String(req.body.title || '').trim().slice(0, 80) || 'Our soundscape';
    const parse = (v, d) => { try { return JSON.parse(v); } catch { return d; } };

    // layers: [{id, volume}] (older clients send a single `theme`)
    let layers = parse(req.body.layers, null) || (req.body.theme ? [{ id: req.body.theme, volume: 0.8 }] : []);
    if (!Array.isArray(layers)) layers = [];
    layers = layers.slice(0, 3).map((l) => ({ theme: THEMES.find((t) => t.id === l.id), volume: Math.max(0.05, Math.min(1, Number(l.volume) || 0.8)) }));
    if (!layers.length || layers.some((l) => !l.theme)) throw new Error('Please choose at least one sound.');
    if (new Set(layers.map((l) => l.theme.id)).size !== layers.length) throw new Error('Each sound can only be used once.');
    if (layers.filter((l) => l.theme.kind === 'music').length > 1) throw new Error('Choose one piece of music. You can add background sounds alongside it.');
    if (layers.length > tier.maxLayers) throw new Error(`You can layer up to ${tier.maxLayers} sounds${tierName === 'free' ? ' on the free plan' : ''}.`);
    const locked = layers.find((l) => !l.theme.free && tierName !== 'plus');
    if (locked) throw new Error(`${locked.theme.name} is a Plus sound.`);
    const voiceLevel = Number(req.body.voiceLevel) >= 0.05 && Number(req.body.voiceLevel) <= 1 ? Number(req.body.voiceLevel) : 1;
    const bedLevel = [0.25, 0.5, 0.75, 1].includes(Number(req.body.bedLevel)) ? Number(req.body.bedLevel) : 0.5;
    // little moments: any number of kinds, comma separated ("none" or empty for none)
    // JSON [{id, volume}], or an older comma list of ids
    let momentReq = parse(req.body.moments, null);
    if (!Array.isArray(momentReq)) momentReq = String(req.body.moments || '').split(',').map((id) => ({ id: id.trim(), volume: 0.3 }));
    const seenMoments = new Set();
    const momentSets = momentReq
      .map((m) => ({ def: MOMENTS.find((x) => x.id === (m && m.id)), volume: Math.max(0.01, Math.min(1, Number(m && m.volume) || 0.3)) }))
      .filter((m) => m.def && m.def.variants && !seenMoments.has(m.def.id) && seenMoments.add(m.def.id))
      .map((m) => ({ ...m.def, volume: m.volume }));

    if (!files.length) throw new Error('Please add at least one voice clip.');
    if (files.length > tier.maxClips) throw new Error(`You can add up to ${tier.maxClips} clips${tierName === 'free' ? ' on the free plan' : ''}.`);
    if (!auto && !(minutes >= tier.minMinutes && minutes <= tier.maxMinutes)) throw new Error(`Length must be between ${tier.minMinutes} and ${tier.maxMinutes} minutes.`);
    if (req.body.consent !== '1') throw new Error('Please confirm you have permission to use these recordings.');
    const clipInfo = parse(req.body.clipInfo, []);

    const id = newId();
    const dir = path.join(STORE, id);
    fs.mkdirSync(dir, { recursive: true });
    const workDir = path.join(WORK, id);
    const started = Date.now();
    let timeline;
    try {
      timeline = await queue(() => mix({
        layers: layers.map((l) => ({ file: path.join(PUBLIC, 'beds', `${l.theme.id}.mp3`), volume: l.volume, music: l.theme.kind === 'music', noise: !!l.theme.noise })),
        clips: files.map((f, i) => ({
          file: f.path,
          name: String((clipInfo[i] && clipInfo[i].name) || f.originalname || `Clip ${i + 1}`).replace(/\.[a-z0-9]{2,4}$/i, '').slice(0, 40),
          from: clipInfo[i] && clipInfo[i].from,
          to: clipInfo[i] && clipInfo[i].to,
        })),
        moments: momentSets.length ? { dir: path.join(PUBLIC, 'moments'), sets: momentSets.map((m) => ({ id: m.id, variants: m.variants, volume: m.volume })) } : null,
        seconds: auto ? 0 : Math.round(minutes * 60),
        output: path.join(dir, 'soundscape.mp3'),
        workDir,
        bedLevel,
        voiceLevel,
        seed: crypto.createHash('sha1').update(id).digest().readUInt32LE(0),
        title,
      }));
    } catch (e) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw e;
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
    timeline.unused = files.length - new Set(timeline.voices.map((v) => v.clip)).size;
    // optional photo for the share page: re-encode it (strips anything odd, and location data) at a sensible size
    let photo = false;
    if (photoFile) {
      photo = await new Promise((resolve) => execFile(ffmpegPath, ['-y', '-loglevel', 'error', '-i', photoFile.path, '-frames:v', '1', '-vf', "scale='min(1600,iw)':-2", '-q:v', '4', '-map_metadata', '-1', path.join(dir, 'photo.jpg')], (err) => resolve(!err)));
    }
    const meta = {
      photo,
      id, title, theme: layers[0].theme.id, layers: layers.map((l) => ({ id: l.theme.id, volume: l.volume })), bedLevel, moments: momentSets.map((m) => m.id),
      minutes: auto ? 'auto' : minutes, seconds: timeline.total, clips: files.length, tier: tierName, preview: req.body.preview === '1', createdAt: new Date().toISOString(), mixMs: Date.now() - started, timeline,
    };
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2));
    dropPreview(req.body.replaces);
    res.json({ ...meta, listenUrl: `${baseUrl(req)}/s/${id}`, audioUrl: `/media/${id}.mp3`, downloadUrl: `/media/${id}.mp3?download=1` });
  } catch (e) {
    console.error('mix failed:', e.message);
    const friendly = /Invalid data|could not find codec|does not contain any stream|moov atom/i.test(e.message)
      ? "We couldn't read one of those files. Try exporting it as .m4a, .mp3 or .wav."
      : e.message.split('\n')[0].slice(0, 200);
    res.status(400).json({ error: friendly });
  } finally {
    cleanup();
  }
});

// A preview is a full soundscape that hasn't been kept yet. Making a new one
// (or creating with changes) throws the old preview away.
function dropPreview(id) {
  const meta = id && readMeta(String(id));
  if (meta && meta.preview) fs.rmSync(path.join(STORE, meta.id), { recursive: true, force: true });
}

// Keep a preview as the finished soundscape (the title can still change).
app.post('/api/soundscapes/:id/keep', express.json(), (req, res) => {
  const meta = readMeta(req.params.id);
  if (!meta) return res.status(404).json({ error: 'That preview has expired. Please create it again.' });
  meta.preview = false;
  const title = String((req.body && req.body.title) || '').trim().slice(0, 80);
  if (title) meta.title = title;
  fs.writeFileSync(path.join(STORE, meta.id, 'meta.json'), JSON.stringify(meta, null, 2));
  res.json({ ...meta, listenUrl: `${baseUrl(req)}/s/${meta.id}`, audioUrl: `/media/${meta.id}.mp3`, downloadUrl: `/media/${meta.id}.mp3?download=1` });
});

app.get('/api/soundscapes/:id', (req, res) => {
  const meta = readMeta(req.params.id);
  if (!meta) return res.status(404).json({ error: 'Not found' });
  res.json({ ...meta, audioUrl: `/media/${meta.id}.mp3`, downloadUrl: `/media/${meta.id}.mp3?download=1` });
});

app.get('/media/:file', (req, res) => {
  const id = req.params.file.replace(/\.mp3$/, '');
  const meta = readMeta(id);
  if (!meta) return res.status(404).send('Not found');
  const file = path.join(STORE, id, 'soundscape.mp3');
  if ('download' in req.query) res.attachment(`${slug(meta.title)}.mp3`);
  res.sendFile(file, { headers: { 'Cache-Control': 'public, max-age=31536000, immutable' } }); // supports range requests for seeking
});

// ---------- feedback survey ----------
// Answers are saved one per line in DATA_DIR/feedback.jsonl.
// See them at /feedback?key=YOUR_FEEDBACK_KEY (set FEEDBACK_KEY on the server).
const FEEDBACK = path.join(DATA, 'feedback.jsonl');
const survey = require('./survey');

app.get('/api/survey', (req, res) => res.json({ questions: survey.QUESTIONS }));

app.post('/api/feedback', express.json({ limit: '20kb' }), (req, res) => {
  const answers = survey.clean(req.body);
  if (!Object.keys(answers).length) return res.status(400).json({ error: 'Please answer at least one question.' });
  const row = { at: new Date().toISOString(), soundscape: validId(String(req.body.soundscape || '')) ? req.body.soundscape : null, ...answers };
  fs.appendFile(FEEDBACK, JSON.stringify(row) + '\n', (err) => {
    if (err) { console.error('feedback save failed:', err.message); return res.status(500).json({ error: 'Sorry, that didn’t save. Please try again.' }); }
    res.json({ ok: true });
  });
});

function readFeedback() {
  try { return fs.readFileSync(FEEDBACK, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; }
}
function feedbackAllowed(req, res) {
  const key = process.env.FEEDBACK_KEY;
  if (!key) { res.status(403).type('text').send('Set FEEDBACK_KEY on the server to see feedback.'); return false; }
  const given = String(req.query.key || '');
  const ok = given.length === key.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(key));
  if (!ok) { res.status(403).type('text').send('Wrong or missing key. Open /feedback?key=YOUR_FEEDBACK_KEY'); return false; }
  return true;
}

app.get('/feedback.csv', (req, res) => {
  if (!feedbackAllowed(req, res)) return;
  const rows = readFeedback();
  const cols = ['at', 'soundscape', ...survey.QUESTIONS.map((q) => q.id)];
  const cell = (v) => { const s = Array.isArray(v) ? v.join('; ') : v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  res.attachment('little-echoes-feedback.csv').type('text/csv').send([cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\n'));
});

app.get('/feedback', (req, res) => {
  if (!feedbackAllowed(req, res)) return;
  const rows = readFeedback();
  const n = rows.length;
  const bar = (label, count, total) => {
    const pct = total ? Math.round((count / total) * 100) : 0;
    return `<div class="bar"><span class="lbl">${escapeHtml(label)}</span><span class="track"><span style="width:${pct}%"></span></span><span class="num">${count} <small>(${pct}%)</small></span></div>`;
  };
  const sections = survey.QUESTIONS.map((q) => {
    const answered = rows.filter((r) => r[q.id] != null);
    let body = '';
    if (q.type === 'stars') {
      const avg = answered.length ? (answered.reduce((s, r) => s + r[q.id], 0) / answered.length).toFixed(1) : '–';
      body = `<p class="big">${avg} <small>out of 5</small></p>` + [5, 4, 3, 2, 1].map((s) => bar('★'.repeat(s), answered.filter((r) => r[q.id] === s).length, answered.length)).join('');
    } else if (q.type === 'one' || q.type === 'many') {
      const counts = q.options.map((o) => [o, answered.filter((r) => (q.type === 'many' ? r[q.id].includes(o) : r[q.id] === o)).length]);
      if (q.type === 'many') counts.sort((a, b) => b[1] - a[1]);
      body = counts.map(([o, c]) => bar(o, c, answered.length)).join('');
    } else {
      body = answered.length ? `<ul>${answered.slice().reverse().map((r) => `<li>${escapeHtml(r[q.id])}</li>`).join('')}</ul>` : '<p class="muted">Nothing yet.</p>';
    }
    return `<section><h2>${escapeHtml(q.q)}</h2><p class="muted">${answered.length} answered${q.type === 'many' ? ' · people could tick more than one' : ''}</p>${body}</section>`;
  }).join('');
  res.type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Little Echoes · Feedback</title>
<link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,600&family=Nunito:wght@400;700&display=swap" rel="stylesheet">
<style>
body{margin:0;background:#fbf6ef;color:#2f2540;font-family:Nunito,system-ui,sans-serif;line-height:1.5}
main{max-width:760px;margin:0 auto;padding:28px 16px 60px}
h1,h2{font-family:Fraunces,Georgia,serif;font-weight:600;margin:0}
h1{font-size:2rem}h2{font-size:1.2rem}
.muted{color:#6f6680;margin:4px 0 12px}
section{background:#fff;border-radius:18px;padding:20px;margin:16px 0;box-shadow:0 1px 2px rgba(47,37,64,.06),0 8px 24px rgba(47,37,64,.06)}
.bar{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr) auto;gap:10px;align-items:center;margin:8px 0;font-size:.95rem}
.track{height:12px;background:#efe7f7;border-radius:999px;overflow:hidden}.track span{display:block;height:100%;background:#7a5ea8;border-radius:999px}
.num{font-weight:700;white-space:nowrap}small{color:#6f6680;font-weight:400}
.big{font-size:2rem;font-weight:700;margin:0 0 6px}
ul{padding-left:20px}li{margin:6px 0}
a.btn{display:inline-block;background:#7a5ea8;color:#fff;padding:10px 18px;border-radius:999px;text-decoration:none;font-weight:700}
@media(max-width:520px){.bar{grid-template-columns:1fr auto}.track{grid-column:1/-1;grid-row:2}}
</style></head><body><main>
<h1>Feedback</h1><p class="muted">${n} response${n === 1 ? '' : 's'} so far.</p>
<a class="btn" href="/feedback.csv?key=${encodeURIComponent(req.query.key)}">Download as a spreadsheet (CSV)</a>
${sections}
</main></body></html>`);
});

// ---------- player page (server-filled so link previews show the title) ----------
const playerTemplate = fs.readFileSync(path.join(PUBLIC, 'player.html'), 'utf8');
app.get('/photo/:file', (req, res) => {
  const meta = readMeta(req.params.file.replace(/\.jpg$/, ''));
  if (!meta || !meta.photo) return res.status(404).send('Not found');
  res.sendFile(path.join(STORE, meta.id, 'photo.jpg'), { headers: { 'Cache-Control': 'public, max-age=31536000, immutable' } });
});

app.get('/s/:id', (req, res) => {
  const meta = readMeta(req.params.id);
  if (!meta) return res.status(404).sendFile(path.join(PUBLIC, '404.html'));
  const theme = THEMES.find((t) => t.id === meta.theme) || THEMES[0];
  const layerNames = (meta.layers || [{ id: meta.theme }]).map((l) => (THEMES.find((t) => t.id === l.id) || theme).name).join(' · ');
  const html = playerTemplate
    .replaceAll('{{TITLE}}', escapeHtml(meta.title))
    .replaceAll('{{THEME_NAME}}', escapeHtml(layerNames))
    .replaceAll('{{C1}}', theme.colors[0])
    .replaceAll('{{C2}}', theme.colors[1])
    .replaceAll('{{BODY_CLASS}}', meta.photo ? 'has-photo' : '')
    .replaceAll('{{PHOTO_URL}}', meta.photo ? `/photo/${meta.id}.jpg` : '')
    .replaceAll('{{OG_IMAGE}}', meta.photo ? `<meta property="og:image" content="${escapeHtml(`${baseUrl(req)}/photo/${meta.id}.jpg`)}">` : '')
    .replaceAll('{{DATA}}', escapeHtml(JSON.stringify({ ...meta, themeName: layerNames, colors: theme.colors, audioUrl: `/media/${meta.id}.mp3`, downloadUrl: `/media/${meta.id}.mp3?download=1` })));
  res.type('html').send(html);
});

app.use(express.static(PUBLIC, { extensions: ['html'] }));

app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError || err.message) {
    const msg = err.code === 'LIMIT_FILE_SIZE' ? 'Each clip must be under 250 MB. Try trimming the video first.' : err.code === 'LIMIT_FILE_COUNT' ? 'Too many clips.' : err.message;
    return res.status(400).json({ error: msg });
  }
  next(err);
});

const PORT = Number(process.env.PORT || 3000);
app.listen(PORT, () => console.log(`Soundscape app running at http://localhost:${PORT}`));
