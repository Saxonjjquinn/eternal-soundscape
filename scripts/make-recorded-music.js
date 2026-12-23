// Renders the music beds from recordings of real instruments (piano, Rhodes,
// guitar, ukulele, violin, upright bass...). The notes are written
// here, so the pieces are ours; the instrument recordings are free to use in
// commercial music. Sources and licences: assets/MUSIC-CREDITS.md.
//
// Every piece is an exact loop: notes and reverb that ring past the end wrap
// round to the start.
//
// Usage: node scripts/make-recorded-music.js [id ...]   (writes public/beds/<id>.mp3)
// The recordings (about 1 GB) are downloaded once into .instruments/, or into
// INSTRUMENTS_DIR if that is set. OUT_DIR changes where the MP3s are written.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const ffmpeg = require('../src/ffmpeg-path');

const SR = 44100;
const TAU = Math.PI * 2;
const LIB = process.env.INSTRUMENTS_DIR || path.join(__dirname, '..', '.instruments');
const OUT = process.env.OUT_DIR || path.join(__dirname, '..', 'public', 'beds');

// ---------- instrument recordings ----------
// commit = the exact version used; dirs = the only folders downloaded
const SOURCES = {
  vcsl: { repo: 'sgossner/VCSL', commit: 'c1ea7bcc3c7309650ab0da9d15c9cd1fbc4a4c7e' },
  rhodes: { repo: 'sfzinstruments/jlearman.jRhodes3d', commit: '4508215a0ec6613a2af19d6f4dc7b329e0e7bba0' },
  bass: { repo: 'sfzinstruments/karoryfer.meatbass', commit: 'ac9e859564bda286ab5ec672d00ff1aa2fef2895' },
  archtop: { repo: 'sfzinstruments/karoryfer.shinyguitar', commit: '57243cca85277dbcc120ce17c6178032f93c80f3' },
  drums: { repo: 'sfzinstruments/virtuosity_drums', commit: '9f04cf9a734527edfbb0a4eee1f674e45bbf71bc' },
  strings: { repo: 'sgossner/VSCO-2-CE', commit: '440300901dfe9275fd84e0b7763af1f8443ae62e' },
  ukulele: { repo: 'freepats/ukulele1', commit: '86d345f6f7b79a106ace98eca0da19b087786dba' },
  iowa: { repo: 'nbrosowsky/tonejs-instruments', commit: '622c2f1c32c8cfce4158ddc3eb26e518ddef37e5' },
};

// match: [, layer, note] or named groups; octave: how far the file's octave
// number sits below the usual one (C4 = middle C)
const VCSL = 'Chordophones/Zithers';
const MALLET = 'Idiophones/Struck Idiophones';
const INSTRUMENTS = {
  grand: { src: 'vcsl', dir: `${VCSL}/Grand Piano, Steinway B/Sus`, match: /_(?<note>[A-G]#?\d)_vl(?<layer>[23])_/, octave: 0 },
  upright: { src: 'vcsl', dir: `${VCSL}/Upright Piano, Knight/Sustains`, match: /_vl(?<layer>1)_rr1_(?<note>[A-G]#?-?\d)/, octave: 1 },
  vibes: { src: 'vcsl', dir: `${MALLET}/Vibraphone/Soft Mallets`, match: /_(?<note>[A-G]#?\d)_v(?<layer>2)_/, octave: 1 },
  glock: { src: 'vcsl', dir: `${MALLET}/Glockenspiel`, match: /soft_(?<note>[A-G]#?\d)_/, octave: 1 },
  chimes: { src: 'vcsl', dir: `${MALLET}/Hand Chimes`, match: /sus_(?<note>[A-G]#?\d)_/, octave: 1 },
  rhodes: { src: 'rhodes', dir: 'jRhodes3d-st', match: /__(?<note>[A-G]#?\d)_(?<layer>[123])-ST/, octave: 0 },
  bass: { src: 'bass', dir: 'Samples/pizz', match: /^(?<note>[a-g]b?\d)_vl(?<layer>[12])_/, octave: 0 },
  archtop: { src: 'archtop', dir: 'Samples/electric', match: /^(?<note>[a-g]b?\d)_vl(?<layer>[12])_/, octave: 0 },
  ukulele: { src: 'ukulele', dir: 'samples', match: /^(?<note>[A-G]#?\d)\.flac/, octave: 0 },
  violin: { src: 'strings', dir: 'Strings/Solo Violin/Arco Vib', match: /_(?<note>[A-G]#?\d)_p\./, octave: 0, bowed: true },
  violins: { src: 'strings', dir: 'Strings/Violin Section/susVib', match: /_(?<note>[A-G]#?\d)_v1\./, octave: 1, bowed: true },
  cellos: { src: 'strings', dir: 'Strings/Cello Section/susvib', match: /_(?<note>[A-G]#?\d)_v1_/, octave: 1, bowed: true },
  nylon: { src: 'iowa', dir: 'samples/guitar-acoustic', match: /^(?<note>[A-G]s?\d)\.wav/, octave: 0 },
};
const DRUMS = {
  kick: ['Samples/kickmic/kick', /_kick_snoff_vl1_/],
};

function fetchSource(key) {
  const { repo, commit } = SOURCES[key];
  const dir = path.join(LIB, key);
  const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 1 << 28 }).toString();
  const wanted = [...Object.values(INSTRUMENTS).filter((i) => i.src === key).map((i) => [i.dir, i.match]),
    ...(key === 'drums' ? Object.values(DRUMS) : [])];
  if (wanted.every(([d]) => fs.existsSync(path.join(dir, d)))) return dir;
  console.log('downloading', repo);
  fs.mkdirSync(dir, { recursive: true });
  git('init', '-q');
  git('fetch', '-q', '--depth', '1', '--filter=blob:none', `https://github.com/${repo}`, commit);
  const files = git('ls-tree', '-r', '-z', '--name-only', 'FETCH_HEAD').split('\0')
    .filter((f) => wanted.some(([d, re]) => path.posix.dirname(f) === d && re.test(path.posix.basename(f))));
  execFileSync('git', ['checkout', 'FETCH_HEAD', '--pathspec-from-file=-', '--pathspec-file-nul'], { cwd: dir, input: files.join('\0'), stdio: ['pipe', 'ignore', 'inherit'] });
  return dir;
}

function decode(file) {
  const r = spawnSync(ffmpeg, ['-v', 'error', '-i', file, '-ac', '2', '-ar', String(SR), '-f', 'f32le', '-'], { maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`could not read ${file}: ${r.stderr}`);
  const x = new Float32Array(r.stdout.buffer.slice(r.stdout.byteOffset, r.stdout.byteOffset + (r.stdout.length & ~7)));
  const n = x.length / 2;
  const L = new Float32Array(n), R = new Float32Array(n);
  let peak = 0;
  for (let i = 0; i < n; i++) { L[i] = x[2 * i]; R[i] = x[2 * i + 1]; peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i])); }
  if (!peak) throw new Error(`silent recording: ${file}`);
  return { L, R, n, peak };
}

// Where the note really starts, so every note lands exactly in time.
function onset(s) {
  let i = 0;
  while (i < s.n && Math.max(Math.abs(s.L[i]), Math.abs(s.R[i])) < s.peak * 0.05) i++;
  return Math.max(0, i - Math.round(0.004 * SR));
}

const STEPS = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
function noteToMidi(name, octave) {
  const m = /^([a-g])(#|s|b)?(-?\d)$/i.exec(name);
  return 12 * (Number(m[3]) + octave + 1) + STEPS[m[1].toLowerCase()] + (m[2] ? (m[2] === 'b' ? -1 : 1) : 0);
}

// Old instruments are a little out of tune with each other. Measure how far
// each recording sits from its note (within 45 cents) and correct for it.
function tuning(s, start, midi) {
  const f0 = 440 * 2 ** ((midi - 69) / 12);
  const from = start + Math.round(0.08 * SR);
  const len = Math.min(Math.round(0.9 * SR), s.n - from);
  if (len < SR * 0.3) return 0;
  const power = (f) => {
    let re = 0, im = 0;
    const c = Math.cos(TAU * f / SR), d = Math.sin(TAU * f / SR);
    let x = 1, y = 0;
    for (let i = 0; i < len; i += 1) {
      const w = (0.5 - 0.5 * Math.cos(TAU * i / len)) * (s.L[from + i] + s.R[from + i]);
      re += w * x; im += w * y;
      const nx = x * c - y * d; y = x * d + y * c; x = nx;
    }
    return Math.hypot(re, im);
  };
  // two partials: the second is stronger than the first on low strings
  const score = (c) => power(f0 * 2 ** (c / 1200)) + power(2 * f0 * 2 ** (c / 1200));
  let best = 0, top = -1;
  for (let c = -45; c <= 45; c += 5) { const p = score(c); if (p > top) { top = p; best = c; } }
  for (let c = best - 4, b0 = best; c <= b0 + 4; c++) { const p = score(c); if (p > top) { top = p; best = c; } }
  return Math.abs(best) >= 45 ? 0 : best;
}

const cache = new Map();
function zonesOf(name) {
  if (cache.has(name)) return cache.get(name);
  const ins = INSTRUMENTS[name];
  const dir = path.join(fetchSource(ins.src), ins.dir);
  const zones = fs.readdirSync(dir).map((f) => [f, ins.match.exec(f)]).filter(([, m]) => m)
    .map(([f, m]) => ({ file: path.join(dir, f), midi: noteToMidi(m.groups.note, ins.octave), layer: Number(m.groups.layer || 1), bowed: !!ins.bowed }));
  if (!zones.length) throw new Error(`no recordings found for ${name}`);
  cache.set(name, zones);
  return zones;
}
function load(z) {
  if (z.s) return z;
  z.s = decode(z.file);
  z.start = onset(z.s);
  if (z.midi != null) z.midi += tuning(z.s, z.start, z.midi) / 100;
  // even out how loud each recording is, so touch comes only from `vel`
  // (a bowed note takes a moment to speak, so listen to it a little later)
  if (z.bowed) z.start += Math.round(0.08 * SR);
  const from = z.start + (z.bowed ? Math.round(0.3 * SR) : 0);
  const len = Math.min(Math.round((z.bowed ? 1.5 : 0.5) * SR), z.s.n - from);
  let e = 0;
  for (let i = from; i < from + len; i++) e += z.s.L[i] ** 2 + z.s.R[i] ** 2;
  z.norm = 0.1 / Math.sqrt(e / (2 * len));
  return z;
}

// ---------- playing ----------
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Bus {
  constructor(N) { this.N = N; this.L = new Float32Array(N); this.R = new Float32Array(N); }
}

class Piece {
  constructor(seconds, seed) {
    this.N = Math.round(seconds * SR);
    this.R = rng(seed);
    this.buses = new Map();
    this.last = new Map();
  }
  bus(name) {
    if (!this.buses.has(name)) this.buses.set(name, new Bus(this.N));
    return this.buses.get(name);
  }
  // a small, natural unevenness (seconds), mostly near zero
  loose(amt = 0.012) { return (this.R() + this.R() - 1) * amt; }

  write(bus, z, t, ratio, gain, { dur = 4, release = 0.3, attack = 0, pan = 0 }) {
    const { L, R, n } = z.s;
    const len = Math.min(Math.floor((n - z.start - 4) / ratio), Math.round((dur + release * 6) * SR));
    const first = Math.round(t * SR);
    const off = dur * SR, rel = release * SR, att = attack * SR;
    const tail = Math.round(0.03 * SR), soft = Math.round(0.003 * SR);
    const gl = gain * Math.min(1, 1 - pan), gr = gain * Math.min(1, 1 + pan);
    const cubic = (a, i, f) => {
      const p0 = a[i - 1] || 0, p1 = a[i], p2 = a[i + 1], p3 = a[i + 2];
      return p1 + 0.5 * f * (p2 - p0 + f * (2 * p0 - 5 * p1 + 4 * p2 - p3 + f * (3 * (p1 - p2) + p3 - p0)));
    };
    for (let j = 0; j < len; j++) {
      const x = z.start + j * ratio;
      const i = Math.floor(x), f = x - i;
      let e = j > off ? Math.exp(-(j - off) / rel) : 1;
      if (j < soft) e *= j / soft; // no click where the recording was cut
      if (j < att) e *= 0.5 - 0.5 * Math.cos(Math.PI * j / att);
      if (len - j < tail) e *= (len - j) / tail;
      const k = (((first + j) % this.N) + this.N) % this.N;
      bus.L[k] += cubic(L, i, f) * e * gl;
      bus.R[k] += cubic(R, i, f) * e * gr;
    }
  }

  // play one note. vel 0..1 picks both the loudness and how hard it was struck
  play(name, midi, t, dur, vel = 0.5, o = {}) {
    const zones = zonesOf(o.as || name);
    const layers = [...new Set(zones.map((z) => z.layer))].sort();
    const layer = layers[Math.min(layers.length - 1, Math.floor(vel * layers.length))];
    const inLayer = zones.filter((z) => z.layer === layer);
    const near = Math.min(...inLayer.map((z) => Math.abs(z.midi - midi)));
    let pick = inLayer.filter((z) => Math.abs(z.midi - midi) < near + 0.5);
    // never the same recording twice in a row when there is another take
    if (pick.length > 1) pick = pick.filter((z) => z !== this.last.get(name));
    const z = load(pick[Math.floor(this.R() * pick.length)]);
    this.last.set(name, z);
    this.write(this.bus(name), z, t, 2 ** ((midi - z.midi) / 12), z.norm * vel ** 1.4, { dur, ...o });
  }

  hit(name, t, vel = 0.5, pan = 0) {
    if (!cache.has(name)) {
      const [d, re] = DRUMS[name];
      const dir = path.join(fetchSource('drums'), d);
      const files = fs.readdirSync(dir).filter((f) => re.test(f)).sort().slice(0, 4);
      if (!files.length) throw new Error(`no recordings found for ${name}`);
      cache.set(name, files.map((f) => load({ file: path.join(dir, f) })));
    }
    const takes = cache.get(name).filter((z) => z !== this.last.get(name));
    const z = takes[Math.floor(this.R() * takes.length)];
    this.last.set(name, z);
    this.write(this.bus(name), z, t, 1, z.norm * vel ** 1.4, { dur: 3, pan });
  }
}

// ---------- room and tone (all worked out as one FFT, so loops stay seamless) ----------
function fft(re, im, inverse) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  const cos = new Float64Array(n >> 1), sin = new Float64Array(n >> 1);
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1, ang = (inverse ? TAU : -TAU) / size;
    for (let k = 0; k < half; k++) { cos[k] = Math.cos(ang * k); sin[k] = Math.sin(ang * k); }
    for (let i = 0; i < n; i += size) {
      for (let k = 0; k < half; k++) {
        const a = i + k, b = a + half;
        const xr = re[b] * cos[k] - im[b] * sin[k], xi = re[b] * sin[k] + im[b] * cos[k];
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

// A natural-sounding room: early reflections, then a tail whose treble dies
// away before its bass. Left and right differ, which gives the width.
function room(M, seconds, damp) {
  const re = new Float64Array(M), im = new Float64Array(M);
  const n = Math.min(M, Math.round(seconds * 1.3 * SR));
  [re, im].forEach((h, side) => {
    const R = rng(77 + side);
    let a = 0, b = 0, low = 0;
    const pre = Math.round((0.016 + side * 0.002) * SR);
    for (let i = 0; i + pre < n; i++) {
      const t = i / SR;
      const cut = 1 - Math.exp(-TAU * (damp * Math.exp(-t * 2.2 / seconds) + 350) / SR);
      a += cut * ((R() * 2 - 1) - a); b += cut * (a - b);
      low += 0.018 * (b - low); // no build-up under ~130 Hz
      h[pre + i] = (b - low) * Math.exp(-6.9 * t / seconds) * Math.min(1, 0.25 + t / 0.05);
    }
    for (let k = 0; k < 7; k++) h[Math.round((0.009 + 0.052 * R()) * SR)] += (R() < 0.5 ? -1 : 1) * 0.12 * (1 - k / 9);
    let e = 0;
    for (let i = 0; i < n; i++) e += h[i] * h[i];
    e = Math.sqrt(e);
    for (let i = 0; i < n; i++) h[i] /= e;
  });
  fft(re, im);
  return { re, im };
}

// tone(f) curves
const lp = (hz, order = 1) => (f) => 1 / Math.sqrt(1 + (f / hz) ** (2 * order));
const hp = (hz, order = 2) => (f) => 1 / Math.sqrt(1 + (hz / Math.max(f, 1)) ** (2 * order));
const bell = (hz, db, width = 1) => (f) => 10 ** ((db / 20) * Math.exp(-((Math.log2(Math.max(f, 1) / hz) / width) ** 2)));
const eq = (...fs_) => (f) => fs_.reduce((g, h) => g * h(f), 1);

const TONE = {
  grand: eq(hp(45), lp(5200), bell(300, -1.5)),
  upright: eq(hp(60), lp(3000, 1.5), bell(260, 1.5)), // felt over the strings
  rhodes: eq(hp(70), lp(3200, 1.5), bell(420, -1.5)),
  pad: eq(hp(110), lp(1100, 1.5)),
  bass: eq(hp(38), lp(900, 1.5), bell(180, -2)),
  archtop: eq(hp(90), lp(2400, 1.5)),
  ukulele: eq(hp(150), lp(4200, 1.5), bell(2500, -3)),
  violin: eq(hp(170), lp(2700, 1.5), bell(2800, -3)),
  violins: eq(hp(150), lp(2000, 1.5)),
  cellos: eq(hp(60), lp(2200, 1.5), bell(220, -1.5)),
  nylon: eq(hp(75), lp(4200, 1.5), bell(210, -2), bell(2600, -3)),
  vibes: eq(hp(150), lp(3600)),
  glock: eq(hp(400), lp(3800, 1.5)),
  chimes: eq(hp(200), lp(3200, 1.5)),
  kick: eq(hp(35), lp(170, 1.5)),
};

const WIDTH = 0.6;

/**
 * Mixes a piece down.
 * levels: { bus: [gain, reverb send] }; space: { seconds, damp };
 * swell: slow rise and fall [dB, seconds]; wow: tape drift in ms
 */
function mixdown(p, { levels, space = { seconds: 2.2, damp: 4500 }, swell = [1, 8], wow = 0 }) {
  const N = p.N, pad = 9 * SR;
  let M = 1;
  while (M < N + pad) M <<= 1;
  const h = room(M, space.seconds, space.damp);
  const outR = new Float64Array(M), outI = new Float64Array(M);
  for (const [name, bus] of p.buses) {
    if (!levels[name]) throw new Error(`no level for ${name}`);
    const [gain, send] = levels[name];
    const re = new Float64Array(M), im = new Float64Array(M);
    // run-up of the loop's own ending, then the loop once
    for (let i = 0; i < M; i++) {
      const k = i < pad + N ? (((i - pad) % N) + N) % N : -1;
      if (k >= 0) { re[i] = bus.L[k] * gain; im[i] = bus.R[k] * gain; }
    }
    fft(re, im);
    const tone = TONE[name];
    for (let i = 0; i <= M / 2; i++) {
      const j = (M - i) % M;
      const g = tone(i * SR / M);
      // left + right, as one signal feeding the room
      const Lr = (re[i] + re[j]) / 2, Li = (im[i] - im[j]) / 2;
      const Rr = (im[i] + im[j]) / 2, Ri = (re[j] - re[i]) / 2;
      const mr = (Lr + Rr) * 0.5 * g * send, mi = (Li + Ri) * 0.5 * g * send;
      outR[i] += re[i] * g + mr * h.re[i] - mi * h.im[i];
      outI[i] += im[i] * g + mr * h.im[i] + mi * h.re[i];
      if (j !== i) {
        outR[j] += re[j] * g + mr * h.re[j] + mi * h.im[j];
        outI[j] += im[j] * g + mr * h.im[j] - mi * h.re[j];
      }
    }
  }
  fft(outR, outI, true);
  const L = new Float32Array(N), R = new Float32Array(N);
  const secs = N / SR, turns = Math.max(1, Math.round(secs / swell[1]));
  let sum = 0;
  for (let i = 0; i < N; i++) {
    // keep it fairly narrow: families often play this on one small speaker
    const mid = (outR[pad + i] + outI[pad + i]) / 2, side = (outR[pad + i] - outI[pad + i]) / 2 * WIDTH;
    L[i] = mid + side; R[i] = mid - side;
    sum += L[i] ** 2 + R[i] ** 2;
  }
  const drive = 0.13 / Math.sqrt(sum / (2 * N));
  const w1 = Math.round(secs * 0.6), w2 = Math.round(secs * 1.7);
  const read = (a, x) => { const i = Math.floor(x), f = x - i; return a[((i % N) + N) % N] * (1 - f) + a[(((i + 1) % N) + N) % N] * f; };
  const oL = new Float32Array(N), oR = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const a = TAU * i / N;
    const x = wow ? i + wow * SR / 1000 * (Math.sin(a * w1) + 0.35 * Math.sin(a * w2)) : i;
    const g = drive * 10 ** (swell[0] * (Math.sin(a * turns) - 1) / 2 / 20);
    // soft rounding of the loudest moments, like tape
    oL[i] = Math.tanh((wow ? read(L, x) : L[i]) * g);
    oR[i] = Math.tanh((wow ? read(R, x) : R[i]) * g);
  }
  // Start the file in the quietest instant of the second before the first note:
  // MP3 can't hide a cut made through the middle of a loud wave.
  let cut = 0, least = Infinity;
  for (let c = N - SR; c < N; c += 11) {
    let e = 0;
    for (let i = c - 66; i <= c + 66; i += 3) e += Math.abs(read(oL, i)) + Math.abs(read(oR, i));
    if (e < least) { least = e; cut = c; }
  }
  const turn = (a) => { const b = new Float32Array(N); b.set(a.subarray(cut)); b.set(a.subarray(0, cut), N - cut); return b; };
  const out = { L: turn(oL), R: turn(oR) };
  // and touch silence there for a few thousandths of a second, so the join never ticks
  const edge = Math.round(0.006 * SR);
  for (let i = 0; i < edge; i++) {
    const g = 0.5 - 0.5 * Math.cos(Math.PI * i / edge);
    for (const a of [out.L, out.R]) { a[i] *= g; a[N - 1 - i] *= g; }
  }
  return out;
}

// ---------- the pieces ----------
// Soft, melodic and slow, with no hard or heavy beats.

// Soft slow keys: a held chord every two bars, one round bass note a bar and a
// small answer that takes turns with silence. No drums, apart from a very faint
// pulse in Lo-fi Jazz House.
function slowHouse(seed, { bpm, prog, keys = 'rhodes', answer, phrases, bars = 48, pulse = false, swell = 6.6, space }) {
  const beat = 60 / bpm, bar = beat * 4;
  const p = new Piece(bar * bars, seed);
  for (let k = 0; k < bars; k++) {
    const t0 = k * bar;
    const c = prog[Math.floor(k / 2) % prog.length];
    const section = Math.floor(k / 8); // 8-bar sections: 0 and 3 are the barest
    const quiet = section === 3;
    if (k % 2 === 0) {
      c.v.forEach((m, i) => p.play(keys, m, t0 + p.loose() + i * (keys === 'upright' ? 0.035 : 0.014), bar * 1.85, 0.36 + (i === 3 ? 0.07 : 0) + p.R() * 0.06, { release: 0.35 }));
      c.v.slice(0, 3).forEach((m) => p.play('pad', m, t0 - 0.4, bar * 2, 0.3, { as: 'rhodes', attack: 1.4, release: 0.7 }));
    } else if (section % 2 === 1 || section === 4) {
      // a gentle re-strike of the top two notes
      c.v.slice(2).forEach((m, i) => p.play(keys, m, t0 + 1.5 * beat + p.loose() + i * 0.012, bar * 0.55, 0.24 + p.R() * 0.05, { release: 0.3 }));
    }
    p.play('bass', c.b, t0 + p.loose(0.006), bar * 0.7, 0.42 + p.R() * 0.06, { release: 0.12 });
    if (k % 4 === 3 && !quiet) p.play('bass', c.b + 7, t0 + 3 * beat + p.loose(0.008), beat * 0.8, 0.3, { release: 0.1 });
    if (pulse && !quiet) for (let b = 0; b < 4; b++) p.hit('kick', t0 + b * beat + p.loose(0.003), b === 0 ? 0.5 : 0.44);
    // the answer: written phrases, only in every other four bars
    if (section > 0 && k % 8 >= 4) {
      const ph = phrases[(section + Math.floor(k / 4)) % phrases.length][k % 4] || [];
      ph.forEach(([b, m, d]) => p.play(answer, m, t0 + b * beat + p.loose(0.016), d * beat, 0.36 + p.R() * 0.1, { release: 0.3, pan: 0.18 }));
    }
  }
  return mixdown(p, {
    levels: { rhodes: [1, 0.35], upright: [1, 0.35], pad: [1.1, 0.6], bass: [1.15, 0.04], kick: [0.3, 0], vibes: [0.5, 0.6], archtop: [0.55, 0.45] },
    space: space || { seconds: 2.4, damp: 3500 }, swell: [1.5, swell], wow: 0.25,
  });
}

function guitar(p, m, t, dur, vel, pan = 0) {
  p.play('nylon', m, t, dur, vel, { release: 0.14, pan });
}
function strum(p, notes, t, dur, vel, { up = false, gap = 0.022 } = {}) {
  const ns = up ? [...notes].reverse() : notes;
  ns.forEach((m, i) => guitar(p, m, t + i * gap * (0.85 + p.R() * 0.3), dur, vel * (1 - i * 0.05), (notes.indexOf(m) - 1) * 0.08));
}
const GUITAR_ROOM = { seconds: 1.5, damp: 3800 };

const pieces = {
  // 60 BPM, 24 bars = 96 s. A simple song on a grand piano: A, B, then A again.
  'classical-piano'(seed) {
    const bar = 4, p = new Piece(bar * 24, seed);
    const A = [[48, 55, 64, 67], [45, 52, 60, 67], [41, 48, 57, 64], [43, 50, 59, 62], [40, 47, 55, 62], [45, 52, 60, 64], [38, 45, 53, 60], [43, 50, 57, 60]];
    const B = [[41, 48, 57, 60], [43, 50, 59, 62], [40, 47, 55, 62], [45, 52, 60, 64], [38, 45, 53, 60], [43, 50, 59, 65], [36, 43, 52, 62], [43, 50, 53, 59]];
    const a = [[[0, 76, 2], [2, 79, 2]], [[0, 84, 3], [3, 83, 1]], [[0, 81, 3], [3, 79, 1]], [[0, 74, 4]], [[0, 79, 2], [2, 83, 2]], [[0, 81, 1.5], [1.5, 79, 0.5], [2, 76, 2]], [[0, 77, 2], [2, 81, 1], [3, 79, 1]], [[0, 74, 4]]];
    const b = [[[0, 81, 2], [2, 84, 2]], [[0, 83, 3], [3, 81, 1]], [[0, 79, 2], [2, 76, 2]], [[0, 72, 4]], [[0, 77, 2], [2, 76, 1], [3, 74, 1]], [[0, 71, 3], [3, 74, 1]], [[0, 72, 4]], []];
    const end = [...a.slice(0, 6), [[0, 77, 2], [2, 74, 2]], [[0, 72, 4]]];
    const left = [...A, ...B, ...A.slice(0, 7), [36, 43, 52, 55]], right = [...a, ...b, ...end];
    left.forEach((ch, k) => {
      const t0 = k * bar, breath = k % 8 === 7 ? 0.06 : 0; // slows a touch at the end of a line
      // pedal: every note rings until the harmony changes
      [0, 1, 2, 3].forEach((i) => p.play('grand', ch[i], t0 + i * (1 + breath * 0.3) + p.loose(0.02), bar - i, (i === 0 ? 0.4 : 0.27) + p.R() * 0.05, { release: 0.35 }));
      right[k].forEach(([t, m, d]) => p.play('grand', m, t0 + t + breath * t + p.loose(0.025), Math.max(d, bar - t), 0.44 + (d >= 2 ? 0.05 : -0.04) + p.R() * 0.04, { release: 0.4 }));
    });
    return mixdown(p, { levels: { grand: [1, 0.5] }, space: { seconds: 3, damp: 4200 }, swell: [1, 8] });
  },

  // 120 BPM felt as 60. Fmaj9 | Em9 | Dm9 | Cmaj9 on a Rhodes with upright bass.
  'lofi-jazz-house': (seed) => slowHouse(seed, { bpm: 120, pulse: true, answer: 'rhodes', swell: 6.4, prog: [
    { b: 41, v: [57, 60, 64, 67] }, { b: 40, v: [55, 59, 62, 66] }, { b: 38, v: [53, 57, 60, 64] }, { b: 36, v: [52, 55, 59, 62] }],
  phrases: [[[], [[2, 77, 1.5], [3.5, 76, 2]], [], [[2, 74, 3]]], [[[2.5, 72, 1.5]], [[0, 74, 3]], [], []]] }),

  // 112 BPM in C, with a real vibraphone answering.
  'sunset-house': (seed) => slowHouse(seed, { bpm: 112, answer: 'vibes', swell: 6.8, prog: [
    { b: 38, v: [53, 57, 60, 64] }, { b: 43, v: [53, 57, 59, 64] }, { b: 36, v: [52, 55, 59, 62] }, { b: 45, v: [55, 59, 60, 64] }],
  phrases: [[[], [[1, 79, 2], [3, 76, 3]], [], [[1.5, 74, 4]]], [[[2, 72, 2]], [[0, 76, 4]], [[2, 74, 3]], []]] }),

  // 108 BPM in A minor, lowest and darkest of the set.
  'midnight-house': (seed) => slowHouse(seed, { bpm: 108, answer: 'upright', swell: 7.2, space: { seconds: 3, damp: 2600 }, prog: [
    { b: 45, v: [55, 59, 60, 64] }, { b: 41, v: [57, 60, 64, 67] }, { b: 36, v: [52, 55, 59, 62] }, { b: 43, v: [57, 59, 62, 64] }],
  phrases: [[[], [[2, 76, 2]], [[0, 74, 3]], []], [[[2, 71, 2]], [[0, 72, 4]], [], [[2, 69, 4]]]] }),

  // 104 BPM in F on a felted upright piano.
  'window-seat': (seed) => slowHouse(seed, { bpm: 104, keys: 'upright', answer: 'upright', swell: 6, prog: [
    { b: 46, v: [57, 60, 62, 65] }, { b: 45, v: [55, 60, 64, 67] }, { b: 43, v: [53, 57, 58, 62] }, { b: 36, v: [55, 58, 62, 65] }],
  phrases: [[[], [[1, 77, 2], [3, 74, 3]], [], [[2, 72, 4]]], [[[2, 69, 2]], [[0, 72, 4]], [[2, 70, 3]], []]] }),

  // 114 BPM in E flat, with a clean archtop guitar answering.
  'golden-hour': (seed) => slowHouse(seed, { bpm: 114, answer: 'archtop', swell: 6.6, prog: [
    { b: 39, v: [55, 58, 62, 65] }, { b: 36, v: [51, 55, 58, 62] }, { b: 41, v: [56, 60, 63, 67] }, { b: 46, v: [56, 60, 62, 67] }],
  phrases: [[[], [[1, 70, 1], [2, 72, 1], [3, 67, 3]], [], [[2, 70, 4]]], [[[2, 67, 2]], [[0, 70, 3]], [[2, 68, 1], [3, 67, 3]], []]] }),

  // FOLK PICKING, 92 BPM: the thumb keeps a steady boom-chick while the
  // fingers answer on the off-beats. G and E minor, after Saxon's guitar.
  'acoustic-porch'(seed) {
    const beat = 60 / 92, bar = beat * 4, bars = 36, p = new Piece(bar * bars, seed);
    const G = { b: [43, 50], t: [59, 62, 67] }, Em = { b: [40, 52], t: [59, 64, 67] }, C = { b: [48, 55], t: [60, 64, 67] }, D = { b: [50, 45], t: [57, 62, 66] };
    const prog = [G, G, Em, Em, C, D, G, D, Em, Em, C, G];
    for (let k = 0; k < bars; k++) {
      const c = prog[k % 12], t0 = k * bar, bare = k % 12 === 7 || k % 12 === 11;
      for (let b = 0; b < 4; b++) guitar(p, c.b[b % 2], t0 + b * beat + p.loose(0.009), beat * 1.7, (b % 2 ? 0.33 : 0.42) + p.R() * 0.05, -0.12);
      const top = bare ? [[0, 2]] : k % 4 === 2 ? [[0, 2], [1.5, 1], [2.5, 0], [3, 1]] : [[0, 2], [1.5, 1], [2.5, 0], [3.5, k % 2 ? 2 : 1]];
      top.forEach(([b, i]) => guitar(p, c.t[i] + (k % 12 === 6 && b === 0 ? 4 : 0), t0 + b * beat + p.loose(0.012), beat * 2.2, 0.38 + p.R() * 0.09, 0.12));
    }
    return mixdown(p, { levels: { nylon: [1, 0.28] }, space: GUITAR_ROOM, swell: [1, 8.6] });
  },

  // BOSSA NOVA, 132 BPM felt in two: thumb on 1 and 3, soft chords off the beat.
  'nylon-evening'(seed) {
    const beat = 60 / 132, bar = beat * 4, bars = 48, p = new Piece(bar * bars, seed);
    const prog = [{ b: [48, 43], v: [59, 64, 67] }, { b: [45, 40], v: [60, 64, 67] }, { b: [50, 45], v: [60, 65, 69] }, { b: [43, 50], v: [59, 65, 69] },
      { b: [40, 47], v: [59, 62, 67] }, { b: [45, 40], v: [61, 64, 67] }, { b: [50, 45], v: [60, 65, 69] }, { b: [43, 50], v: [59, 62, 65] }];
    for (let k = 0; k < bars; k++) {
      const c = prog[Math.floor(k / 2) % 8], t0 = k * bar, thin = k >= 32 && k < 36;
      guitar(p, c.b[0], t0 + p.loose(0.007), beat * 1.9, 0.42 + p.R() * 0.04, -0.1);
      guitar(p, c.b[1], t0 + 2 * beat + p.loose(0.007), beat * 1.9, 0.36 + p.R() * 0.04, -0.1);
      if (thin) { if (k % 2 === 0) strum(p, c.v, t0 + beat, beat * 4, 0.28, { gap: 0.05 }); continue; }
      (k % 2 === 0 ? [0, 3, 6] : [2, 5]).forEach((e) => strum(p, c.v, t0 + e * beat / 2 + p.loose(0.008), beat * (e === 6 ? 1.4 : 0.8), 0.3 + p.R() * 0.05, { gap: 0.005 }));
    }
    return mixdown(p, { levels: { nylon: [1, 0.3] }, space: GUITAR_ROOM, swell: [1, 7.2] });
  },

  // WALTZ, 96 BPM: bass note, strum, strum, with a little tune on top.
  'morning-fingerpick'(seed) {
    const beat = 60 / 96, bar = beat * 3, bars = 48, p = new Piece(bar * bars, seed);
    const prog = [[50, [57, 62, 66]], [43, [59, 62, 67]], [45, [57, 61, 64]], [50, [57, 62, 66]], [47, [59, 62, 66]], [43, [59, 62, 67]], [45, [57, 61, 64]], [50, [57, 62, 66]]];
    const tune = [[[0, 69, 2], [2, 71, 1]], [[0, 74, 3]], [[0, 73, 2], [2, 71, 1]], [[0, 69, 3]], [[0, 66, 2], [2, 69, 1]], [[0, 71, 3]], [[0, 69, 1], [1, 67, 1], [2, 64, 1]], [[0, 66, 3]]];
    for (let k = 0; k < bars; k++) {
      const [root, top] = prog[k % 8], t0 = k * bar, verse = Math.floor(k / 8);
      guitar(p, root, t0 + p.loose(0.009), bar, 0.42 + p.R() * 0.04, -0.12);
      if (verse !== 3) {
        strum(p, top, t0 + beat + p.loose(0.01), beat * 1.1, 0.26 + p.R() * 0.04);
        strum(p, top, t0 + 2 * beat + p.loose(0.01), beat * 1.1, 0.22 + p.R() * 0.04, { up: k % 4 === 3 });
      }
      if (verse % 2 === 1) tune[k % 8].forEach(([b, m, d]) => guitar(p, m, t0 + b * beat + p.loose(0.012), d * beat * 1.1, 0.44 + p.R() * 0.05, 0.14));
    }
    return mixdown(p, { levels: { nylon: [1, 0.32] }, space: GUITAR_ROOM, swell: [1, 7.5] });
  },

  // FREE TIME, no beat: short phrases left to ring, with room to breathe.
  'guitar-lullaby'(seed) {
    const len = 96, p = new Piece(len, seed);
    const phrases = [[45, [57, 60, 64, 62]], [41, [60, 59, 57]], [48, [55, 60, 64, 67]], [43, [62, 59]], [45, [64, 62, 60, 59, 57]], [41, [57, 60, 65, 64]], [50, [57, 62, 60]], [40, [56, 59, 64]]];
    const gap = len / 16;
    for (let k = 0; k < 16; k++) {
      const [root, ph] = phrases[k % 8];
      const t0 = k * gap + p.loose(0.25) + 0.3;
      guitar(p, root, t0, gap * 1.05, 0.38, -0.1);
      let u = t0 + 0.45 + p.R() * 0.2;
      ph.forEach((m, i) => {
        guitar(p, m, u, t0 + gap - u + 0.2, 0.36 + (i === 0 ? 0.06 : 0) + p.R() * 0.07, 0.1);
        u += 0.55 + p.R() * 0.3 + (i === ph.length - 2 ? 0.2 : 0); // leans into the last note
      });
      if (k % 4 === 3) (k % 8 === 3 ? [74, 79] : [76, 83]).forEach((m, i) => p.play('vibes', m, u + 0.3 + i * 0.6, 4, 0.3, { pan: 0.2 }));
    }
    return mixdown(p, { levels: { nylon: [1, 0.42], vibes: [0.22, 0.9] }, space: { seconds: 2.6, damp: 3400 }, swell: [1, 12] });
  },

  // UKULELE, 84 BPM: easy rolling fingerpicking in C with a tune on top. 91 s.
  'ukulele-morning'(seed) {
    const beat = 60 / 84, bar = beat * 4, p = new Piece(bar * 32, seed);
    const C = [60, 64, 67, 72], Am = [60, 64, 69, 72], F = [60, 65, 69, 72], G = [62, 67, 71, 74], Em = [64, 67, 71, 76];
    const prog = [C, C, F, C, Am, F, G, G, C, Em, F, C, F, G, C, C];
    const tune = [[[0, 79, 2], [2, 76, 2]], [[0, 72, 4]], [[0, 77, 2], [2, 81, 2]], [[0, 79, 4]], [[0, 76, 2], [2, 72, 2]], [[0, 77, 3], [3, 76, 1]], [[0, 74, 4]], [],
      [[0, 79, 2], [2, 76, 2]], [[0, 79, 2], [2, 83, 2]], [[0, 81, 4]], [[0, 79, 2], [2, 76, 2]], [[0, 77, 2], [2, 74, 2]], [[0, 71, 2], [2, 74, 2]], [[0, 72, 4]], []];
    for (let k = 0; k < 32; k++) {
      const c = prog[k % 16], t0 = k * bar, sings = k >= 16;
      const roll = sings ? [[0, 0], [1, 2], [2, 1], [3, 2]] : [[0, 0], [0.5, 2], [1, 1], [1.5, 3], [2, 0], [2.5, 2], [3, 1], [3.5, 2]];
      roll.forEach(([b, i]) => p.play('ukulele', c[i], t0 + b * beat + p.loose(0.012), beat * 2, (b === 0 ? 0.42 : 0.31) + p.R() * 0.06, { release: 0.15, pan: -0.08 }));
      if (sings) tune[k % 16].forEach(([b, m, d]) => p.play('ukulele', m, t0 + b * beat + p.loose(0.014), d * beat, 0.48 + p.R() * 0.05, { release: 0.2, pan: 0.12 }));
      if (k % 2 === 0) p.play('nylon', new Map([[C, 48], [Am, 45], [F, 41], [G, 43], [Em, 40]]).get(c), t0 + p.loose(0.01), bar * 1.2, 0.3, { release: 0.3 });
    }
    return mixdown(p, { levels: { ukulele: [1, 0.32], nylon: [1.6, 0.2] }, space: GUITAR_ROOM, swell: [1, 9] });
  },

  // UKULELE and felt piano, a slow waltz to fall asleep to, in F. 96 s.
  'ukulele-lullaby'(seed) {
    const beat = 1, bar = 3, p = new Piece(bar * 32, seed);
    const F = [53, 65, 69, 72], Bb = [46, 65, 70, 74], C = [48, 64, 67, 72], Dm = [50, 65, 69, 74], Gm = [43, 62, 67, 70];
    const prog = [F, F, Bb, F, Dm, Gm, C, C, F, Dm, Bb, F, Gm, C, F, F];
    const tune = [[[0, 69, 2], [2, 72, 1]], [[0, 77, 3]], [[0, 74, 2], [2, 70, 1]], [[0, 72, 3]], [[0, 69, 2], [2, 74, 1]], [[0, 70, 3]], [[0, 67, 3]], [],
      [[0, 69, 2], [2, 72, 1]], [[0, 77, 2], [2, 76, 1]], [[0, 74, 3]], [[0, 72, 2], [2, 69, 1]], [[0, 70, 2], [2, 69, 1]], [[0, 67, 3]], [[0, 65, 3]], []];
    for (let k = 0; k < 32; k++) {
      const [low, ...c] = prog[k % 16], t0 = k * bar;
      p.play('upright', low, t0 + p.loose(0.015), bar, 0.3, { release: 0.5 });
      [0, 1, 2].forEach((i) => p.play('ukulele', c[i], t0 + i * beat + p.loose(0.02), bar - i, (i ? 0.3 : 0.38) + p.R() * 0.06, { release: 0.25, pan: 0.1 }));
      if (k >= 16) tune[k % 16].forEach(([b, m, d]) => p.play('upright', m, t0 + b * beat + p.loose(0.02), d * beat, 0.4 + p.R() * 0.05, { release: 0.45, pan: -0.1 }));
    }
    return mixdown(p, { levels: { ukulele: [0.9, 0.4], upright: [0.9, 0.45] }, space: { seconds: 2.4, damp: 3600 }, swell: [1, 12] });
  },

  // VIOLIN and felt piano, slow, in G. The violin rests as much as it plays. 107 s.
  'violin-piano'(seed) {
    const beat = 60 / 72, bar = beat * 4, p = new Piece(bar * 32, seed);
    const prog = [[43, 50, 59, 62], [42, 50, 57, 62], [40, 47, 55, 59], [47, 54, 59, 62], [48, 55, 60, 64], [43, 50, 59, 62], [45, 52, 60, 64], [50, 57, 60, 66]];
    const tune = [[[0, 71, 3], [3, 74, 1]], [[0, 69, 4]], [[0, 67, 2], [2, 71, 2]], [[0, 66, 4]], [[0, 64, 2], [2, 67, 2]], [[0, 71, 3], [3, 69, 1]], [[0, 72, 2], [2, 71, 2]], [[0, 69, 4]]];
    const close = [...tune.slice(0, 6), [[0, 69, 2], [2, 64, 2]], [[0, 67, 4]]];
    for (let k = 0; k < 32; k++) {
      const c = k === 31 ? [43, 50, 59, 62] : prog[k % 8], t0 = k * bar, verse = Math.floor(k / 8);
      [0, 1, 2, 3, 2, 1].slice(0, verse === 2 ? 4 : 6).forEach((n, i) => p.play('upright', c[n], t0 + i * beat / (verse === 2 ? 1 : 1.5) + p.loose(0.018), bar - i * beat / 1.5, (i ? 0.27 : 0.36) + p.R() * 0.05, { release: 0.4 }));
      if (verse % 2 === 1) (verse === 3 ? close : tune)[k % 8].forEach(([b, m, d]) => {
        // each bow stroke overlaps the next a little, so the line joins up
        p.play('violin', m, t0 + b * beat - 0.07 + p.loose(0.02), d * beat + 0.02, 0.42 + p.R() * 0.03, { attack: 0.2, release: 0.13, pan: 0.1 });
      });
      else if (verse === 2 && k % 2 === 0) p.play('upright', c[3] + 12, t0 + 2 * beat, bar, 0.36, { release: 0.5 });
    }
    return mixdown(p, { levels: { upright: [1, 0.4], violin: [0.75, 0.75] }, space: { seconds: 2.8, damp: 3400 }, swell: [1, 10] });
  },

  // STRINGS: violins and cellos in long, slow breaths, with a few piano notes. 96 s.
  'evening-strings'(seed) {
    const len = 8, p = new Piece(len * 12, seed);
    const prog = [[38, 57, 62, 66], [43, 59, 62, 67], [47, 59, 62, 66], [45, 57, 61, 64], [43, 59, 62, 67], [42, 57, 62, 69], [40, 59, 64, 67], [45, 57, 62, 64], [38, 57, 62, 66], [47, 59, 62, 66], [43, 59, 62, 67], [45, 57, 61, 64]];
    const notes = [[[2, 78], [5, 81]], [[3, 79]], [[2, 74], [5, 78]], [[3, 76]], [[2, 83]], [[2, 81], [5, 78]], [[3, 79]], [[2, 76]], [[2, 78], [5, 81]], [[3, 83]], [[2, 79], [5, 78]], [[3, 76]]];
    prog.forEach(([low, ...up], k) => {
      const t0 = k * len, o = { attack: 1.6, release: 0.55 };
      p.play('cellos', low, t0 - 0.6, len + 0.3, 0.42, o);
      p.play('cellos', up[0], t0 - 0.5, len + 0.2, 0.36, o);
      up.slice(1).forEach((m, i) => p.play('violins', m, t0 - 0.5 + i * 0.1, len + 0.2, 0.34, { ...o, pan: 0.15 - i * 0.3 }));
      notes[k].forEach(([t, m]) => p.play('upright', m, t0 + t + p.loose(0.05), 5, 0.36 + p.R() * 0.06, { release: 0.6 }));
    });
    return mixdown(p, { levels: { cellos: [1.2, 0.35], violins: [0.65, 0.45], upright: [1.1, 0.5] }, space: { seconds: 3.2, damp: 3200 }, swell: [1.5, 8] });
  },

  // A slow warm bed with hand chimes, like a nightlight. 96 s.
  'lullaby-glow'(seed) {
    const p = new Piece(96, seed), chord = 8;
    const prog = [[48, 55, 60, 64], [45, 52, 60, 67], [41, 53, 57, 64], [43, 50, 59, 62]];
    const notes = [[[1, 76], [3, 79]], [[2, 72]], [[1, 81], [3, 79], [5, 76]], [[2, 74]], [[1, 79], [4, 84]], [[2, 76]], [[1, 72], [3, 76]], [[2, 74], [5, 71]], [[1, 76]], [[2, 79], [4, 76]], [[1, 81]], [[2, 74]]];
    for (let k = 0; k < 12; k++) {
      prog[k % 4].forEach((m, i) => p.play('pad', m, k * chord - 1.2 + i * 0.12, chord + 0.8, 0.36, { as: 'rhodes', attack: 2.4, release: 1.4, pan: (i - 1.5) * 0.12 }));
      notes[k].forEach(([t, m]) => p.play('chimes', m, k * chord + t + p.loose(0.05), 5, 0.34 + p.R() * 0.08, { release: 0.8, pan: p.loose(0.4) }));
    }
    return mixdown(p, { levels: { pad: [1, 0.6], chimes: [0.3, 0.8] }, space: { seconds: 4, damp: 3000 }, swell: [2, 12] });
  },

  // A tiny slow tune on small bells, and nothing else. 96 s.
  'music-box'(seed) {
    const beat = 0.8, bar = beat * 3, p = new Piece(bar * 40, seed);
    const tune = [[[0, 84, 2], [2, 88, 1]], [[0, 91, 3]], [[0, 88, 2], [2, 86, 1]], [[0, 84, 3]], [[0, 81, 2], [2, 84, 1]], [[0, 86, 3]], [[0, 79, 3]], [],
      [[0, 84, 2], [2, 88, 1]], [[0, 91, 2], [2, 93, 1]], [[0, 91, 3]], [[0, 88, 3]], [[0, 86, 2], [2, 84, 1]], [[0, 81, 2], [2, 79, 1]], [[0, 84, 3]], [], [], [], [], []];
    const low = [72, 76, 77, 72, 77, 79, 79, 0, 72, 76, 72, 81, 77, 79, 72, 0, 0, 0, 0, 0];
    for (let k = 0; k < 40; k++) {
      const t0 = k * bar, last = k % 20;
      tune[last].forEach(([b, m]) => {
        const t = t0 + b * beat + p.loose(0.02), v = 0.4 + p.R() * 0.08;
        p.play('glock', m, t, 4, v, { release: 0.6 });
        p.play('chimes', m, t, 4, v * 0.8, { release: 0.8 });
      });
      if (low[last]) p.play('chimes', low[last], t0 + p.loose(0.02), 4, 0.36, { release: 0.8, pan: -0.15 });
    }
    return mixdown(p, { levels: { glock: [0.5, 0.5], chimes: [0.8, 0.5] }, space: { seconds: 3, damp: 3600 }, swell: [0.5, 12] });
  },

  // 80 BPM, 32 bars = 96 s. Hazy Rhodes on worn tape, no drums.
  'lofi-electronic'(seed) {
    const beat = 0.75, bar = 3, bars = 32, p = new Piece(bar * bars, seed);
    const prog = [{ b: 45, v: [55, 60, 64, 71] }, { b: 41, v: [57, 60, 64, 67] }, { b: 36, v: [55, 59, 62, 64] }, { b: 43, v: [55, 59, 62, 69] }];
    const arp = [[1, 72, 71], [1.5, 76, 74], [2.5, 79, 79], [3.5, 76, 74]]; // beat, note, note over the G chord
    for (let k = 0; k < bars; k++) {
      const c = prog[k % 4], t0 = k * bar, section = Math.floor(k / 8);
      c.v.forEach((m, i) => p.play('rhodes', m, t0 + p.loose(0.015) + i * 0.02, bar * 0.92, 0.38 + p.R() * 0.06, { release: 0.3 }));
      c.v.slice(0, 3).forEach((m) => p.play('pad', m, t0 - 0.3, bar, 0.34, { as: 'rhodes', attack: 1, release: 0.6 }));
      p.play('bass', c.b, t0 + p.loose(0.008), beat * 2.4, 0.42, { release: 0.12 });
      if (section % 2 === 1) arp.slice(0, k % 2 ? 2 : 4).forEach(([b, m, g]) => p.play('vibes', k % 4 === 3 ? g : m, t0 + b * beat + p.loose(0.015), 1.6, 0.3 + p.R() * 0.08, { release: 0.3, pan: b % 1 ? 0.25 : -0.25 }));
    }
    return mixdown(p, { levels: { rhodes: [1, 0.3], pad: [0.6, 0.6], bass: [0.9, 0.03], vibes: [0.32, 0.7] }, space: { seconds: 2.4, damp: 3000 }, swell: [1, 6], wow: 0.5 });
  },

  // 80 BPM swing, 32 bars = 96 s. A quiet trio with vibraphone, late.
  'late-night-jazz'(seed) {
    const beat = 0.75, bar = 3, bars = 32, sw = 2 / 3, p = new Piece(bar * bars, seed);
    const prog = [{ w: [38, 45, 41, 42], v: [53, 57, 60, 64] }, { w: [43, 50, 47, 42], v: [53, 57, 59, 64] }, { w: [36, 43, 40, 38], v: [52, 55, 59, 62] }, { w: [45, 40, 43, 40], v: [55, 58, 61, 64] }];
    const tune = [[[1, 72, 1], [2 + sw, 76, 1.3]], [[0, 74, 3]], [[1, 71, 1], [2, 74, 2]], [[0, 73, 3]], [[0 + sw, 77, 1], [2, 76, 1], [3, 74, 1]], [[0, 71, 3]], [[1, 67, 1], [2, 71, 2]], [[0, 70, 1], [1, 69, 2.5]]];
    for (let k = 0; k < bars; k++) {
      const c = prog[k % 4], t0 = k * bar, section = Math.floor(k / 8);
      if (section === 2) c.w.forEach((m, i) => p.play('bass', m, t0 + i * beat + p.loose(0.008), beat * 0.95, 0.42 + p.R() * 0.06, { release: 0.08 }));
      else c.w.slice(0, 2).forEach((m, i) => p.play('bass', m, t0 + i * 2 * beat + p.loose(0.008), beat * 1.85, 0.44 + p.R() * 0.05, { release: 0.1 }));
      const at = [0, 1 + sw, 0, sw][k % 4];
      c.v.forEach((m, i) => p.play('rhodes', m, t0 + at * beat + p.loose() + i * 0.012, beat * (k % 2 ? 1.6 : 2.6), 0.36 + p.R() * 0.07, { release: 0.25 }));
      if (section % 2 === 1) tune[k % 8].forEach(([b, m, d]) => p.play('vibes', m, t0 + b * beat + p.loose(0.015), d * beat, 0.4 + p.R() * 0.08, { release: 0.3, pan: -0.15 }));
    }
    return mixdown(p, { levels: { rhodes: [0.9, 0.28], bass: [1, 0.05], vibes: [0.5, 0.5] }, space: { seconds: 1.9, damp: 3600 }, swell: [1, 6] });
  },

  // 72 BPM shuffle, 24 bars = 80 s. A slow 12-bar in A with a clean archtop guitar.
  'slow-blues'(seed) {
    const beat = 60 / 72, bar = beat * 4, sw = 2 / 3, p = new Piece(bar * 24, seed);
    const A = { r: 33, v: [55, 61, 64, 66] }, D = { r: 38, v: [54, 57, 60, 64] }, E = { r: 40, v: [56, 59, 62, 66] };
    const form = [A, D, A, A, D, D, A, A, E, D, A, E];
    const licks = {
      1: [[2, 64, 0.7], [2 + sw, 67, 0.4], [3, 69, 2]], 3: [[1, 72, 0.7], [1 + sw, 69, 0.4], [2, 67, 0.7], [2 + sw, 64, 2]],
      5: [[2, 69, 0.7], [2 + sw, 67, 0.4], [3, 66, 2]], 7: [[1, 64, 0.7], [1 + sw, 67, 0.4], [2, 69, 2.5]],
      9: [[2, 66, 0.7], [2 + sw, 64, 0.4], [3, 62, 1.5]], 10: [[2, 61, 0.7], [2 + sw, 64, 0.4], [3, 57, 2]],
    };
    for (let k = 0; k < 24; k++) {
      const c = form[k % 12], t0 = k * bar;
      c.v.forEach((m, i) => p.play('rhodes', m, t0 + p.loose() + i * 0.014, bar * 0.55, 0.36 + p.R() * 0.05, { release: 0.3 }));
      if (k % 2) c.v.slice(1).forEach((m, i) => p.play('rhodes', m, t0 + (2 + sw) * beat + p.loose() + i * 0.012, beat * 1.1, 0.28, { release: 0.2 }));
      [[0, 0, 1.6], [1 + sw, 0, 0.4], [2, 7, 1.6], [3 + sw, k % 2 ? 9 : 7, 0.4]].forEach(([b, iv, d]) => p.play('bass', c.r + iv, t0 + b * beat + p.loose(0.008), d * beat, d > 1 ? 0.45 : 0.3, { release: 0.1 }));
      (licks[k % 12] || []).forEach(([b, m, d]) => p.play('archtop', m + (k > 11 && k % 12 === 3 ? 12 : 0), t0 + b * beat + p.loose(0.015), d * beat, 0.42 + p.R() * 0.08, { release: 0.2, pan: -0.15 }));
    }
    return mixdown(p, { levels: { rhodes: [0.75, 0.3], bass: [1, 0.05], archtop: [0.8, 0.4] }, space: { seconds: 1.8, damp: 3600 }, swell: [1, 80 / 12] });
  },
};

// ---------- write ----------
const LOUDNESS = -23; // LUFS, the same as the other beds, so the mixer's levels still hold

function save(id, { L, R }) {
  const raw = Buffer.alloc(L.length * 8);
  for (let i = 0; i < L.length; i++) { raw.writeFloatLE(L[i], i * 8); raw.writeFloatLE(R[i], i * 8 + 4); }
  const tmp = path.join(os.tmpdir(), `${id}-${process.pid}.f32`);
  fs.writeFileSync(tmp, raw);
  const input = ['-f', 'f32le', '-ar', String(SR), '-ac', '2', '-i', tmp];
  // measure first, then turn the whole piece up or down by one fixed amount,
  // so quiet moments stay quiet
  const log = spawnSync(ffmpeg, ['-hide_banner', '-nostats', ...input, '-af', 'ebur128=peak=true', '-f', 'null', '-']).stderr.toString();
  const summary = log.slice(log.lastIndexOf('Summary:'));
  const lufs = Number(/I:\s+(-?[\d.]+) LUFS/.exec(summary)[1]);
  const peak = Number(/Peak:\s+(-?[\d.]+) dBFS/.exec(summary)[1]);
  const gain = Math.min(LOUDNESS - lufs, -1.5 - peak);
  fs.mkdirSync(OUT, { recursive: true });
  execFileSync(ffmpeg, ['-y', '-loglevel', 'error', ...input, '-af', `volume=${gain.toFixed(2)}dB`, '-b:a', '192k', path.join(OUT, `${id}.mp3`)]);
  fs.rmSync(tmp);
  console.log('wrote', id, `${(L.length / SR).toFixed(0)}s`, `loudness ${(lufs + gain).toFixed(1)}`, `peak ${(peak + gain).toFixed(1)}`);
}

module.exports = { ids: Object.keys(pieces) };

if (require.main === module) {
  const only = process.argv.slice(2);
  const unknown = only.filter((id) => !pieces[id]);
  if (unknown.length) { console.error('unknown piece:', unknown.join(', ')); process.exit(1); }
  for (const id of only.length ? only : Object.keys(pieces)) {
    const seed = [...id].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 11);
    save(id, pieces[id](seed));
  }
}
