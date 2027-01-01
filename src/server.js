const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const { THEMES, MOMENTS, COMBOS, TIERS, MAX_CLIP_SECONDS } = require('./themes');
const { mix } = require('./mixer');
const { execFile } = require('child_process');
const ffmpegPath = require('./ffmpeg-path');
const survey = require('./survey');
const { plusCodeOk } = require('./plus-code');
const makeAccounts = require('./accounts');
const makeFolders = require('./folders');
const { makeCover } = require('./cover');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const DATA = process.env.DATA_DIR || path.join(ROOT, 'data');
const STORE = path.join(DATA, 'soundscapes');
const UPLOADS = path.join(DATA, 'uploads');
const WORK = path.join(DATA, 'work');
[STORE, UPLOADS, WORK].forEach((d) => fs.mkdirSync(d, { recursive: true }));
const acct = makeAccounts(DATA);
const folders = makeFolders(DATA);
const APP_NAME = 'Little HumBub’s'; // used by the folder page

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

// Photos, videos and MP3s are cached for good, so their addresses change with the photo.
// They change with COVER_V too, because the cover art is inside the MP3 and the video.
const ver = (meta) => `?v=${COVER_V}.${meta.look || 0}`;
// The music whose picture (public/music-art) stands in while there's no photo.
const MUSIC_ART = new Set(THEMES.filter((t) => t.kind === 'music' && fs.existsSync(path.join(PUBLIC, 'music-art', `${t.id}-tall.jpg`))).map((t) => t.id));
const artOf = (meta) => (meta.photo ? null : ((meta.layers || []).find((l) => MUSIC_ART.has(l.id)) || {}).id || null);
// What browsers get to see of a soundscape. Never the edit key: anyone with the
// share link can load this, and only the maker may change the photo.
function forClient(req, meta) {
  const { editKey, ...rest } = meta;
  const v = ver(meta);
  return {
    ...rest,
    listenUrl: `${baseUrl(req)}/s/${meta.id}`,
    audioUrl: `/media/${meta.id}.mp3${v}`,
    downloadUrl: `/media/${meta.id}.mp3?download=1${v.replace('?', '&')}`,
    videoUrl: `/video/${meta.id}.mp4${v}`,
    videoDownloadUrl: `/video/${meta.id}.mp4?download=1${v.replace('?', '&')}`,
    art: artOf(meta),
    photoUrl: meta.photo ? `/photo/${meta.id}.jpg${v}` : null,
  };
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
  limits: { fileSize: 250 * 1024 * 1024, files: TIERS.plus.maxClips + 2 }, // videos can be big if the browser couldn't extract the sound
  fileFilter: (req, file, cb) => {
    if (file.fieldname === 'bgvideo') {
      const vid = /^video\//.test(file.mimetype) || /\.(mov|mp4|m4v|webm)$/i.test(file.originalname);
      return cb(vid ? null : new Error('The background needs to be a photo or video.'), vid);
    }
    if (file.fieldname === 'photo') {
      const img = /^image\//.test(file.mimetype);
      return cb(img ? null : new Error('The photo needs to be an image file.'), img);
    }
    const ok = /^(audio|video)\//.test(file.mimetype) || /\.(m4a|mp3|wav|aac|ogg|opus|webm|mp4|mov|caf|amr|3gp|flac)$/i.test(file.originalname);
    cb(ok ? null : new Error(`"${file.originalname}" doesn't look like an audio or video file.`), ok);
  },
});

// ---------- API ----------
// tester unlock: the app checks a code here and keeps it on the device
app.post('/api/unlock', express.json({ limit: '1kb' }), (req, res) => {
  if (plusCodeOk(req.body && req.body.code)) return res.json({ ok: true });
  setTimeout(() => res.status(400).json({ error: 'That code didn\'t work. Check it and try again.' }), 400); // slow down guessing
});

app.get('/api/config', (req, res) => {
  const examplesFile = path.join(PUBLIC, 'examples', 'examples.json');
  let examples = [];
  try { examples = JSON.parse(fs.readFileSync(examplesFile, 'utf8')); } catch {}
  res.json({ themes: THEMES, moments: MOMENTS, combos: COMBOS, tiers: TIERS, maxClipSeconds: MAX_CLIP_SECONDS, examples });
});

app.post('/api/soundscapes', upload.fields([{ name: 'clips', maxCount: TIERS.plus.maxClips }, { name: 'photo', maxCount: 1 }, { name: 'bgvideo', maxCount: 1 }]), async (req, res) => {
  const files = (req.files && req.files.clips) || [];
  const photoFile = req.files && req.files.photo && req.files.photo[0];
  const bgFile = req.files && req.files.bgvideo && req.files.bgvideo[0];
  const cleanup = () => [...files, ...(photoFile ? [photoFile] : []), ...(bgFile ? [bgFile] : [])].forEach((f) => fs.rm(f.path, { force: true }, () => {}));
  try {
    // Plus only with the tester code (no payments yet); checked here, not trusted from the browser
    const tierName = plusCodeOk(req.body.plusCode) ? 'plus' : 'free';
    const tier = TIERS[tierName];
    // 'auto' = as long as the recordings, plus a few seconds either side
    const auto = req.body.minutes === 'auto';
    const minutes = auto ? 0 : Number(req.body.minutes);
    const title = String(req.body.title || '').trim().slice(0, 80) || 'Our soundscape';
    const parse = (v, d) => { try { return JSON.parse(v); } catch { return d; } };

    // layers: [{id, volume}] (older clients send a single `theme`)
    let layers = parse(req.body.layers, null) || (req.body.theme ? [{ id: req.body.theme, volume: 0.8 }] : []);
    if (!Array.isArray(layers)) layers = [];
    layers = layers.slice(0, 4).map((l) => ({ theme: THEMES.find((t) => t.id === l.id), volume: Math.max(0.05, Math.min(1, Number(l.volume) || 0.8)) }));
    if (!layers.length || layers.some((l) => !l.theme)) throw new Error('Please choose at least one sound.');
    if (new Set(layers.map((l) => l.theme.id)).size !== layers.length) throw new Error('Each sound can only be used once.');
    if (layers.filter((l) => l.theme.kind === 'music').length > 1) throw new Error('Choose one piece of music. You can add background sounds alongside it.');
    // the limit is on background sounds; one piece of music comes on top
    if (layers.filter((l) => l.theme.kind !== 'music').length > tier.maxLayers) throw new Error(`You can use up to ${tier.maxLayers} background sounds${tierName === 'free' ? ' on the free plan' : ''}, plus one piece of music.`);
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

    if (momentSets.length && tierName !== 'plus') throw new Error('Little moments are part of Plus.');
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
    // optional photo, or silent background video whose first frame doubles as the photo
    let photo = false, bgVideo = false;
    if (photoFile) photo = await savePhoto(photoFile.path, path.join(dir, 'photo.jpg'));
    if (bgFile && !photo) {
      await saveBgVideo(bgFile.path, path.join(dir, 'bg.mp4'));
      bgVideo = true;
      photo = await savePhoto(path.join(dir, 'bg.mp4'), path.join(dir, 'photo.jpg'));
    }
    const meta = {
      photo, bgVideo, look: 0,
      editKey: newId(), // only the device that made it gets this; it lets them change the photo later
      id, title, theme: layers[0].theme.id, layers: layers.map((l) => ({ id: l.theme.id, volume: l.volume })), bedLevel, moments: momentSets.map((m) => m.id),
      minutes: auto ? 'auto' : minutes, seconds: timeline.total, clips: files.length, tier: tierName, preview: req.body.preview === '1', createdAt: new Date().toISOString(), mixMs: Date.now() - started, timeline,
    };
    // made while signed out: it can be heard here, but downloading and the share
    // link wait until the maker signs in (see claim below)
    const maker = acct.currentUser(req);
    if (maker) { meta.owner = maker.id; if (!meta.preview) acct.addSoundscape(maker, id); } else meta.needsOwner = true;
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2));
    await ensureCover(meta).catch((e) => console.error('cover failed', id, e.message));
    dropPreview(req.body.replaces);
    res.json({ ...forClient(req, meta), editKey: meta.editKey });
  } catch (e) {
    console.error('mix failed:', e.message);
    logProblem({ where: 'server-mix', msg: e.message.slice(0, 500), detail: e.detail, clips: files.map((f) => ({ type: f.mimetype, size: f.size, name: path.extname(f.originalname) })) });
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
  if (title && title !== meta.title) {
    meta.title = title;
    meta.cover = false; // the name is on the cover art and the video
    fs.rmSync(path.join(STORE, meta.id, reelName(meta)), { force: true });
  }
  const maker = acct.currentUser(req);
  if (maker && (!meta.owner || meta.owner === maker.id)) { meta.owner = maker.id; delete meta.needsOwner; acct.addSoundscape(maker, meta.id); }
  fs.writeFileSync(path.join(STORE, meta.id, 'meta.json'), JSON.stringify(meta, null, 2));
  ensureCover(meta).catch((e) => console.error('cover failed', meta.id, e.message));
  res.json(forClient(req, meta));
});

app.get('/api/soundscapes/:id', (req, res) => {
  const meta = readMeta(req.params.id);
  if (!meta) return res.status(404).json({ error: 'Not found' });
  res.json(forClient(req, meta));
});

// ---------- photo or video behind a soundscape ----------
// Re-encoded at a sensible size, which strips anything odd and location data.
// Also takes the first frame of a video. Resolves to whether it worked.
function savePhoto(from, to) {
  return new Promise((resolve) => execFile(ffmpegPath, ['-y', '-loglevel', 'error', '-i', from, '-frames:v', '1', '-vf', "scale='min(1600,iw)':-2", '-q:v', '4', '-map_metadata', '-1', to], (err) => resolve(!err)));
}
// First 20 s, phone-shaped 720x1280, no sound, one thread (small server).
async function saveBgVideo(from, to) {
  const ok = await queue(() => new Promise((resolve) => execFile(ffmpegPath, ['-y', '-loglevel', 'error', '-threads', '1', '-i', from, '-t', '20', '-an', '-sn', '-map_metadata', '-1',
    '-filter_threads', '1', '-vf', 'scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,setsar=1,fps=30,format=yuv420p',
    '-threads', '1', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-g', '60', '-rc-lookahead', '10', '-movflags', '+faststart', to], (err) => resolve(!err))));
  if (!ok) {
    fs.rmSync(to, { force: true });
    throw new Error('Invalid data: background video');
  }
}

// Add, change or remove the photo or video of a finished soundscape. The link
// stays the same; the MP3 cover and the share video are remade to match.
function ownerOnly(req, res, next) {
  const meta = readMeta(req.params.id);
  if (!meta) return res.status(404).json({ error: 'That soundscape could not be found.' });
  const sha = (v) => crypto.createHash('sha256').update(String(v || '')).digest();
  if (!meta.editKey || !crypto.timingSafeEqual(sha(req.get('x-edit-key')), sha(meta.editKey))) {
    return res.status(403).json({ error: 'Only the device that made this soundscape can change its photo.' });
  }
  next();
}
app.post('/api/soundscapes/:id/look', ownerOnly, upload.fields([{ name: 'photo', maxCount: 1 }, { name: 'bgvideo', maxCount: 1 }]), async (req, res) => {
  const id = req.params.id, dir = path.join(STORE, id);
  const photoFile = req.files && req.files.photo && req.files.photo[0];
  const bgFile = req.files && req.files.bgvideo && req.files.bgvideo[0];
  const tmp = path.join(dir, `look-${newId()}`), newPhoto = `${tmp}.jpg`, newVideo = `${tmp}.mp4`;
  try {
    if (!photoFile && !bgFile && !(req.body && req.body.remove === '1')) throw new Error('Choose a photo or video first.');
    if (bgFile) await saveBgVideo(bgFile.path, newVideo);
    if ((photoFile || bgFile) && !(await savePhoto(bgFile ? newVideo : photoFile.path, newPhoto))) throw new Error('Invalid data: photo');
    // let a cover or video that's being made with the old photo finish, so it can't land after the swap
    while (coverJobs.has(id) || videoJobs.has(id)) await Promise.allSettled([coverJobs.get(id), videoJobs.get(id)]);
    const meta = readMeta(id);
    if (!meta) throw new Error('That soundscape could not be found.');
    for (const [made, name] of [[newPhoto, 'photo.jpg'], [newVideo, 'bg.mp4']]) {
      if (fs.existsSync(made)) fs.renameSync(made, path.join(dir, name));
      else fs.rmSync(path.join(dir, name), { force: true });
    }
    meta.photo = !!(photoFile || bgFile);
    meta.bgVideo = !!bgFile;
    meta.look = (meta.look || 0) + 1;
    meta.cover = false;
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2));
    await ensureCover(meta).catch((e) => console.error('cover failed', id, e.message));
    res.json(forClient(req, meta));
  } catch (e) {
    console.error('photo change failed:', id, e.message);
    logProblem({ where: 'server-look', msg: e.message.slice(0, 500) });
    const unread = /Invalid data|could not find codec|does not contain any stream|moov atom/i.test(e.message);
    res.status(400).json({ error: unread ? "We couldn't read that file. Try a JPEG or PNG photo, or an MP4 video." : e.message.split('\n')[0].slice(0, 200) });
  } finally {
    [newPhoto, newVideo, photoFile && photoFile.path, bgFile && bgFile.path].filter(Boolean).forEach((f) => fs.rm(f, { force: true }, () => {}));
  }
});

// Cover art inside the MP3 (what music apps, Files and chats show): their photo,
// squared, or the picture for their music, or the Little HumBub’s cover. Older soundscapes get it on first request.
const COVER_V = 7; // bump when the cover design changes: MP3 art and share videos are remade
const coverJobs = new Map();
function ensureCover(meta) {
  if (meta.cover === COVER_V) return Promise.resolve();
  if (coverJobs.has(meta.id)) return coverJobs.get(meta.id);
  const dir = path.join(STORE, meta.id);
  const job = (async () => {
    const mp3 = path.join(dir, 'soundscape.mp3'), tmp = path.join(dir, 'cover-tmp.mp3'), sq = path.join(dir, 'cover.jpg');
    const photo = meta.photo && fs.existsSync(path.join(dir, 'photo.jpg'));
    if (photo) await ff(['-threads', '1', '-i', path.join(dir, 'photo.jpg'), '-frames:v', '1', '-vf', "crop='min(iw,ih)':'min(iw,ih)',scale=800:800", '-q:v', '4', sq]);
    else if (artOf(meta)) fs.copyFileSync(path.join(PUBLIC, 'music-art', `${artOf(meta)}-square.jpg`), sq);
    else await makeCover('square', meta.title, sq);
    await ff(['-i', mp3, '-i', sq, '-map', '0:a', '-map', '1:v', '-c', 'copy', '-disposition:v', 'attached_pic', '-id3v2_version', '3',
      '-metadata', `title=${meta.title || 'Little HumBub’s'}`, '-metadata', 'artist=Little HumBub’s', '-metadata', 'album=Little HumBub’s',
      '-metadata:s:v', 'title=Album cover', '-metadata:s:v', 'comment=Cover (front)', tmp]);
    fs.renameSync(tmp, mp3);
    fs.rmSync(sq, { force: true });
    const fresh = readMeta(meta.id) || meta;
    fresh.cover = COVER_V; meta.cover = COVER_V;
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(fresh, null, 2));
  })().finally(() => coverJobs.delete(meta.id));
  coverJobs.set(meta.id, job);
  return job;
}

app.get('/media/:file', async (req, res) => {
  const id = req.params.file.replace(/\.mp3$/, '');
  const meta = readMeta(id);
  if (!meta) return res.status(404).send('Not found');
  await ensureCover(meta).catch((e) => console.error('cover failed', id, e.message));
  const file = path.join(STORE, id, 'soundscape.mp3');
  if ('download' in req.query && !shareable(meta)) return res.status(403).send('Sign in to Little HumBub’s to download this.');
  if ('download' in req.query) res.attachment(`${slug(meta.title)}.mp3`);
  res.sendFile(file, { headers: { 'Cache-Control': 'public, max-age=31536000, immutable' } }); // supports range requests for seeking
});

// ---------- vertical video for Instagram Reels / TikTok ----------
// A 720x1280 (9:16) MP4: their photo (or the theme colours) with the soundscape as
// the sound. We encode two seconds of picture once and loop it without
// re-encoding, so even a 3 minute video takes a few seconds on a small server.
const ff = (args) => new Promise((resolve, reject) => execFile(ffmpegPath, ['-y', '-loglevel', 'error', ...args], (err, so, se) => (err ? reject(new Error(se || err.message)) : resolve())));
const videoJobs = new Map();
const reelName = (meta) => `reel-${COVER_V}${meta.look ? `-${meta.look}` : ''}.mp4`;
function makeVideo(meta) {
  const dir = path.join(STORE, meta.id);
  const out = path.join(dir, reelName(meta));
  if (fs.existsSync(out)) return Promise.resolve(out);
  for (const f of fs.readdirSync(dir)) if (/^(video|reel)(-\d+)*\.mp4$/.test(f)) fs.rmSync(path.join(dir, f), { force: true }); // older designs and photos
  if (videoJobs.has(meta.id)) return videoJobs.get(meta.id);
  const job = queue(async () => {
    const seg = path.join(dir, 'video-seg.mp4'), tmp = path.join(dir, 'video-tmp.mp4'), still = path.join(dir, 'video-still.png');
    // 720x1280 and one thread keeps memory under ~100 MB on a small server
    // (1080p with default threads used ~370 MB and knocked the site over).
    const W = 720, H = 1280, one = ['-threads', '1'];
    const picture = meta.photo
      ? ['-i', path.join(dir, 'photo.jpg'), '-vf', `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}`]
      : ['-i', await makeCover(artOf(meta) ? 'art' : 'vertical', meta.title, path.join(dir, 'cover-v.jpg'), artOf(meta))]; // the music's picture with their name
    const bg = path.join(dir, 'bg.mp4');
    if (meta.bgVideo && fs.existsSync(bg)) {
      fs.copyFileSync(bg, seg); // their own video loops under the soundscape
    } else {
      await ff([...one, ...picture, '-frames:v', '1', still]);
      await ff([...one, '-loop', '1', '-framerate', '30', '-i', still, '-filter_threads', '1', '-vf', 'format=yuv420p', '-t', '2', ...one, '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'stillimage', '-crf', '23', '-g', '60', '-rc-lookahead', '5', '-an', seg]);
      fs.rmSync(still, { force: true });
      fs.rmSync(path.join(dir, 'cover-v.jpg'), { force: true });
    }
    const secs = Number(meta.seconds) || 60;
    await ff(['-threads', '1', '-stream_loop', '-1', '-i', seg, '-i', path.join(dir, 'soundscape.mp3'), '-map', '0:v', '-map', '1:a', '-t', String(secs), '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', tmp]);
    fs.rmSync(seg, { force: true });
    fs.renameSync(tmp, out);
    return out;
  }).finally(() => videoJobs.delete(meta.id));
  videoJobs.set(meta.id, job);
  return job;
}
app.get('/video/:file', async (req, res) => {
  const meta = readMeta(req.params.file.replace(/\.mp4$/, ''));
  if (!meta) return res.status(404).send('Not found');
  try {
    if ('download' in req.query && !shareable(meta)) return res.status(403).send('Sign in to Little HumBub’s to download this.');
    const file = await makeVideo(meta);
    if ('download' in req.query) res.attachment(`${slug(meta.title)}.mp4`);
    res.sendFile(file, { headers: { 'Cache-Control': 'public, max-age=31536000, immutable' } });
  } catch (e) {
    console.error('video failed', meta.id, e.message);
    res.status(500).send('Video could not be made.');
  }
});

// ---------- feedback survey ----------
const FEEDBACK = path.join(DATA, 'feedback.jsonl');
app.get('/api/survey', (req, res) => res.json({ questions: survey.QUESTIONS }));
app.post('/api/feedback', express.json({ limit: '20kb' }), (req, res) => {
  const answers = survey.clean(req.body);
  if (!Object.keys(answers).some((k) => k !== 'name')) return res.status(400).json({ error: 'Pick at least one answer.' });
  fs.appendFileSync(FEEDBACK, JSON.stringify({ at: new Date().toISOString(), ...answers }) + '\n');
  res.json({ ok: true });
});
function feedbackKeyOk(key) {
  const sha = (v) => crypto.createHash('sha256').update(String(v || '')).digest();
  const want = process.env.FEEDBACK_KEY ? sha(process.env.FEEDBACK_KEY) : Buffer.from(survey.PASS_SHA256, 'hex');
  return crypto.timingSafeEqual(sha(key), want);
}
function readFeedback() {
  try { return fs.readFileSync(FEEDBACK, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; }
}
// ---------- problem log (so tester issues can be looked into without server logs) ----------
const PROBLEMS = path.join(DATA, 'problems.jsonl');
function logProblem(p) {
  try {
    if (fs.existsSync(PROBLEMS) && fs.statSync(PROBLEMS).size > 2 * 1024 * 1024) fs.renameSync(PROBLEMS, PROBLEMS + '.old');
    fs.appendFileSync(PROBLEMS, JSON.stringify({ at: new Date().toISOString(), ...p }) + '\n');
  } catch {}
}
app.post('/api/problem', express.json({ limit: '8kb' }), (req, res) => {
  const b = req.body || {};
  const str = (v, n) => String(v ?? '').slice(0, n);
  logProblem({ where: str(b.where, 40), msg: str(b.msg, 500), ua: str(req.get('user-agent'), 200), clip: b.clip && typeof b.clip === 'object' ? { type: str(b.clip.type, 60), size: Number(b.clip.size) || 0, dur: Number(b.clip.dur) || 0, how: str(b.clip.how, 20) } : undefined });
  res.json({ ok: true });
});
app.get('/feedback/problems', (req, res) => {
  if (!feedbackKeyOk(req.query.key)) return res.status(403).send('Wrong or missing key.');
  let lines = [];
  try { lines = fs.readFileSync(PROBLEMS, 'utf8').trim().split('\n').slice(-200).reverse(); } catch {}
  res.type('text/plain').send(lines.length ? lines.join('\n') : 'No problems logged yet.');
});

app.get('/feedback/results.csv', (req, res) => {
  if (!feedbackKeyOk(req.query.key)) return res.status(403).send('Wrong or missing key.');
  const cols = ['at', ...survey.QUESTIONS.map((q) => q.id)];
  const cell = (v) => `"${String(Array.isArray(v) ? v.join('; ') : v ?? '').replace(/"/g, '""')}"`;
  const rows = [cols.join(','), ...readFeedback().map((r) => cols.map((c) => cell(r[c])).join(','))];
  res.attachment('little-humbubs-feedback.csv').type('text/csv').send(rows.join('\n'));
});
app.get('/feedback/results', (req, res) => {
  if (!feedbackKeyOk(req.query.key)) return res.status(403).send('Wrong or missing key.');
  const all = readFeedback();
  const n = all.length;
  const who = (r) => escapeHtml(r.name || 'No name');
  const summary = (r) => survey.QUESTIONS.filter((q) => q.type !== 'name' && q.type !== 'text' && r[q.id])
    .map((q) => escapeHtml(Array.isArray(r[q.id]) ? r[q.id].join(', ') : r[q.id])).join(' · ');
  const people = `<section><h2>Who sent feedback <span>${n}</span></h2>${all.slice().reverse().map((r) => `<div class="person"><b>${who(r)}</b> <small>${r.at.slice(0, 10)}</small><div class="sub">${summary(r)}</div></div>`).join('') || '<p class="none">None yet.</p>'}</section>`;
  const blocks = people + survey.QUESTIONS.filter((q) => q.type !== 'name').map((q) => {
    if (q.type === 'text') {
      const notes = all.filter((r) => r[q.id]).reverse();
      return `<section><h2>Comments <span>${notes.length}</span></h2>${notes.map((r) => `<blockquote>${escapeHtml(r[q.id])}<small>${who(r)} · ${r.at.slice(0, 10)}</small></blockquote>`).join('') || '<p class="none">None yet.</p>'}</section>`;
    }
    const answered = all.filter((r) => r[q.id]).length;
    const counts = q.options.map((o) => [o, all.filter((r) => (q.type === 'many' ? (r[q.id] || []).includes(o) : r[q.id] === o)).length]);
    if (q.type === 'many') counts.sort((a, b) => b[1] - a[1]);
    const rows = counts.map(([o, c]) => {
      const pct = answered ? Math.round((c / answered) * 100) : 0;
      return `<div class="row"><div class="lbl">${escapeHtml(o)}</div><div class="bar"><i style="width:${pct}%"></i></div><div class="num">${c} <span>${pct}%</span></div></div>`;
    }).join('');
    return `<section><h2>${escapeHtml(q.text)} <span>${answered} answered</span></h2>${rows}</section>`;
  }).join('');
  const key = encodeURIComponent(req.query.key);
  res.type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Feedback results</title>
<style>:root{--bg:#faf6f1;--card:#fff;--ink:#2a2433;--muted:#7a7085;--line:#ece4da;--bar:#e9a77c}@media (prefers-color-scheme:dark){:root{--bg:#1b1724;--card:#262033;--ink:#f1ecf6;--muted:#a69db3;--line:#3a3348;--bar:#d98f62}}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.45 system-ui,sans-serif}main{max-width:720px;margin:0 auto;padding:24px 16px 60px}h1{margin:0 0 4px}.top{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:18px}a{color:inherit}
section{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:16px;margin:12px 0}h2{font-size:1rem;margin:0 0 10px}h2 span,.num span,small,.none,.sub{color:var(--muted);font-weight:400;font-size:.85rem}
.row{display:grid;grid-template-columns:minmax(0,1.3fr) minmax(0,1fr) 70px;gap:10px;align-items:center;margin:6px 0}.bar{background:var(--line);border-radius:6px;height:10px;overflow:hidden}.bar i{display:block;height:100%;background:var(--bar)}.num{text-align:right;font-variant-numeric:tabular-nums}
blockquote{margin:8px 0;padding:8px 12px;border-left:3px solid var(--bar);white-space:pre-wrap}blockquote small{display:block;margin-top:4px}.person{padding:8px 0;border-top:1px solid var(--line)}.person:first-of-type{border-top:0}.person small{display:inline}@media(max-width:480px){.row{grid-template-columns:1fr 70px}.bar{grid-column:1/-1;order:3}}</style></head>
<body><main><div class="top"><div><h1>Feedback results</h1><div class="sub">${n} response${n === 1 ? '' : 's'}${n ? ` · latest ${all[n - 1].at.slice(0, 10)}` : ''}</div></div><a href="/feedback/results.csv?key=${key}">Download CSV</a></div>${blocks}</main></body></html>`);
});

// ---------- accounts: sign in only to download or share ----------
// Older soundscapes (before sign-in existed) and claimed ones can be shared.
const shareable = (meta) => !meta.needsOwner || !!meta.owner;
const me = (u) => (u ? { email: u.email, marketing: u.marketing, verified: u.verified, made: u.soundscapes.length } : null);
const writeMeta = (meta) => fs.writeFileSync(path.join(STORE, meta.id, 'meta.json'), JSON.stringify(meta, null, 2));
// give the signed-in person any unclaimed soundscapes this device made
function claim(u, ids) {
  for (const id of [].concat(ids || []).slice(0, 100)) {
    const meta = readMeta(String(id));
    if (!meta || meta.preview || (meta.owner && meta.owner !== u.id)) continue;
    if (!meta.owner) { meta.owner = u.id; delete meta.needsOwner; writeMeta(meta); }
    acct.addSoundscape(u, meta.id);
  }
}
const json = express.json({ limit: '4kb' });
app.get('/api/me', (req, res) => res.json({ user: me(acct.currentUser(req)), google: process.env.GOOGLE_CLIENT_ID || null, folders: foldersOn() }));

app.post('/api/signin/start', json, async (req, res) => {
  const b = req.body || {};
  const email = acct.cleanEmail(b.email);
  if (!acct.emailOk(email)) return res.status(400).json({ error: 'Please check your email address.' });
  if (b.privacy !== true) return res.status(400).json({ error: 'Please agree to the privacy policy to continue.' });
  const marketing = b.marketing === true;
  if (!acct.emailReady()) {
    // no email service set up yet: sign in straight away, marked as unverified
    const u = acct.upsertUser(email, { marketing, via: 'email (unverified)' });
    acct.startSession(res, u);
    claim(u, b.claim);
    return res.json({ user: me(u) });
  }
  if (acct.limited(`e:${email}`, 5, 3600e3) || acct.limited(`i:${req.ip}`, 20, 3600e3)) return res.status(429).json({ error: 'Too many codes asked for. Please wait a little and try again.' });
  const { code, link } = acct.newChallenge(email, marketing);
  try {
    await acct.sendSignInEmail(email, code, `${baseUrl(req)}/signin?e=${encodeURIComponent(email)}&t=${link}`);
    res.json({ sent: true });
  } catch (e) {
    logProblem({ where: 'signin-email', msg: e.message.slice(0, 300) });
    res.status(502).json({ error: 'We couldn\'t send the email just now. Please try again in a minute.' });
  }
});
app.post('/api/signin/code', json, (req, res) => {
  const b = req.body || {};
  const email = acct.cleanEmail(b.email);
  const r = acct.checkCode(email, b.code);
  if (r.error) return setTimeout(() => res.status(400).json({ error: r.error }), 300);
  const u = acct.upsertUser(email, { marketing: r.marketing, via: 'email', verified: true });
  acct.startSession(res, u, true);
  claim(u, b.claim);
  res.json({ user: me(u) });
});
// the link in the email: signs in whichever browser opens it, then back to the app
app.get('/signin', (req, res) => {
  const email = acct.cleanEmail(req.query.e);
  const r = acct.checkLink(email, String(req.query.t || ''));
  if (!r) return res.redirect('/?signin=expired');
  const u = acct.upsertUser(email, { marketing: r.marketing, via: 'email', verified: true });
  acct.startSession(res, u, true);
  res.redirect('/?signin=ok');
});
app.post('/api/signin/google', json, async (req, res) => {
  const b = req.body || {};
  if (b.privacy !== true) return res.status(400).json({ error: 'Please agree to the privacy policy to continue.' });
  const email = await acct.verifyGoogle(b.credential).catch(() => null);
  if (!email) return res.status(400).json({ error: 'Google sign-in didn\'t work. Try your email instead.' });
  const u = acct.upsertUser(email, { marketing: b.marketing === true, via: 'google', verified: true });
  acct.startSession(res, u, true);
  claim(u, b.claim);
  res.json({ user: me(u) });
});
app.post('/api/claim', json, (req, res) => {
  const u = acct.currentUser(req);
  if (!u) return res.status(401).json({ error: 'Please sign in first.' });
  claim(u, (req.body || {}).ids);
  res.json({ ok: true });
});
app.post('/api/account', json, (req, res) => {
  const u = acct.currentUser(req);
  if (!u) return res.status(401).json({ error: 'Please sign in first.' });
  const b = req.body || {};
  if (typeof b.marketing === 'boolean') acct.setMarketing(u, b.marketing);
  res.json({ user: me(u) });
});
app.post('/api/signout', (req, res) => { acct.endSession(req, res); res.json({ ok: true }); });
// delete account: removes the email; their soundscapes and links are removed too
app.post('/api/account/delete', (req, res) => {
  const u = acct.currentUser(req);
  if (!u) return res.status(401).json({ error: 'Please sign in first.' });
  if (!u.verified) return res.status(400).json({ error: 'Please email us to delete your account.' });
  for (const id of u.soundscapes) { const m = readMeta(id); if (m && m.owner === u.id) fs.rmSync(path.join(STORE, id), { recursive: true, force: true }); }
  folders.removeAllOf(u.id);
  acct.deleteUser(u);
  res.clearCookie('le_s', { path: '/' });
  res.json({ ok: true });
});
// a listener pressed play on a share link
app.post('/api/played/:id', (req, res) => { if (readMeta(req.params.id)) acct.bump(req.params.id, 'plays'); res.json({ ok: true }); });

// ---------- folders: several soundscapes behind one link, played like an album ----------
const foldersOn = () => acct.emailReady() || !!process.env.GOOGLE_CLIENT_ID; // needs sign-in that proves the email
const secondsOf = (m) => Number(m.seconds) || 0;
const mineMeta = (u, id) => { const m = readMeta(String(id)); return m && !m.preview && m.owner === u.id ? m : null; };
// what the maker sees: their folders, plus every soundscape they can put in one
function folderList(req, u) {
  const row = (m) => ({ id: m.id, title: m.title, photo: !!m.photo, art: artOf(m), look: m.look || 0, seconds: secondsOf(m) });
  return {
    folders: folders.ownedBy(u.id).map((f) => ({ id: f.id, name: f.name, url: `${baseUrl(req)}/f/${f.id}`, items: f.items.map((i) => mineMeta(u, i.id)).filter(Boolean).map(row) })),
    soundscapes: u.soundscapes.map((id) => mineMeta(u, id)).filter(Boolean).reverse().map(row),
  };
}
const folderRoute = (fn) => (req, res) => {
  const u = acct.provenUser(req);
  if (!u) return res.status(401).json({ error: 'Please sign in with your email to use folders.' });
  try {
    const made = fn(req, u, req.body || {});
    res.set('Cache-Control', 'no-store').json({ ...folderList(req, u), ...(made ? { id: made.id } : {}) });
  } catch (e) {
    if (!e.friendly) console.error('folder failed:', e.message);
    res.status(e.status || (e.friendly ? 400 : 500)).json({ error: e.friendly ? e.message : 'Something went wrong. Please try again.' });
  }
};
const oops = (status, msg) => Object.assign(new Error(msg), { friendly: true, status });
function myFolder(req, u) {
  const f = folders.get(req.params.id);
  if (!f || f.owner !== u.id) throw oops(404, 'That folder is no longer there.');
  return f;
}
function mustOwn(u, id) {
  claim(u, [id]); // made on this device before signing in
  if (!mineMeta(u, id)) throw oops(400, 'That soundscape can\'t be added. It may have been made with a different email.');
  return String(id);
}
app.get('/api/folders', folderRoute(() => {}));
app.post('/api/folders', json, folderRoute((req, u, b) => {
  const id = b.add ? mustOwn(u, b.add) : null;
  const f = folders.create(u.id, b.name);
  if (id) folders.add(f, id);
  return f;
}));
app.post('/api/folders/:id', json, folderRoute((req, u, b) => {
  const f = myFolder(req, u);
  if (b.name !== undefined) folders.rename(f, b.name);
  if (b.add) folders.add(f, mustOwn(u, b.add));
  if (b.remove) folders.take(f, String(b.remove));
  if (b.up) folders.moveUp(f, String(b.up), (id) => !!mineMeta(u, id));
}));
app.post('/api/folders/:id/delete', folderRoute((req, u) => folders.remove(myFolder(req, u))));

// The album page. Only names, lengths and pictures go to listeners.
const folderTemplate = fs.readFileSync(path.join(PUBLIC, 'folder.html'), 'utf8');
function folderItem(req) {
  const f = folders.get(req.params.id);
  const key = String(req.params.file).replace(/\.(mp3|jpg)$/, '');
  const item = f && f.items.find((i) => i.key === key);
  const meta = item && readMeta(item.id);
  return meta && meta.owner === f.owner ? meta : null;
}
app.get('/f/:id', (req, res) => {
  const f = folders.get(req.params.id);
  if (!f) return res.status(404).sendFile(path.join(PUBLIC, '404.html'));
  const tracks = f.items.map((i) => ({ i, m: readMeta(i.id) })).filter(({ m }) => m && m.owner === f.owner)
    .map(({ i, m }) => ({ key: i.key, title: m.title, seconds: secondsOf(m), sound: m.theme, photo: !!m.photo, art: artOf(m) }));
  const fill = { APP: APP_NAME, NAME: f.name, COUNT: `${tracks.length} recording${tracks.length === 1 ? '' : 's'}`, OG_IMAGE: `${baseUrl(req)}/og.png`, DATA: JSON.stringify({ id: f.id, name: f.name, app: APP_NAME, tracks }) };
  res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer' });
  res.type('html').send(folderTemplate.replace(/\{\{(\w+)\}\}/g, (_, k) => escapeHtml(fill[k])));
});
// checked every time, so a recording taken out of the folder stops playing
const FOLDER_CACHE = { headers: { 'Cache-Control': 'private, no-cache', 'X-Robots-Tag': 'noindex' } };
app.get('/f/:id/audio/:file', (req, res) => {
  const meta = folderItem(req);
  if (!meta) return res.status(404).send('Not found');
  res.sendFile(path.join(STORE, meta.id, 'soundscape.mp3'), FOLDER_CACHE);
});
app.get('/f/:id/photo/:file', (req, res) => {
  const meta = folderItem(req);
  if (!meta || !meta.photo) return res.status(404).send('Not found');
  res.sendFile(path.join(STORE, meta.id, 'photo.jpg'), FOLDER_CACHE);
});
app.post('/f/:id/played/:file', (req, res) => { const meta = folderItem(req); if (meta) acct.bump(meta.id, 'plays'); res.json({ ok: true }); });

// ---------- Saxon's private list of sign-ups (same key as the feedback results) ----------
function userRows() {
  return acct.allUsers().map((u) => {
    const made = u.soundscapes.filter((id) => readMeta(id));
    const st = made.map((id) => acct.statsFor(id));
    return { email: u.email, signedUp: u.createdAt, marketing: u.marketing ? 'yes' : 'no', marketingChanged: u.marketingAt || '', verified: u.verified ? 'yes' : 'no', via: u.via || '', lastSignIn: u.lastSignIn || '', soundscapes: made.length, linkOpens: st.reduce((a, s) => a + (s.opens || 0), 0), linkPlays: st.reduce((a, s) => a + (s.plays || 0), 0), ids: made };
  });
}
app.get('/admin/users.csv', (req, res) => {
  if (!feedbackKeyOk(req.query.key)) return res.status(403).send('Wrong or missing key.');
  const cols = ['email', 'signedUp', 'marketing', 'marketingChanged', 'verified', 'via', 'lastSignIn', 'soundscapes', 'linkOpens', 'linkPlays'];
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const onlyMk = 'marketing' in req.query;
  const rows = userRows().filter((r) => !onlyMk || r.marketing === 'yes');
  res.attachment(onlyMk ? 'little-humbubs-marketing-list.csv' : 'little-humbubs-users.csv').type('text/csv').send([cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\n'));
});
app.get('/admin/users', (req, res) => {
  if (!feedbackKeyOk(req.query.key)) return res.status(403).send('Wrong or missing key.');
  const rows = userRows();
  const key = encodeURIComponent(req.query.key);
  const sum = (f) => rows.reduce((a, r) => a + r[f], 0);
  const d = (s) => (s ? s.slice(0, 10) : '');
  const body = rows.map((r) => `<tr><td>${escapeHtml(r.email)}${r.verified === 'yes' ? '' : ' <span class="tag">not verified</span>'}</td><td>${d(r.signedUp)}</td><td>${r.marketing === 'yes' ? '✓' : ''}</td><td class="n">${r.soundscapes}</td><td class="n">${r.linkOpens}</td><td class="n">${r.linkPlays}</td><td>${d(r.lastSignIn)}</td></tr>`).join('');
  res.type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Sign-ups</title>
<style>:root{--bg:#faf6f1;--card:#fff;--ink:#2a2433;--muted:#7a7085;--line:#ece4da}@media (prefers-color-scheme:dark){:root{--bg:#1b1724;--card:#262033;--ink:#f1ecf6;--muted:#a69db3;--line:#3a3348}}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.45 system-ui,sans-serif}main{max-width:980px;margin:0 auto;padding:24px 16px 60px}h1{margin:0 0 4px}a{color:inherit}.top{display:flex;justify-content:space-between;align-items:flex-end;gap:12px;flex-wrap:wrap;margin-bottom:16px}.sub,.tag{color:var(--muted);font-size:.85rem}
.stats{display:flex;gap:10px;flex-wrap:wrap;margin:0 0 14px}.stats div{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:10px 14px}.stats b{display:block;font-size:1.4rem}
.wrap{overflow-x:auto;background:var(--card);border:1px solid var(--line);border-radius:16px}table{border-collapse:collapse;width:100%}th,td{padding:9px 12px;border-bottom:1px solid var(--line);text-align:left;white-space:nowrap}th{font-size:.8rem;color:var(--muted);font-weight:600}.n{text-align:right;font-variant-numeric:tabular-nums}</style></head>
<body><main><div class="top"><div><h1>Sign-ups</h1><div class="sub">People who signed in to download or share. Opens and plays count visits to their share links.</div></div><div><a href="/admin/users.csv?key=${key}">Download CSV</a> · <a href="/admin/users.csv?key=${key}&amp;marketing">Marketing list only</a></div></div>
<div class="stats"><div><b>${rows.length}</b>sign-ups</div><div><b>${rows.filter((r) => r.marketing === 'yes').length}</b>happy to get news</div><div><b>${sum('soundscapes')}</b>soundscapes</div><div><b>${sum('linkOpens')}</b>link opens</div><div><b>${sum('linkPlays')}</b>link plays</div></div>
<div class="wrap"><table><thead><tr><th>Email</th><th>Signed up</th><th>News OK</th><th class="n">Made</th><th class="n">Opens</th><th class="n">Plays</th><th>Last sign-in</th></tr></thead><tbody>${body || '<tr><td colspan="7" class="sub">No sign-ups yet.</td></tr>'}</tbody></table></div></main></body></html>`);
});

// ---------- player page (server-filled so link previews show the title) ----------
const playerTemplate = fs.readFileSync(path.join(PUBLIC, 'player.html'), 'utf8');
app.get('/bgvideo/:file', (req, res) => {
  const meta = readMeta(req.params.file.replace(/\.mp4$/, ''));
  if (!meta || !meta.bgVideo) return res.status(404).send('Not found');
  res.sendFile(path.join(STORE, meta.id, 'bg.mp4'), { headers: { 'Cache-Control': 'public, max-age=31536000, immutable' } });
});
app.get('/photo/:file', (req, res) => {
  const meta = readMeta(req.params.file.replace(/\.jpg$/, ''));
  if (!meta || !meta.photo) return res.status(404).send('Not found');
  res.sendFile(path.join(STORE, meta.id, 'photo.jpg'), { headers: { 'Cache-Control': 'public, max-age=31536000, immutable' } });
});

app.get('/s/:id', (req, res) => {
  const meta = readMeta(req.params.id);
  if (!meta) return res.status(404).sendFile(path.join(PUBLIC, '404.html'));
  // the maker's own preview (?k=<edit key>) works before they've signed in, and isn't counted
  const keySha = (v) => crypto.createHash('sha256').update(String(v || '')).digest();
  const makerPreview = !!(req.query.k && meta.editKey && crypto.timingSafeEqual(keySha(req.query.k), keySha(meta.editKey)));
  if (!shareable(meta) && !makerPreview) return res.status(403).sendFile(path.join(PUBLIC, 'not-shared.html'));
  if (!makerPreview && !/bot|crawl|spider|preview|facebookexternalhit|whatsapp|slack|discord|telegram/i.test(req.get('user-agent') || '')) acct.bump(meta.id, 'opens');
  const theme = THEMES.find((t) => t.id === meta.theme) || THEMES[0];
  const layerNames = (meta.layers || [{ id: meta.theme }]).map((l) => (THEMES.find((t) => t.id === l.id) || theme).name).join(' · ');
  const html = playerTemplate
    .replaceAll('{{TITLE}}', escapeHtml(meta.title))
    .replaceAll('{{THEME_NAME}}', escapeHtml(layerNames))
    .replaceAll('{{C1}}', theme.colors[0])
    .replaceAll('{{C2}}', theme.colors[1])
    .replaceAll('{{BODY_CLASS}}', [(meta.photo || artOf(meta)) && 'has-photo', artOf(meta) && 'has-art', meta.bgVideo && 'has-video'].filter(Boolean).join(' '))
    .replaceAll('{{BG_VIDEO}}', meta.bgVideo ? `<video class="bgvid" src="/bgvideo/${meta.id}.mp4${ver(meta)}" poster="/photo/${meta.id}.jpg${ver(meta)}" muted loop playsinline webkit-playsinline disablepictureinpicture preload="auto" aria-hidden="true"></video>` : '')
    .replaceAll('{{ART}}', artOf(meta) || '')
    .replaceAll('{{PHOTO_URL}}', meta.photo ? `/photo/${meta.id}.jpg${ver(meta)}` : '')
    .replaceAll('{{OG_IMAGE}}', `<meta property="og:image" content="${escapeHtml(meta.photo ? `${baseUrl(req)}/photo/${meta.id}.jpg${ver(meta)}` : `${baseUrl(req)}/og.png`)}"><meta name="twitter:card" content="summary_large_image">`)
    .replaceAll('{{DATA}}', escapeHtml(JSON.stringify({ ...forClient(req, meta), themeName: layerNames, colors: theme.colors })));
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
