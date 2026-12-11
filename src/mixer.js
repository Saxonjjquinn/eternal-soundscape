// Builds a soundscape with ffmpeg.
//
// Pass 1 (per clip): decode any audio/video format, cut to the chosen part,
//   trim silence at the ends, clean up rumble and hiss, even out loudness.
// Plan: lay voices out on a timeline with natural, uneven gaps. Each recording
//   is heard clearly once; longer soundscapes bring them back as softer, more
//   distant echoes (cycling through all before any repeats, never the same clip
//   twice in a row), each placed slightly left or right.
//   Small "moments" (chimes, a piano phrase…) repeat softly throughout.
// Pass 2a: render the voice track and the moments track.
// Pass 2b: loop up to three ambient layers, bring them in one at a time,
//   let each breathe slowly in volume, dip them under the voices, add the
//   voices and moments, fade in/out and level the result.

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const ffmpeg = require('./ffmpeg-path');
const { MAX_CLIP_SECONDS } = require('./themes');

const SR = 44100;

function run(args, loglevel = 'error') {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpeg, ['-hide_banner', '-loglevel', loglevel, '-y', ...args]);
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(err) : reject(new Error(err.trim() || `ffmpeg exited ${code}`))));
  });
}

// Integrated loudness (LUFS) of a file.
async function measureLufs(file) {
  const out = await run(['-i', file, '-af', 'ebur128', '-f', 'null', '-'], 'info');
  const m = out.match(/I:\s+(-?[\d.]+) LUFS\s*\n\s*Threshold/);
  return m ? Number(m[1]) : null;
}

// How loud the speech itself is: the 90th percentile of momentary loudness.
// Unlike integrated loudness this isn't fooled by room noise between words
// (phones' auto gain lifts that noise in in-app recordings, which made the
// whole recording get turned down and sound faint in the soundscape).
async function measureSpeech(file) {
  const out = await run(['-i', file, '-af', 'ebur128=framelog=verbose', '-f', 'null', '-'], 'verbose');
  const m = [...out.matchAll(/M:\s*(-?[\d.]+)/g)].map((x) => Number(x[1])).filter((v) => v > -70).sort((a, b) => a - b);
  if (m.length < 5) return measureLufs(file);
  return m[Math.floor(m.length * 0.9)];
}
const SPEECH_TARGET = -15.5; // speech peaks; an ordinary clip lands where loudnorm I=-19 put it before

// Loudest sample in dBFS (null if it can't be read).
async function peakDb(file) {
  const out = await run(['-i', file, '-af', 'volumedetect', '-f', 'null', '-'], 'info');
  const m = out.match(/max_volume:\s*(-?[\d.]+|-inf) dB/);
  return !m ? null : m[1] === '-inf' ? -Infinity : Number(m[1]);
}

// Duration of a 16-bit stereo PCM wav written by us.
const wavSeconds = (file) => (fs.statSync(file).size - 44) / (SR * 4);

async function prepareClip(input, output, from = 0, to = null) {
  const trimSilence = 'silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.2';
  const start = Math.max(0, Number(from) || 0);
  const end = to != null && Number(to) > start ? Math.min(Number(to), start + MAX_CLIP_SECONDS) : start + MAX_CLIP_SECONDS;
  const cut = (trim) => run([
    '-ss', start.toFixed(2), '-t', (end - start).toFixed(2), '-i', input, '-vn', '-ac', '2', '-ar', String(SR),
    '-af', [
      ...(trim ? [trimSilence, 'areverse', trimSilence, 'areverse'] : []), // trim both ends
      'highpass=f=90', 'lowpass=f=11000',
      'afftdn=nf=-30', // light hiss reduction for phone recordings
    ].join(','),
    '-c:a', 'pcm_s16le', '-bitexact', '-map_metadata', '-1', `${output}.raw.wav`,
  ]);
  await cut(true);
  if (wavSeconds(`${output}.raw.wav`) < 0.5) {
    // Everything fell under the trim threshold: a quiet, far-away recording.
    // Keep it untrimmed (levelling below brings it up) unless it is truly empty.
    await cut(false);
    const peak = await peakDb(`${output}.raw.wav`);
    const len = wavSeconds(`${output}.raw.wav`);
    if (len < 0.5 || peak == null || peak < -75) {
      fs.rmSync(`${output}.raw.wav`, { force: true });
      const e = new Error('One of the clips seems to be silent or too short.');
      e.detail = { len: +len.toFixed(2), peak, from: start, to: end };
      throw e;
    }
  }
  // bring the speech (not the room noise) to a steady level, then catch peaks
  const speech = await measureSpeech(`${output}.raw.wav`);
  const gain = speech == null ? 0 : Math.max(-20, Math.min(30, SPEECH_TARGET - speech));
  await run(['-i', `${output}.raw.wav`, '-af', `volume=${gain.toFixed(2)}dB,alimiter=limit=0.79:attack=3:release=60:level=disabled`,
    '-c:a', 'pcm_s16le', '-bitexact', output]);
  fs.rmSync(`${output}.raw.wav`, { force: true });
  const secs = wavSeconds(output);
  if (secs < 0.5) throw new Error('One of the clips seems to be silent or too short.');
  return secs;
}

// Find the natural pauses in a prepared clip (between words and sentences).
async function findPauses(file) {
  const out = await run(['-i', file, '-af', 'silencedetect=noise=-36dB:d=0.35', '-f', 'null', '-'], 'info');
  const starts = [...out.matchAll(/silence_start: (-?[\d.]+)/g)].map((m) => Number(m[1]));
  const ends = [...out.matchAll(/silence_end: ([\d.]+)/g)].map((m) => Number(m[1]));
  const total = wavSeconds(file);
  return starts
    .map((a, i) => [Math.max(0, a), ends[i] != null ? ends[i] : total])
    .filter(([a, b]) => a > 0.3 && b < total - 0.3 && b - a >= 0.35);
}

// Lengthen the natural pauses in a recording so it fills more of the soundscape,
// without ever cutting into words. Each pause grows by at most 4 s (so it never
// becomes an odd silence), and the recording at most doubles in length.
async function spaceClip(file, output, target) {
  const dur = wavSeconds(file);
  if (target <= dur + 0.5) return { file, dur, stretched: 0 };
  const pauses = await findPauses(file);
  if (!pauses.length) return { file, dur, stretched: 0 };
  const cap = 4;
  let want = Math.min(target - dur, dur, cap * pauses.length);
  // share the extra time, giving longer pauses (sentence breaks) a bit more
  const extra = pauses.map(() => 0);
  let open = pauses.map((_, i) => i);
  while (want > 0.05 && open.length) {
    const w = open.map((i) => Math.sqrt(pauses[i][1] - pauses[i][0]));
    const ws = w.reduce((a, b) => a + b, 0);
    let used = 0;
    open.forEach((i, k) => {
      const add = Math.min(cap - extra[i], (want * w[k]) / ws);
      extra[i] += add;
      used += add;
    });
    want -= used;
    open = open.filter((i) => extra[i] < cap - 0.01);
  }
  // cut in the middle of each pause and insert quiet there
  const cuts = pauses.map(([a, b]) => (a + b) / 2);
  const edges = [0, ...cuts, dur];
  const f = [];
  const parts = [];
  for (let k = 0; k < edges.length - 1; k++) {
    f.push(`[0:a]atrim=${edges[k].toFixed(3)}:${edges[k + 1].toFixed(3)},asetpts=PTS-STARTPTS[p${k}]`);
    parts.push(`[p${k}]`);
    if (k < cuts.length && extra[k] > 0.05) {
      f.push(`aevalsrc=0|0:s=${SR}:d=${extra[k].toFixed(3)}[z${k}]`);
      parts.push(`[z${k}]`);
    }
  }
  f.push(`${parts.join('')}concat=n=${parts.length}:v=0:a=1[out]`);
  await run(['-i', file, '-filter_complex', f.join(';'), '-map', '[out]', '-ac', '2', '-ar', String(SR), '-c:a', 'pcm_s16le', output]);
  const out = wavSeconds(output);
  return { file: output, dur: out, stretched: out - dur };
}

// How long a sound effect is actually audible (ignoring its silent tail).
const audibleCache = new Map();
async function audibleLength(file) {
  if (audibleCache.has(file)) return audibleCache.get(file);
  const out = await run(['-i', file, '-af', 'silencedetect=noise=-50dB:d=0.4', '-f', 'null', '-'], 'info');
  const dur = out.match(/time=(\d+):(\d+):([\d.]+)/g);
  const total = dur ? (([h, m, s2]) => h * 3600 + m * 60 + s2)(dur[dur.length - 1].slice(5).split(':').map(Number)) : 5;
  const starts = [...out.matchAll(/silence_start: ([\d.]+)/g)].map((m) => Number(m[1]));
  const lastStart = starts.length ? starts[starts.length - 1] : total;
  const len = Math.max(1, lastStart > 0.5 ? lastStart : total);
  audibleCache.set(file, len);
  return len;
}

// Small deterministic random generator so a given soundscape can be rebuilt identically.
function seeded(seed) {
  // mulberry32: well spread even for small seeds
  let s = (Math.imul(seed >>> 0, 2654435761) ^ 0x9e3779b9) >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const between = (r, a, b) => a + r() * (b - a);

/**
 * Lay out voices and moments on the timeline.
 * @returns {{voices: {clip,start,dur,pan,gain}[], moments: {start,dur,variant,pan}[]}}
 */
function schedule(durations, total, { seed = 1, momentVariants = 0, momentDur = 6 } = {}) {
  const r = seeded(seed);
  const head = total <= 60 ? between(r, 4, 6) : between(r, 6, 10);
  const tail = 8;
  const n = durations.length;

  // How the soundscape is arranged depends on its length. Each recording is
  // heard clearly once; in longer soundscapes they come back now and then as
  // softer, more distant echoes, with longer quiet stretches in between.
  const room = total - head - tail;
  const avgDur = durations.reduce((a, b) => a + b, 0) / Math.max(1, n);
  const repeatsPerClip = Math.max(0, Math.floor((total - 90) / 75)); // 1–2 min: none, 3 min: 1, 5 min: 2, 10 min: 6, 15 min: 10
  const target = Math.round((room * 0.3) / Math.max(1, avgDur)); // voices fill roughly a third of the time
  let count = Math.max(n, Math.min(target, n * (1 + repeatsPerClip)));

  // Shuffle-bag order: every clip once before any repeats, no back-to-back repeats.
  let last = -1;
  const nextBag = () => {
    const bag = [...Array(n).keys()];
    for (let i = bag.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [bag[i], bag[j]] = [bag[j], bag[i]]; }
    if (n > 1 && bag[0] === last) [bag[0], bag[1]] = [bag[1], bag[0]];
    last = bag[bag.length - 1];
    return bag;
  };
  const maxCount = n * (1 + Math.max(repeatsPerClip, 2));
  let pool = [];
  while (pool.length < maxCount) pool.push(...nextBag());
  let seq = pool.slice(0, count);
  const minGap = 3;
  const used = (s) => s.reduce((a, c) => a + durations[c], 0) + minGap * (s.length - 1);
  const fits = (s) => used(s) <= room;
  while (seq.length > 1 && !fits(seq)) seq.pop(); // drop repeats first, then whatever won't fit
  // Never leave a long stretch of music alone: if there's still plenty of room,
  // bring recordings back as soft echoes (even in short soundscapes).
  // (If little moments were chosen, keep a few quiet stretches free for them.)
  const reserve = momentVariants > 0 ? Math.min(4, Math.max(1, Math.round(total / 40))) * (momentDur + 6) : 0;
  while (seq.length < maxCount && room - used(seq) - reserve >= durations[pool[seq.length]] + 4 + minGap) seq.push(pool[seq.length]);

  const voices = [];
  const gaps = [];
  if (!fits(seq)) {
    const dur = Math.min(durations[seq[0]], total - tail - 2);
    voices.push({ clip: seq[0], start: Math.max(1, total - tail - dur), dur, pan: 0, gain: 1 });
  } else {
    // Spread the spare time over the gaps unevenly, with the odd long rest.
    // The stretch after the last voice counts as a gap too, so it doesn't end on a voice.
    const spare = room - seq.reduce((a, c) => a + durations[c], 0) - minGap * (seq.length - 1);
    const weights = seq.map((_, i) => (i === seq.length - 1 ? 0.6 : (seq.length > 3 && r() < 0.2 ? between(r, 1.8, 2.6) : between(r, 0.6, 1.4))));
    const wsum = weights.reduce((a, b) => a + b, 0);
    const seen = new Set();
    let t = head;
    let side = r() < 0.5 ? -1 : 1;
    seq.forEach((clip, i) => {
      const dur = durations[clip];
      side = -side; // alternate sides so it feels like the room, not one speaker
      const echo = seen.has(clip);
      seen.add(clip);
      voices.push(echo
        ? { clip, start: t, dur, echo: true, pan: +(side * between(r, 0.3, 0.6)).toFixed(2), gain: +between(r, 0.42, 0.62).toFixed(2) }
        : { clip, start: t, dur, pan: +(side * between(r, 0.08, 0.32)).toFixed(2), gain: +between(r, 0.85, 1).toFixed(2) });
      const gap = (i === seq.length - 1 ? 0 : minGap) + (spare * weights[i]) / wsum;
      gaps.push([t + dur, i === seq.length - 1 ? total - tail : t + dur + gap]);
      t += dur + gap;
    });
  }

  const moments = [];
  if (momentVariants > 0) {
    let prev = -1;
    for (const [a, b] of [[2, voices[0].start], ...gaps]) {
      const len = b - a;
      if (len < momentDur + 5 || r() > 0.65) continue;
      let variant = 1 + Math.floor(r() * momentVariants);
      if (variant === prev && momentVariants > 1) variant = (variant % momentVariants) + 1;
      prev = variant;
      moments.push({ start: +between(r, a + 2, b - momentDur - 2).toFixed(2), dur: momentDur, variant, pan: +between(r, -0.4, 0.4).toFixed(2) });
    }
    if (!moments.length) {
      // they asked for moments, so make sure at least one plays: use the longest quiet stretch
      const [a, b] = gaps.reduce((best, g) => (g[1] - g[0] > best[1] - best[0] ? g : best), [0, 0]);
      if (b - a >= momentDur + 3) moments.push({ start: +((a + b - momentDur) / 2).toFixed(2), dur: momentDur, variant: 1 + Math.floor(r() * momentVariants), pan: 0 });
    }
  }
  return { voices, moments };
}

const panFilter = (pan, gain) => {
  const l = (gain * Math.min(1, 1 - pan)).toFixed(3);
  const rr = (gain * Math.min(1, 1 + pan)).toFixed(3);
  return `pan=stereo|c0=${l}*c0|c1=${rr}*c1`;
};

// Render a set of one-shot sounds onto a silent track of exact length.
async function renderTrack(items, total, output, extra = () => '') {
  const args = ['-f', 'lavfi', '-t', String(total), '-i', `anullsrc=r=${SR}:cl=stereo`];
  const f = [];
  items.forEach((it, k) => {
    args.push('-i', it.file);
    const ms = Math.round(it.start * 1000);
    f.push(`[${k + 1}:a]aformat=sample_rates=${SR}:channel_layouts=stereo,${extra(it)}${panFilter(it.pan, it.gain ?? 1)},adelay=${ms}|${ms}[v${k}]`);
  });
  const labels = items.map((_, k) => `[v${k}]`).join('');
  f.push(`[0:a]${labels}amix=inputs=${items.length + 1}:normalize=0:duration=first:dropout_transition=0[out]`);
  await run([...args, '-filter_complex', f.join(';'), '-map', '[out]', '-c:a', 'pcm_s16le', output]);
}

/**
 * @param {object} o
 * @param {{file:string, volume:number, music?:boolean, noise?:boolean}[]} o.layers  ambient beds (1–3), volume 0..1
 * @param {{file:string, from?:number, to?:number, name?:string}[]} o.clips
 * @param {{dir:string, sets:{id:string, variants:number}[]}|null} o.moments
 * @param {number} o.seconds
 * @param {string} o.output
 * @param {string} o.workDir
 * @param {number} [o.seed]
 * @param {string} [o.title]
 */
async function mix({ layers, clips, moments, seconds, output, workDir, seed = 1, title, bedLevel = 0.5, voiceLevel = 1 }) {
  // bedLevel (0.25–1) sets how loud the background sounds and moments sit under the voices
  // mapped on a curve so each step is clearly audible (0.25→0.16, 0.5→0.38, 0.75→0.63, 1→0.9)
  const level = Math.pow(Math.max(0.1, Math.min(1, Number(bedLevel) || 0.5)), 1.25) * 0.9;
  fs.mkdirSync(workDir, { recursive: true });
  const prepared = [];
  const durations = [];
  for (let i = 0; i < clips.length; i++) {
    const out = path.join(workDir, `clip${i}.wav`);
    durations.push(await prepareClip(clips[i].file, out, clips[i].from, clips[i].to));
    prepared.push(out);
  }
  // Give the recordings room to breathe. In short soundscapes (where each one
  // plays once) stretch their pauses so they fill the length; in longer ones
  // just open them up a little, since they come back as echoes anyway.
  const n = clips.length;
  // seconds = 0/null: "match my recordings" - the soundscape is just as long as
  // the recordings, with a few seconds of sound before and after.
  const auto = !seconds;
  const room = seconds - 16 - 6 * (n - 1);
  for (let i = 0; i < (auto ? 0 : n); i++) {
    const target = seconds <= 120 ? room / n : durations[i] * 1.4;
    const spaced = await spaceClip(prepared[i], path.join(workDir, `clip${i}-spaced.wav`), target);
    prepared[i] = spaced.file;
    durations[i] = spaced.dur;
  }

  // moments: { dir, sets: [{ id, variants, volume }] } - any number of kinds
  const sets = (moments && moments.sets) || [];
  let plan;
  if (auto) {
    const AUTO_LEAD = 2, AUTO_GAP = 3, AUTO_TAIL = 2.5;
    const r0 = seeded(seed);
    plan = { voices: [], moments: [] };
    let t = AUTO_LEAD;
    durations.forEach((dur, i) => {
      plan.voices.push({ clip: i, start: t, dur, pan: +((i % 2 ? 1 : -1) * between(r0, 0.08, 0.25)).toFixed(2), gain: +between(r0, 0.9, 1).toFixed(2) });
      t += dur;
      if (i < n - 1) t += AUTO_GAP;
    });
    seconds = Math.ceil(t + AUTO_TAIL);
  } else {
    plan = schedule(durations, seconds, { seed });
  }

  // Everything is rendered FOLD seconds longer than the soundscape; that extra
  // tail is then crossfaded over the start, so the file loops without a seam.
  const FOLD = 2;
  const renderLen = seconds + FOLD;

  // Little moments repeat softly all the way through, at a steady level, each
  // kind on its own: one plays, a quiet pause of a few seconds, then another.
  plan.moments = [];
  for (let si = 0; si < sets.length; si++) {
    const set = sets[si];
    const mr = seeded(seed * 31 + si * 7 + 1);
    let t = between(mr, 0.5, 2.5) + si * 1.7;
    let prev = 0;
    while (t < renderLen - 1) {
      let v = 1 + Math.floor(mr() * set.variants);
      if (v === prev && set.variants > 1) v = (v % set.variants) + 1;
      prev = v;
      const file = path.join(moments.dir, `${set.id}-${v}.mp3`);
      const len = await audibleLength(file);
      plan.moments.push({ start: +t.toFixed(2), dur: +len.toFixed(2), kind: set.id, file, pan: +between(mr, -0.45, 0.45).toFixed(2), gain: +(Math.max(0, Math.min(1, set.volume ?? 0.3)) * 0.5).toFixed(3) });
      t += Math.min(len * 0.6, 4) + between(mr, 2, 3.5); // a few quiet seconds after the main part, then the next
    }
  }

  // Pass 2a: voice track and moments track.
  const voicesWav = path.join(workDir, 'voices.wav');
  await renderTrack(
    plan.voices.map((v) => ({ ...v, file: prepared[v.clip] })),
    renderLen,
    voicesWav,
    (v) => `atrim=0:${v.dur.toFixed(2)},afade=t=in:d=${v.echo ? 1.2 : 0.25},afade=t=out:st=${Math.max(0, v.dur - (v.echo ? 1.5 : 0.6)).toFixed(2)}:d=${v.echo ? 1.5 : 0.6},` +
      (v.echo ? 'lowpass=f=2800,aecho=0.8:0.6:60|140|260:0.3|0.2|0.12,' : 'aecho=0.85:0.5:45|95:0.18|0.1,')
  );
  let momentsWav = null;
  if (plan.moments.length) {
    momentsWav = path.join(workDir, 'moments.wav');
    await renderTrack(
      plan.moments,
      renderLen,
      momentsWav
    );
  }

  // Pass 2b: layers, ducking, final mix.
  const r = seeded(seed * 7 + 3);
  const args = [];
  layers.forEach((l) => args.push('-stream_loop', '-1', '-i', l.file));
  const vIn = layers.length;
  args.push('-i', voicesWav, '-i', voicesWav);
  if (momentsWav) args.push('-i', momentsWav);

  const f = [];
  const layerScale = 1 / Math.sqrt(layers.length); // similar overall bed level however many layers
  const layerInfo = [];
  layers.forEach((l, k) => {
    // Every layer runs the whole way through (the loop fold fades them in).
    // Music starts at half its chosen volume and rises gently to it.
    const musicRamp = auto ? Math.min(10, Math.max(4, seconds * 0.3)) : Math.min(30, Math.max(10, seconds * 0.2));
    const fadeStart = 0;
    const fadeLen = l.music ? musicRamp : FOLD;
    // steady noise (rain, waves, fan, wind) sits lower than everything else
    const noiseTrim = l.noise ? 0.55 : 1;
    const period = between(r, 18, 34).toFixed(1); // slow "breathing" in volume
    const phase = (r() * 6.28).toFixed(2);
    layerInfo.push({ fadeStart, fadeLen });
    f.push(
      `[${k}:a]aformat=sample_rates=${SR}:channel_layouts=stereo,atrim=0:${renderLen},asetpts=PTS-STARTPTS,` +
        `volume=${(Math.max(0, Math.min(1, l.volume)) * noiseTrim * layerScale * 1.25 * level).toFixed(3)},` +
        `volume='0.86+0.14*sin(2*PI*t/${period}+${phase})':eval=frame,` +
        (l.music ? `volume='0.5+0.5*min(1,t/${musicRamp.toFixed(1)})':eval=frame[b${k}]` : `anull[b${k}]`)
    );
  });
  const bedLabels = layers.map((_, k) => `[b${k}]`).join('');
  // little moments join the background, so they dip under the voices too
  const bedInputs = bedLabels + (momentsWav ? `[${vIn + 2}:a]` : '');
  const bedCount = layers.length + (momentsWav ? 1 : 0);
  f.push(bedCount > 1 ? `${bedInputs}amix=inputs=${bedCount}:normalize=0:duration=first[bed]` : `[b0]anull[bed]`);
  f.push(`[bed][${vIn}:a]sidechaincompress=threshold=0.015:ratio=4:attack=150:release=1800[ducked]`);
  const vGain = Math.pow(Math.max(0.05, Math.min(1, Number(voiceLevel) || 1)), 1.25);
  f.push(`[${vIn + 1}:a]volume=${vGain.toFixed(3)}[vox]`);
  f.push(`[ducked][vox]amix=inputs=2:normalize=0:duration=first,asplit[m1][m2]`);
  // the loop fold: the extra tail fades out over the start as the start fades in
  f.push(`[m1]atrim=0:${seconds},asetpts=PTS-STARTPTS,afade=t=in:d=${FOLD}:curve=qsin[head]`);
  f.push(`[m2]atrim=${seconds}:${renderLen},asetpts=PTS-STARTPTS,afade=t=out:d=${FOLD}:curve=qsin[tail]`);
  f.push(`[head][tail]amix=inputs=2:normalize=0:duration=first[out]`);
  const premaster = path.join(workDir, 'premaster.wav');
  args.push('-filter_complex', f.join(';'), '-map', '[out]', '-c:a', 'pcm_s16le', premaster);
  await run(args);

  // Level the finished mix with one fixed gain set from the VOICES, so the
  // recordings always land at the same loudness and the chosen sound volumes
  // stay where they were put (levelling the whole mix would push quiet
  // background sounds back up when the voices are short). Then a gentle limiter.
  const voiceSpeech = await measureSpeech(voicesWav);
  const gainDb = voiceSpeech != null
    ? Math.max(-20, Math.min(20, -13.2 - voiceSpeech)) // about 3 dB louder than before: voices were quiet next to phone playback
    : Math.max(-20, Math.min(20, -20 - ((await measureLufs(premaster)) ?? -20)));
  const master = ['-i', premaster, '-af', `volume=${gainDb.toFixed(2)}dB,alimiter=limit=0.84:attack=5:release=80:level=disabled`, '-ar', String(SR), '-c:a', 'libmp3lame', '-b:a', '192k'];
  if (title) master.push('-metadata', `title=${title}`);
  master.push(output);
  await run(master);

  return {
    total: seconds,
    layers: layerInfo,
    voices: plan.voices.map((v) => ({ clip: v.clip, name: clips[v.clip].name || `Clip ${v.clip + 1}`, start: +v.start.toFixed(2), dur: +v.dur.toFixed(2), pan: v.pan, echo: !!v.echo })),
    moments: plan.moments.map((m) => ({ start: m.start, dur: m.dur, kind: m.kind })),
  };
}

module.exports = { mix, schedule, prepareClip };
