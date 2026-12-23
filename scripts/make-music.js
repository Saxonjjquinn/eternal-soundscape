// Synthesises the music beds and the newer background sounds.
// Everything is generated from maths (oscillators, FM, Karplus-Strong strings,
// filtered noise), so it is original audio with no licensing strings attached.
//
// Every piece is written as an exact loop: notes that ring past the end wrap
// round to the start, and filters/reverb run over the loop twice so their
// state carries across the seam. Tempos are chosen so a whole number of bars
// fills the loop.
//
// Usage: node scripts/make-music.js [id ...]   (writes public/beds/<id>.mp3)

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const ffmpeg = require('../src/ffmpeg-path');

const SR = 44100;
const TAU = Math.PI * 2;
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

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

// ---------- track: a stereo loop buffer, all writes wrap ----------
class Track {
  constructor(seconds) {
    this.N = Math.round(seconds * SR);
    this.L = new Float32Array(this.N);
    this.R = new Float32Array(this.N);
  }
  // place a mono sample array at time t (seconds), pan 0 (left) .. 1 (right)
  put(arr, t, gain = 1, pan = 0.5) {
    const start = Math.round(t * SR);
    const gl = gain * Math.cos(pan * Math.PI / 2) * Math.SQRT2;
    const gr = gain * Math.sin(pan * Math.PI / 2) * Math.SQRT2;
    for (let j = 0; j < arr.length; j++) {
      const i = (((start + j) % this.N) + this.N) % this.N;
      this.L[i] += arr[j] * gl;
      this.R[i] += arr[j] * gr;
    }
  }
  mix(other, gain = 1) {
    for (let i = 0; i < this.N; i++) { this.L[i] += other.L[i] * gain; this.R[i] += other.R[i] * gain; }
    return this;
  }
}

// render a function of time into a sample array
function render(seconds, fn) {
  const n = Math.round(seconds * SR);
  const a = new Float32Array(n);
  for (let j = 0; j < n; j++) a[j] = fn(j / SR);
  return a;
}

// ---------- loop-aware filters ----------
function lowpassLoop(buf, hz) {
  const a = 1 - Math.exp((-TAU * hz) / SR);
  let y = 0;
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < buf.length; i++) { y += a * (buf[i] - y); if (pass) buf[i] = y; }
  }
  return buf;
}
function highpassLoop(buf, hz) {
  const a = 1 - Math.exp((-TAU * hz) / SR);
  let y = 0;
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < buf.length; i++) { y += a * (buf[i] - y); if (pass) buf[i] = buf[i] - y; }
  }
  return buf;
}
const lowpassTrack = (t, hz) => { lowpassLoop(t.L, hz); lowpassLoop(t.R, hz); return t; };
const highpassTrack = (t, hz) => { highpassLoop(t.L, hz); highpassLoop(t.R, hz); return t; };

// Freeverb-style reverb, run over the loop twice so the tail wraps cleanly.
function reverb(track, wet = 0.25, room = 0.82, damp = 0.25) {
  const combs = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
  const alls = [556, 441, 341, 225];
  const proc = (input, spread) => {
    const out = new Float32Array(input.length);
    const cb = combs.map((d) => ({ buf: new Float32Array(d + spread), i: 0, store: 0 }));
    const ab = alls.map((d) => ({ buf: new Float32Array(d + spread), i: 0 }));
    for (let pass = 0; pass < 2; pass++) {
      for (let n = 0; n < input.length; n++) {
        const x = input[n] * 0.015;
        let s = 0;
        for (const c of cb) {
          const y = c.buf[c.i];
          c.store = y * (1 - damp) + c.store * damp;
          c.buf[c.i] = x + c.store * room;
          c.i = (c.i + 1) % c.buf.length;
          s += y;
        }
        for (const a of ab) {
          const b = a.buf[a.i];
          a.buf[a.i] = s + b * 0.5;
          s = b - s;
          a.i = (a.i + 1) % a.buf.length;
        }
        if (pass) out[n] = s;
      }
    }
    return out;
  };
  const wl = proc(track.L, 0);
  const wr = proc(track.R, 23);
  for (let i = 0; i < track.N; i++) {
    track.L[i] = track.L[i] * (1 - wet * 0.5) + wl[i] * wet;
    track.R[i] = track.R[i] * (1 - wet * 0.5) + wr[i] * wet;
  }
  return track;
}

// ---------- instruments (each returns a mono sample array) ----------
const env = (t, att, decayRate, dur, rel) => {
  let e = t < att ? t / att : Math.exp(-(t - att) * decayRate);
  if (dur != null && t > dur) e *= Math.exp(-(t - dur) / rel);
  return e;
};

// soft electric piano (two-operator FM), mellow tine
function epiano(m, dur = 1, vel = 1) {
  const f = mtof(m);
  return render(dur + 0.6, (t) => {
    const e = env(t, 0.004, 1.1, dur, 0.12) * vel;
    const idx = 0.45 + 1.5 * Math.exp(-t * 4) * vel;
    return e * (Math.sin(TAU * f * t + idx * Math.sin(TAU * f * t)) + 0.14 * Math.sin(TAU * f * 4.01 * t) * Math.exp(-t * 5) + 0.05 * Math.sin(TAU * f * 7.02 * t) * Math.exp(-t * 8));
  });
}

// acoustic-style piano: slightly inharmonic partials, higher ones die faster
function piano(m, dur = 2, vel = 1) {
  const f = mtof(m);
  const parts = [1, 2, 3, 4, 5, 6].map((n) => ({ f: f * n * Math.sqrt(1 + 0.00035 * n * n), a: 1 / Math.pow(n, 1.6), d: 0.7 + 0.55 * n + f / 900 }));
  const len = Math.min(5, dur + 1.5);
  return render(len, (t) => {
    let s = 0;
    for (const p of parts) s += p.a * Math.exp(-t * p.d) * Math.sin(TAU * p.f * t);
    const atk = t < 0.003 ? t / 0.003 : 1;
    const off = t > dur ? Math.exp(-(t - dur) / 0.25) : 1;
    return s * atk * off * vel * 0.6;
  });
}

// round upright-style bass
function bass(m, dur = 0.5, vel = 1) {
  const f = mtof(m);
  return render(dur + 0.25, (t) => env(t, 0.01, 2.2, dur, 0.06) * vel * (Math.sin(TAU * f * t) + 0.28 * Math.sin(TAU * 2 * f * t) * Math.exp(-t * 4)));
}

// plucked string (Karplus-Strong)
function string(m, dur = 1, vel = 1, R = Math.random, bright = 0.5) {
  const f = mtof(m);
  const p = Math.max(2, Math.round(SR / f));
  const n = Math.round((dur + 0.4) * SR);
  const out = new Float32Array(n);
  const line = new Float32Array(p);
  let lp = 0;
  for (let i = 0; i < p; i++) { lp += (1 - bright) * ((R() * 2 - 1) - lp); line[i] = lp; }
  const loss = 0.4985 + 0.0013 * bright;
  let idx = 0;
  for (let j = 0; j < n; j++) {
    const nxt = (idx + 1) % p;
    const y = line[idx];
    line[idx] = (line[idx] + line[nxt]) * loss;
    idx = nxt;
    const t = j / SR;
    const off = t > dur ? Math.exp(-(t - dur) / 0.05) : 1;
    out[j] = y * vel * off;
  }
  return out;
}

// warm pad: a few harmonics, slow attack and release
function pad(m, dur, vel = 1, bright = 4) {
  const f = mtof(m);
  return render(dur + 1.4, (t) => {
    const a = Math.min(1, t / 0.6) * (t > dur ? Math.exp(-(t - dur) / 0.5) : 1);
    let s = 0;
    for (let n = 1; n <= bright; n++) s += (Math.sin(TAU * f * n * t * 0.998) + Math.sin(TAU * f * n * t * 1.002)) / (n * n);
    return s * a * vel * 0.4;
  });
}

// mallet/vibes-like soft bell
function bell(m, vel = 1) {
  const f = mtof(m);
  return render(2.5, (t) => vel * Math.exp(-t * 1.8) * Math.min(1, t / 0.003) * (Math.sin(TAU * f * t) + 0.2 * Math.sin(TAU * f * 4 * t) * Math.exp(-t * 6)) * (1 + 0.15 * Math.sin(TAU * 5 * t)));
}

// drums
function kick(R, vel = 1) {
  let ph = 0;
  return render(0.35, (t) => { ph += TAU * (44 + 70 * Math.exp(-t * 32)) / SR; return Math.sin(ph) * Math.exp(-t * 10) * vel; });
}
function hat(R, vel = 1, len = 0.05) {
  let prev = 0;
  return render(len * 2, (t) => { const w = R() * 2 - 1; const y = w - prev; prev = w; return y * Math.exp(-t / len * 4) * vel * 0.5; });
}
function brush(R, vel = 1, len = 0.22) {
  let lo = 0;
  return render(len * 1.6, (t) => {
    const w = R() * 2 - 1;
    lo += 0.25 * (w - lo);
    const e = Math.min(1, t / 0.012) * Math.exp(-t / len * 3.2);
    return (w - lo) * e * vel * 0.6;
  });
}
function rim(R, vel = 1) {
  return render(0.08, (t) => (Math.sin(TAU * 1750 * t) * 0.6 + (R() * 2 - 1) * 0.4) * Math.exp(-t * 70) * vel);
}

// background textures
function vinyl(track, R, crackle = 0.6, hiss = 0.004) {
  for (let i = 0; i < track.N; i++) {
    const h = (R() * 2 - 1) * hiss;
    track.L[i] += h; track.R[i] += h * 0.9;
  }
  const pops = Math.round((track.N / SR) * 9 * crackle);
  for (let k = 0; k < pops; k++) {
    const amp = 0.04 * Math.pow(R(), 3);
    track.put(render(0.003 + R() * 0.004, (t) => (R() * 2 - 1) * Math.exp(-t * 900) * amp), R() * track.N / SR, 1, R());
  }
  return track;
}

// ---------- helpers for writing music ----------
// Shaped after Saxon's reference edits: no real beat, a warm sustained bed
// carrying the harmony, slow swells (about every 6 s), very little above 2 kHz.
function padBed(track, chords, barLen, gain = 0.07, lp = 1000) {
  const bed = new Track(track.N / SR);
  chords.forEach((v, k) => v.forEach((m, i) => bed.put(pad(m, barLen + 0.3, 0.8, 3), k * barLen, gain, 0.25 + i * 0.17)));
  lowpassTrack(bed, lp);
  return track.mix(bed);
}
function finishMusic(track, swellPeriod, lp = 5000) {
  for (let i = 0; i < track.N; i++) {
    const g = 0.78 + 0.22 * Math.sin((TAU * i) / (SR * swellPeriod));
    track.L[i] *= g; track.R[i] *= g;
  }
  return lowpassTrack(track, lp);
}
const human = (R, amt = 0.012) => (R() - 0.5) * amt;
function chordAt(prog, bar) { return prog[bar % prog.length]; }


// The same soft, slow house feel as Lo-fi Jazz House, with a different key,
// tempo and colour: a held chord every two bars, the odd answer note, a round
// bass note per bar, a pulse you feel more than hear, a warm pad underneath.
function slowHouse(R, { bpm, prog, keys = 'epiano', answer = 'epiano', rim: useRim = false, keysLp = 4200, swell = 6.4, bars = 32 }) {
  const beat = 60 / bpm, bar = beat * 4;
  const T = new Track(bar * bars);
  const K = new Track(bar * bars);
  const chords = prog.flatMap((c) => [c, c]); // each chord lasts two bars
  const voice = (m, d, v) => (keys === 'piano' ? piano(m, d, v) : epiano(m, d, v));
  for (let k = 0; k < bars; k++) {
    const c = chordAt(chords, k);
    const t0 = k * bar;
    const quiet = k >= 24 && k < 28;
    if (k % 2 === 0) c.v.forEach((m, i) => K.put(voice(m, bar * 1.6, 0.4), t0 + human(R) + i * (keys === 'piano' ? 0.05 : 0.012), keys === 'piano' ? 0.34 : 0.26, 0.35 + i * 0.1));
    else if (R() < 0.5) {
      const top = c.v[3] + 12;
      const note = answer === 'bell' ? bell(top, 0.5) : answer === 'string' ? string(top - 12, 0.8, 0.5, R, 0.25) : epiano(top, beat, 0.25);
      K.put(note, t0 + (R() < 0.5 ? 2.5 : 1.5) * beat, answer === 'bell' ? 0.05 : answer === 'string' ? 0.12 : 0.07, 0.3 + R() * 0.4);
    }
    T.put(bass(c.b, bar * 0.8, 0.7), t0 + human(R, 0.006), 0.2, 0.5);
    if (!quiet) {
      for (let b = 0; b < 4; b++) T.put(kick(R, 0.6), t0 + b * beat, 0.08, 0.5);
      if (useRim && k % 2 === 1) T.put(rim(R, 0.5), t0 + 2 * beat + human(R, 0.01), 0.025, 0.6);
    }
  }
  lowpassTrack(K, keysLp);
  T.mix(reverb(K, 0.35));
  padBed(T, Array.from({ length: bars }, (_, k) => chordAt(chords, k).v), bar, 0.035);
  vinyl(T, R, 0.3, 0.002);
  return finishMusic(reverb(T, 0.18), swell);
}

// Steel-string acoustic guitar: Karplus-Strong string with a pick-position
// comb (softer, rounder fingertip tone) and a touch of detune between the
// two halves of the pluck so it isn't a pure synth line.
function acoustic(m, dur = 2, vel = 1, R = Math.random, bright = 0.35) {
  const a = string(m, dur, vel, R, bright);
  const b = string(m + 0.04, dur, vel * 0.5, R, bright + 0.1);
  const d = Math.round(SR / mtof(m) * 0.18); // plucked about a fifth of the way along
  const out = new Float32Array(a.length);
  for (let j = 0; j < a.length; j++) {
    const s = a[j] + b[j];
    out[j] = s - 0.6 * (j >= d ? a[j - d] + b[j - d] : 0);
  }
  return out;
}

// Guitar helpers for the four guitar pieces. Each piece has its own rhythm;
// these only place notes. dir 'down' strums low to high, 'up' high to low.
function strum(track, notes, t, { dir = 'down', vel = 0.4, gap = 0.028, dur = 1.5, gain = 0.12, bright = 0.12, R } = {}) {
  const ns = dir === 'up' ? [...notes].reverse() : notes;
  ns.forEach((m, i) => track.put(acoustic(m, dur, vel * (1 - i * 0.05), R, bright), t + i * gap + human(R, 0.006), gain, 0.3 + (notes.indexOf(m) / notes.length) * 0.4));
}
function pluck(track, m, t, { vel = 0.4, dur = 1.2, gain = 0.14, bright = 0.14, pan = 0.5, R } = {}) {
  track.put(acoustic(m, dur, vel, R, bright), t, gain, pan);
}
function guitarFinish(T, G, { lp = 2800, room = 0.28, swell = 9 } = {}) {
  lowpassTrack(G, lp); lowpassTrack(G, lp * 1.5);
  T.mix(reverb(G, room, 0.78, 0.45));
  return finishMusic(T, swell, lp * 1.4);
}

// ---------- the pieces ----------
const pieces = {
  // 120 BPM, 32 bars = 64 s. Fmaj9 | Em9 | Dm9 | Cmaj9, two bars each.
  // Minimal: one held chord, one bass note per bar, a faint pulse.
  'lofi-jazz-house'(R) {
    const beat = 0.5, bar = beat * 4, bars = 32;
    const T = new Track(bar * bars);
    const keys = new Track(bar * bars);
    const prog = [
      { b: 41, v: [57, 60, 64, 67] }, { b: 41, v: [57, 60, 64, 67] },
      { b: 40, v: [55, 59, 62, 66] }, { b: 40, v: [55, 59, 62, 66] },
      { b: 38, v: [53, 57, 60, 64] }, { b: 38, v: [53, 57, 60, 64] },
      { b: 36, v: [52, 55, 59, 62] }, { b: 36, v: [52, 55, 59, 62] },
    ];
    for (let k = 0; k < bars; k++) {
      const c = chordAt(prog, k);
      const t0 = k * bar;
      const quiet = k >= 24 && k < 28; // pulse drops out for a moment
      if (k % 2 === 0) c.v.forEach((m, i) => keys.put(epiano(m, bar * 1.6, 0.4), t0 + human(R) + i * 0.012, 0.26, 0.35 + i * 0.1));
      else if (R() < 0.5) keys.put(epiano(c.v[3] + 12, beat, 0.25), t0 + 2.5 * beat, 0.07, 0.65); // a single soft answer note
      T.put(bass(c.b, bar * 0.8, 0.7), t0 + human(R, 0.006), 0.2, 0.5);
      if (!quiet) {
        for (let b = 0; b < 4; b++) T.put(kick(R, 0.6), t0 + b * beat, 0.08, 0.5); // a pulse you feel more than hear
      }
    }
    lowpassTrack(keys, 4200);
    T.mix(reverb(keys, 0.35));
    padBed(T, Array.from({ length: bars }, (_, k) => chordAt(prog, k).v), bar, 0.035);
    vinyl(T, R, 0.3, 0.002);
    return finishMusic(reverb(T, 0.18), 6.4);
  },

  // Siblings of Lo-fi Jazz House (Saxon loves its soft slowness).
  // ----- four soft acoustic guitar pieces, each with its own rhythm -----
  // Reimagined from Saxon's guitar (G major / E minor, unhurried).
  // FOLK PICKING (4/4, 92 BPM): Travis style. The thumb alternates two bass
  // notes on every beat (boom-boom-boom-boom) while the fingers "pinch" the top
  // string on 1 and answer on the off-beats of 2 and 4 (syncopated).
  'acoustic-porch'(R) {
    const beat = 60 / 92, bar = beat * 4, bars = 28;
    const T = new Track(bar * bars), G = new Track(bar * bars);
    const prog = [ // bass pair, top notes
      { b: [43, 50], t: [59, 62, 67] }, { b: [43, 50], t: [59, 62, 67] },
      { b: [40, 47], t: [59, 64, 67] }, { b: [40, 47], t: [59, 64, 67] },
      { b: [48, 55], t: [60, 64, 67] }, { b: [50, 45], t: [57, 62, 66] },
      { b: [43, 50], t: [59, 62, 67] }, { b: [50, 45], t: [57, 62, 66] }];
    for (let k = 0; k < bars; k++) {
      const c = chordAt(prog, k), t0 = k * bar, quiet = k % 14 >= 10 && k % 14 < 12;
      for (let b = 0; b < 4; b++) pluck(G, c.b[b % 2], t0 + b * beat + human(R, 0.01), { vel: 0.5 - (b % 2) * 0.08, dur: beat * 1.1, gain: 0.1, bright: 0.1, pan: 0.42, R });
      if (quiet) continue;
      pluck(G, c.t[2], t0 + human(R, 0.01), { vel: 0.42, dur: beat * 2, R, pan: 0.62 });            // pinch on 1
      pluck(G, c.t[1], t0 + 1.5 * beat + human(R, 0.012), { vel: 0.34, dur: beat * 1.5, R, pan: 0.58 }); // and of 2
      pluck(G, c.t[0], t0 + 2.5 * beat + human(R, 0.012), { vel: 0.3, dur: beat * 1.2, R, pan: 0.55 });
      pluck(G, c.t[k % 2 ? 2 : 1], t0 + 3.5 * beat + human(R, 0.012), { vel: 0.34, dur: beat * 1.5, R, pan: 0.6 }); // and of 4
    }
    return guitarFinish(T, G, { lp: 3000, room: 0.24, swell: 8.6 });
  },

  // BOSSA NOVA (4/4, 132 BPM, felt in two): thumb on the root and fifth on
  // beats 1 and 3, soft chord "plucks" on the off-beats in the classic
  // two-bar pattern. Jazzy, gentle, nylon-dark. Cmaj7 | Am7 | Dm7 | G7.
  'nylon-evening'(R) {
    const beat = 60 / 132, bar = beat * 4, bars = 32;
    const T = new Track(bar * bars), G = new Track(bar * bars);
    const prog = [{ b: [36, 43], v: [59, 64, 67] }, { b: [45, 40], v: [60, 64, 67] }, { b: [38, 45], v: [60, 65, 69] }, { b: [43, 38], v: [59, 62, 65] }];
    // chord hits in eighths over two bars: 1  &2  &3 | 2  &3  &4 (a bossa shape)
    const hits = [[0], [3, 5], [1, 4, 6]]; // bar A, bar B (eighths), plus a variation
    for (let k = 0; k < bars; k++) {
      const c = chordAt(prog, Math.floor(k / 2)), t0 = k * bar, thin = k >= 24 && k < 28;
      pluck(G, c.b[0], t0 + human(R, 0.008), { vel: 0.5, dur: beat * 1.8, gain: 0.11, bright: 0.08, pan: 0.45, R });
      pluck(G, c.b[1], t0 + 2 * beat + human(R, 0.008), { vel: 0.44, dur: beat * 1.8, gain: 0.11, bright: 0.08, pan: 0.45, R });
      if (thin) continue;
      const pattern = k % 2 === 0 ? [0, 3, 5] : (R() < 0.7 ? [2, 5] : [1, 4, 6]);
      pattern.forEach((e) => strum(G, c.v, t0 + e * beat / 2 + human(R, 0.008), { vel: 0.3, gap: 0.006, dur: beat * 0.9, gain: 0.11, bright: 0.08, R }));
    }
    return guitarFinish(T, G, { lp: 2300, room: 0.26, swell: 7.2 });
  },

  // WALTZ STRUM (3/4, 96 BPM): bass note on 1, two soft brushes on 2 and 3
  // (boom-strum-strum), with an up-brush pick-up at the end of every fourth bar.
  // Swaying, cosy. D | G | A | D | Bm | G | A | D.
  'morning-fingerpick'(R) {
    const beat = 60 / 96, bar = beat * 3, bars = 40;
    const T = new Track(bar * bars), G = new Track(bar * bars);
    const prog = [[50, [62, 66, 69]], [43, [62, 67, 71]], [45, [61, 64, 69]], [50, [62, 66, 69]],
      [47, [62, 66, 71]], [43, [62, 67, 71]], [45, [61, 64, 69]], [50, [62, 66, 69]]];
    for (let k = 0; k < bars; k++) {
      const [bassN, top] = chordAt(prog, k), t0 = k * bar, hush = k >= 28 && k < 32;
      pluck(G, bassN, t0 + human(R, 0.01), { vel: 0.52, dur: bar, gain: 0.12, bright: 0.1, pan: 0.42, R });
      if (hush) { pluck(G, top[2], t0 + beat * 1.5, { vel: 0.3, dur: bar, R, pan: 0.6 }); continue; }
      strum(G, top, t0 + beat + human(R, 0.01), { dir: 'down', vel: 0.32, gap: 0.03, dur: beat * 0.95, gain: 0.1, R });
      strum(G, top, t0 + 2 * beat + human(R, 0.01), { dir: 'down', vel: 0.26, gap: 0.03, dur: beat * 0.95, gain: 0.1, R });
      if (k % 4 === 3) strum(G, top, t0 + 2.5 * beat, { dir: 'up', vel: 0.2, gap: 0.02, dur: beat * 0.6, gain: 0.09, R });
    }
    return guitarFinish(T, G, { lp: 2700, room: 0.3, swell: 7.5 });
  },

  // FREE TIME (no steady beat): single notes on the low strings, each left to
  // ring out, with uneven pauses between phrases, and soft harmonics now and
  // then. Like someone playing quietly to themselves. A minor.
  'guitar-lullaby'(R) {
    const len = 72;
    const T = new Track(len), G = new Track(len);
    const phrases = [[57, 60, 64, 62], [60, 59, 57], [52, 55, 57], [64, 62, 60, 59, 57], [53, 57, 60], [52, 56, 59, 57]];
    const roots = [45, 45, 40, 45, 41, 40];
    let t = 0.5, p = 0;
    while (t < len - 4) {
      const ph = phrases[p % phrases.length];
      pluck(G, roots[p % roots.length], t, { vel: 0.46, dur: 4, gain: 0.1, bright: 0.06, pan: 0.45, R });
      let u = t + 0.4 + R() * 0.3;
      ph.forEach((m, i) => {
        const last = i === ph.length - 1;
        pluck(G, m, u, { vel: 0.36 + R() * 0.08, dur: last ? 3.5 : 1.6, gain: 0.15, bright: 0.09, pan: 0.58, R });
        u += (last ? 0 : 0.55 + R() * 0.7); // rubato: notes don't fall on a grid
      });
      if (p % 2 === 1) [69, 76].forEach((m, j) => T.put(bell(m, 0.3), u + 1.2 + j * 0.7, 0.028, 0.35 + j * 0.3));
      t = u + 2.6 + R() * 2.2; // a breath before the next phrase
      p++;
    }
    return guitarFinish(reverb(T, 0.1), G, { lp: 2200, room: 0.38, swell: 12 });
  },

  // 112 BPM in C: Dm9 | G13 | Cmaj9 | Am9, with a soft vibes answer.
  'sunset-house'(R) {
    return slowHouse(R, { bpm: 112, answer: 'bell', swell: 6.8, prog: [
      { b: 38, v: [53, 57, 60, 64] }, { b: 43, v: [53, 57, 59, 64] }, { b: 36, v: [52, 55, 59, 62] }, { b: 45, v: [55, 59, 60, 64] }] });
  },
  // 108 BPM in A minor: Am9 | Fmaj9 | Cmaj9 | G6/9, with a faint rim now and then.
  'midnight-house'(R) {
    return slowHouse(R, { bpm: 108, rim: true, keysLp: 3600, swell: 7.2, prog: [
      { b: 45, v: [55, 59, 60, 64] }, { b: 41, v: [57, 60, 64, 67] }, { b: 36, v: [52, 55, 59, 62] }, { b: 43, v: [57, 59, 62, 64] }] });
  },
  // 104 BPM in F: Bbmaj9 | Am7 | Gm9 | C9sus, on soft felt piano.
  'window-seat'(R) {
    return slowHouse(R, { bpm: 104, keys: 'piano', keysLp: 2600, swell: 6, prog: [
      { b: 46, v: [57, 60, 62, 65] }, { b: 45, v: [55, 60, 64, 67] }, { b: 43, v: [53, 57, 58, 62] }, { b: 36, v: [55, 58, 62, 65] }] });
  },
  // 114 BPM in Eb: Ebmaj9 | Cm9 | Fm9 | Bb13, with a little plucked guitar answer.
  'golden-hour'(R) {
    return slowHouse(R, { bpm: 114, answer: 'string', swell: 6.6, prog: [
      { b: 39, v: [55, 58, 62, 65] }, { b: 36, v: [51, 55, 58, 62] }, { b: 41, v: [56, 60, 63, 67] }, { b: 46, v: [56, 60, 62, 67] }] });
  },

  // 60 BPM, 16 bars = 64 s. Quiet piano: a slow broken chord and one or two melody notes a bar.
  'classical-piano'(R) {
    const beat = 1, bar = 4, bars = 16;
    const T = new Track(bar * bars);
    // C | Am | F | G | C/E | F | Dm7 | G
    const prog = [
      { tones: [48, 55, 64, 55], mel: [72, 76, 79] },
      { tones: [45, 52, 60, 52], mel: [69, 72, 76] },
      { tones: [41, 48, 57, 48], mel: [69, 72, 77] },
      { tones: [43, 50, 59, 50], mel: [71, 74, 79] },
      { tones: [40, 48, 55, 48], mel: [72, 76, 79] },
      { tones: [41, 48, 57, 48], mel: [69, 72, 77] },
      { tones: [38, 45, 53, 45], mel: [69, 72, 74] },
      { tones: [43, 50, 59, 50], mel: [71, 74, 77] },
    ];
    let last = 76;
    for (let k = 0; k < bars; k++) {
      const c = chordAt(prog, k);
      const t0 = k * bar;
      c.tones.forEach((m, i) => T.put(piano(m, bar - i + 0.3, i === 0 ? 0.7 : 0.45), t0 + i * beat + human(R, 0.03), 0.12, 0.38 + i * 0.05));
      const times = k % 4 === 3 ? [0] : R() < 0.6 ? [0] : [0, 2.5];
      times.forEach((tb, i) => {
        const options = [...c.mel].sort((a, b) => Math.abs(a - last) - Math.abs(b - last));
        const m = options[Math.floor(R() * 2)];
        last = m;
        const d = (times[i + 1] ?? 4) - tb;
        T.put(piano(m, d * beat + 0.4, 0.55), t0 + tb * beat + human(R, 0.03), 0.17, 0.6);
      });
    }
    padBed(T, Array.from({ length: bars }, (_, k) => chordAt(prog, k).tones.slice(1, 3).map((m) => m + 12)), bar, 0.05, 900);
    return finishMusic(reverb(T, 0.42, 0.87, 0.35), 6.4, 5500);
  },

  // 80 BPM, 20 bars = 60 s. Am9 | Fmaj7 | Cmaj7 | G6: a hazy pad, a few soft notes, a faint heartbeat kick.
  'lofi-electronic'(R) {
    const beat = 0.75, bar = beat * 4, bars = 20;
    const T = new Track(bar * bars);
    const pads = new Track(bar * bars);
    const prog = [
      { b: 45, v: [60, 64, 67, 71] },
      { b: 41, v: [57, 60, 64, 65] },
      { b: 36, v: [55, 59, 60, 64] },
      { b: 43, v: [55, 59, 62, 64] },
    ];
    for (let k = 0; k < bars; k++) {
      const c = chordAt(prog, k);
      const t0 = k * bar;
      c.v.forEach((m, i) => pads.put(pad(m, bar - 0.2, 0.7, 2), t0, 0.1, 0.3 + i * 0.13));
      T.put(bass(c.b, bar * 0.7, 0.6), t0, 0.18, 0.5);
      // two or three soft notes per bar, never busy
      const spots = [0, 1.5, 2, 3].filter(() => R() < 0.55).slice(0, 3);
      spots.forEach((b) => T.put(epiano(c.v[Math.floor(R() * 4)] + 12, 0.5, 0.35), t0 + b * beat + human(R, 0.01), 0.11, 0.3 + R() * 0.4));
      if (k % 5 !== 4) {
        T.put(kick(R, 0.6), t0, 0.08, 0.5);
      }
    }
    lowpassTrack(pads, 1600);
    T.mix(pads);
    vinyl(T, R, 0.5, 0.003);
    return finishMusic(reverb(T, 0.3), 6);
  },

  // 80 BPM, 20 bars = 60 s. Dm9 | G13 | Cmaj9 | A7b9 in a slow two-feel, brushes barely there.
  'late-night-jazz'(R) {
    const beat = 0.75, bar = beat * 4, bars = 20, sw = 2 / 3;
    const T = new Track(bar * bars);
    const keys = new Track(bar * bars);
    const prog = [
      { two: [38, 45], v: [53, 57, 60, 64] },
      { two: [43, 38], v: [53, 57, 59, 64] },
      { two: [36, 43], v: [52, 55, 59, 62] },
      { two: [45, 40], v: [55, 58, 61, 64] },
    ];
    for (let k = 0; k < bars; k++) {
      const c = chordAt(prog, k);
      const t0 = k * bar;
      c.two.forEach((m, i) => T.put(bass(m, beat * 1.8, 0.75), t0 + i * 2 * beat + human(R, 0.01), 0.22, 0.45));
      const at = R() < 0.5 ? 0 : 1 + sw;
      c.v.forEach((m, i) => keys.put(epiano(m, beat * 2.2, 0.38), t0 + at * beat + human(R) + i * 0.012, 0.26, 0.6 + i * 0.05));
      for (let b = 0; b < 4; b++) T.put(brush(R, 0.3, 0.55), t0 + b * beat, 0.012, 0.4); // the faintest brush swish
    }
    lowpassTrack(keys, 4200);
    T.mix(reverb(keys, 0.32));
    padBed(T, Array.from({ length: bars }, (_, k) => chordAt(prog, k).v), bar, 0.03);
    vinyl(T, R, 0.2, 0.002);
    return finishMusic(reverb(T, 0.2), 6);
  },

  // 72 BPM, 24 bars = 80 s. A slow 12-bar in A: held chords, a soft bass note, a rare guitar phrase.
  'slow-blues'(R) {
    const beat = 60 / 72, bar = beat * 4, bars = 24, sw = 2 / 3;
    const T = new Track(bar * bars);
    const keys = new Track(bar * bars);
    const A = { r: 45, v: [55, 61, 64, 67] };
    const D = { r: 50, v: [54, 57, 60, 62] };
    const E = { r: 52, v: [56, 59, 62, 64] };
    const form = [A, A, A, A, D, D, A, A, E, D, A, E];
    const pent = [69, 72, 74, 76, 79, 81];
    for (let k = 0; k < bars; k++) {
      const c = form[k % 12];
      const t0 = k * bar;
      if (k === 0 || form[(k + 11) % 12] !== c || k % 2 === 0) c.v.forEach((m, i) => keys.put(epiano(m, bar * 0.95, 0.35), t0 + human(R) + i * 0.015, 0.13, 0.6));
      T.put(string(c.r - 12, beat * 1.5, 0.7, R, 0.3), t0 + human(R, 0.01), 0.22, 0.4);
      T.put(string(c.r - 5, beat * 0.8, 0.5, R, 0.3), t0 + (2 + sw) * beat + human(R, 0.01), 0.16, 0.4);
      if (k % 4 === 1 && R() < 0.8) {
        let i = 1 + Math.floor(R() * 3);
        for (let q = 0; q < 2 + Math.floor(R() * 2); q++) {
          i = Math.max(0, Math.min(pent.length - 1, i + (R() < 0.6 ? -1 : 1)));
          T.put(string(pent[i], beat * 1.2, 0.6, R, 0.45), t0 + (2 + q * sw * 1.5) * beat + human(R, 0.015), 0.12, 0.66);
        }
      }
    }
    lowpassTrack(keys, 2200);
    T.mix(reverb(keys, 0.3));
    padBed(T, Array.from({ length: bars }, (_, k) => form[k % 12].v), bar, 0.05);
    vinyl(T, R, 0.2, 0.002);
    return finishMusic(reverb(T, 0.25), 80 / 12);
  },

  // ---------- background sounds ----------
  'distant-birds'(R) {
    // just the birds, no air or hiss underneath
    const T = new Track(60);
    const birds = new Track(60);
    for (let k = 0; k < 22; k++) {
      const t = R() * 60;
      const base = 2600 + R() * 2400;
      const pan = R();
      const reps = 1 + Math.floor(R() * 4);
      for (let q = 0; q < reps; q++) {
        const d = 0.07 + R() * 0.06;
        const f1 = base * (1.1 + R() * 0.35);
        let ph = 0;
        birds.put(render(d, (tt) => { const x = tt / d; ph += TAU * (base + (f1 - base) * Math.sin(x * Math.PI / 2)) / SR; return Math.sin(ph) * Math.sin(Math.PI * x) ** 2; }), t + q * (0.14 + R() * 0.06), 0.05, pan);
      }
    }
    lowpassTrack(birds, 4200); // distance takes the edge off
    reverb(birds, 0.55, 0.88, 0.4);
    return T.mix(birds);
  },

  'fan-hum'(R) {
    const T = new Track(60);
    let b = 0;
    for (let i = 0; i < T.N; i++) {
      b = (b + 0.02 * (R() * 2 - 1)) / 1.02;
      const w = R() * 2 - 1;
      T.L[i] = b * 3 + w * 0.05;
      b = (b + 0.02 * (R() * 2 - 1)) / 1.02;
      T.R[i] = b * 3 + R() * 0.1 - 0.05;
    }
    lowpassTrack(T, 900);
    // blade whoosh: a gentle 10 Hz flutter, and a faint motor hum
    for (let i = 0; i < T.N; i++) {
      const t = i / SR;
      const flutter = 1 + 0.06 * Math.sin(TAU * 10 * t);
      const hum = 0.012 * Math.sin(TAU * 100 * t) + 0.005 * Math.sin(TAU * 200 * t);
      T.L[i] = T.L[i] * flutter + hum;
      T.R[i] = T.R[i] * flutter + hum;
    }
    return T;
  },
};

// ---------- write ----------
function writeWav(file, L, R) {
  let peak = 0;
  for (let i = 0; i < L.length; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  const g = 0.8 / (peak || 1);
  const data = Buffer.alloc(L.length * 4);
  for (let i = 0; i < L.length; i++) {
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, L[i] * g)) * 32767), i * 4);
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, R[i] * g)) * 32767), i * 4 + 2);
  }
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(2, 22);
  h.writeUInt32LE(SR, 24); h.writeUInt32LE(SR * 4, 28); h.writeUInt16LE(4, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([h, data]));
}

const outDir = path.join(__dirname, '..', 'public', 'beds');
fs.mkdirSync(outDir, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'music-'));
const only = process.argv.slice(2);
const RECORDED = require('./make-recorded-music').ids; // real instruments now
for (const [id, fn] of Object.entries(pieces)) {
  if (RECORDED.includes(id)) continue;
  if (only.length && !only.includes(id)) continue;
  const seed = [...id].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 11);
  const t = fn(rng(seed));
  const wav = path.join(tmp, `${id}.wav`);
  writeWav(wav, t.L, t.R);
  // loudnorm in linear mode keeps the dynamics of the music intact
  // faint sounds sit lower so they stay in the distance
  const target = { 'distant-birds': -28 }[id] || -23;
  // a guitar body: low wooden resonances, a little less boxiness, soft top end
  const warm = 'highpass=f=80,highpass=f=80,equalizer=f=230:t=q:w=1.4:g=2,equalizer=f=2600:t=q:w=1.2:g=-3,equalizer=f=5000:t=q:w=1:g=-4,';
  const extra = { 'nylon-evening': warm, 'morning-fingerpick': warm, 'guitar-lullaby': warm, 'acoustic-porch': warm }[id] || '';
  execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-i', wav, '-af', `${extra}loudnorm=I=${target}:TP=-2:LRA=20:linear=true`, '-ar', '44100', '-b:a', '160k', path.join(outDir, `${id}.mp3`)]);
  console.log('wrote', id, `${(t.N / SR).toFixed(0)}s`);
}
fs.rmSync(tmp, { recursive: true, force: true });
