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
  // Reimagined from Saxon's own guitar recording: G major / E minor, the
  // same unhurried ~1.4 s sway (84 BPM, two beats), simple fingerpicking.
  // G | Bm | Em | D, thumb on the bass, fingers on the top strings, a soft
  // strum now and then, and four bars where it thins to single notes.
  'acoustic-porch'(R) {
    const bpm = 84, beat = 60 / bpm, bar = beat * 4, bars = 24;
    const T = new Track(bar * bars);
    const G = new Track(bar * bars);
    const prog = [
      { bass: [43, 50], top: [59, 62, 67] }, // G: G D | B D G
      { bass: [47, 54], top: [59, 62, 66] }, // Bm: B F# | B D F#
      { bass: [40, 47], top: [59, 64, 67] }, // Em: E B | B E G
      { bass: [50, 45], top: [57, 62, 66] }, // D: D A | A D F#
    ];
    // eighth-note pattern within a bar: [eighth, which top string (0-2) or 'b0'/'b1' for bass]
    // about two notes a second, like the recording, each left to ring
    const pattern = [[0, 'b0'], [2, 1], [3, 2], [4, 'b1'], [6, 1], [7, 0]];
    for (let k = 0; k < bars; k++) {
      const c = chordAt(prog, k);
      const t0 = k * bar;
      const sparse = k >= 16 && k < 20;
      const swing = (e) => e * beat / 2 + (e % 2 ? beat * 0.04 : 0); // a gentle lilt on the off-beats
      if (k % 4 === 0 && !sparse) {
        // soft downstroke strum across the chord on the first beat
        [...c.bass.slice(0, 1), ...c.top].forEach((m, i) => G.put(acoustic(m, bar * 0.9, 0.5, R), t0 + i * 0.018 + human(R, 0.006), 0.16, 0.38 + i * 0.07));
      }
      for (const [e, which] of pattern) {
        if (sparse && e !== 0 && e !== 3 && e !== 6) continue;
        if (k % 4 === 0 && !sparse && e === 0) continue; // the strum covers it
        const isBass = typeof which === 'string';
        const m = isBass ? c.bass[+which[1]] : c.top[which];
        const vel = isBass ? 0.62 : 0.4 + R() * 0.12;
        G.put(acoustic(m, isBass ? beat * 2 : beat * 2.2, vel, R, isBass ? 0.25 : 0.35),
          t0 + swing(e) + human(R, 0.014), isBass ? 0.1 : 0.16, isBass ? 0.45 : 0.55 + (which - 1) * 0.08);
      }
    }
    // a small wooden room: warm the body, take the edge off the strings
    lowpassTrack(G, 5200);
    T.mix(reverb(G, 0.22, 0.7, 0.35));
    return finishMusic(T, 8.6, 6000);
  },

  // Three softer, warmer siblings of Porch Guitar (Saxon: "softer and less tinny").
  // C major, 76 BPM: C | Am | F | G.
  'nylon-evening'(R) {
    // Strummed, not picked: a slow waltz (3/4, 88 BPM) of soft thumb strums,
    // a fuller down-strum on 1 and two light up-brushes on 2 and 3. Cosy, warm.
    // C | Am | F | G, mid register.
    const beat = 60 / 88, bar = beat * 3, bars = 32;
    const T = new Track(bar * bars), G = new Track(bar * bars);
    const prog = [[48, 52, 55, 60, 64], [45, 52, 57, 60, 64], [41, 48, 53, 57, 60], [43, 50, 55, 59, 62]];
    for (let k = 0; k < bars; k++) {
      const c = chordAt(prog, k), t0 = k * bar, hush = k >= 20 && k < 24;
      c.forEach((m, i) => G.put(acoustic(m, bar * 1.1, 0.42, R, 0.1), t0 + i * 0.03 + human(R, 0.01), 0.12, 0.3 + i * 0.1));
      if (hush) continue; // just the down-strums for a few bars
      for (const b of [1, 2]) {
        const up = c.slice(2).reverse(); // an up-brush only catches the top strings
        up.forEach((m, i) => G.put(acoustic(m, beat * 1.3, 0.24, R, 0.1), t0 + b * beat + i * 0.022 + human(R, 0.012), 0.1, 0.7 - i * 0.1));
      }
    }
    lowpassTrack(G, 2400); lowpassTrack(G, 3800);
    T.mix(reverb(G, 0.28, 0.74, 0.45));
    return finishMusic(T, 7.5, 3600);
  },
  'morning-fingerpick'(R) {
    // A rolling arpeggio: six notes up and back down each bar in a lilting 6/8,
    // higher on the neck, brighter mood (but rounded off). 104 BPM dotted beat.
    // D | G | Bm | A | D | G | Em | A.
    const beat = 60 / 104, bar = beat * 2, bars = 64, step = bar / 6;
    const T = new Track(bar * bars), G = new Track(bar * bars);
    const prog = [[50, 62, 66, 69, 74], [43, 59, 62, 67, 71], [47, 62, 66, 71, 74], [45, 61, 64, 69, 73],
      [50, 62, 66, 69, 74], [43, 59, 62, 67, 71], [40, 59, 64, 67, 71], [45, 61, 64, 67, 69]];
    const order = [0, 1, 2, 3, 4, 2]; // bass, up the chord, and fall back
    for (let k = 0; k < bars; k++) {
      const c = chordAt(prog, k), t0 = k * bar, thin = k % 32 >= 24 && k % 32 < 28;
      order.forEach((n, e) => {
        if (thin && e % 3) return;
        const isBass = n === 0;
        G.put(acoustic(c[n], step * (isBass ? 5 : 3), isBass ? 0.42 : 0.3 + (e === 3 ? 0.06 : 0), R, 0.14),
          t0 + e * step + human(R, 0.01), isBass ? 0.1 : 0.12, isBass ? 0.42 : 0.3 + n * 0.1);
      });
    }
    lowpassTrack(G, 3000); lowpassTrack(G, 4500);
    T.mix(reverb(G, 0.32, 0.8, 0.4));
    return finishMusic(T, 10, 4200);
  },
  'guitar-lullaby'(R) {
    // A slow, simple melody on the low strings (60 BPM) over the odd bass note,
    // with soft bell-like harmonics at the end of each phrase. Dreamy, minor.
    // Am | Dm | E | Am | F | Dm | E | Am.
    const beat = 1, bar = 4, bars = 16;
    const T = new Track(bar * bars), G = new Track(bar * bars);
    const bassN = [45, 50, 40, 45, 41, 50, 40, 45];
    // melody per bar as [beat, midi, length in beats]
    const tune = [
      [[0, 57, 1.5], [1.5, 60, 0.5], [2, 64, 2]], [[0, 62, 1.5], [1.5, 60, 0.5], [2, 57, 2]],
      [[0, 56, 2], [2, 59, 2]], [[0, 57, 4]],
      [[0, 60, 1.5], [1.5, 64, 0.5], [2, 65, 2]], [[0, 64, 1], [1, 62, 1], [2, 60, 2]],
      [[0, 59, 2], [2, 56, 1], [3, 59, 1]], [[0, 57, 4]],
    ];
    for (let k = 0; k < bars; k++) {
      const t0 = k * bar, i = k % 8;
      G.put(acoustic(bassN[i], bar * 1.2, 0.45, R, 0.08), t0 + human(R, 0.01), 0.1, 0.45);
      if (k % 2 === 1) G.put(acoustic(bassN[i] + 7, bar * 0.6, 0.3, R, 0.08), t0 + 2 + human(R, 0.01), 0.07, 0.5);
      tune[i].forEach(([b, m, len]) => G.put(acoustic(m, len * beat, 0.4, R, 0.1), t0 + b * beat + human(R, 0.02), 0.15, 0.58));
      if (i === 3 || i === 7) [69, 76].forEach((m, j) => T.put(bell(m, 0.35), t0 + 2.5 + j * 0.6, 0.03, 0.35 + j * 0.3)); // harmonics
    }
    lowpassTrack(G, 2200); lowpassTrack(G, 3400);
    T.mix(reverb(G, 0.38, 0.84, 0.5));
    return finishMusic(reverb(T, 0.12), 12, 3400);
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
for (const [id, fn] of Object.entries(pieces)) {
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
  const extra = { 'nylon-evening': warm, 'morning-fingerpick': warm, 'guitar-lullaby': warm, 'acoustic-porch': 'highpass=f=85,highpass=f=85,equalizer=f=200:t=q:w=1.5:g=1.5,equalizer=f=450:t=q:w=1:g=-2,equalizer=f=2500:t=q:w=1:g=2,' }[id] || '';
  execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-i', wav, '-af', `${extra}loudnorm=I=${target}:TP=-2:LRA=20:linear=true`, '-ar', '44100', '-b:a', '160k', path.join(outDir, `${id}.mp3`)]);
  console.log('wrote', id, `${(t.N / SR).toFixed(0)}s`);
}
fs.rmSync(tmp, { recursive: true, force: true });
