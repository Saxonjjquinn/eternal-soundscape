// Takes background noise out of a recording, on the person's own device: the
// recording is never sent anywhere for this. Uses RNNoise, a small neural
// network trained to tell voices from noise (see vendor/rnnoise).
import createRNNoise from '/vendor/rnnoise/rnnoise.js';

const RATE = 48000; // the only rate RNNoise understands
const FRAME = 480; // it works in 10 ms frames, and its output is one frame late
// Some of the original stays underneath, so giggles and whispers the model
// mistakes for noise get quieter instead of vanishing.
const KEEP = 0.15;

let loading;
const load = () => (loading = loading || createRNNoise({ locateFile: (f) => `/vendor/rnnoise/${f}` }).catch((e) => { loading = null; throw e; }));

async function resample(pcm, from, to) {
  const off = new OfflineAudioContext(1, Math.max(1, Math.round((pcm.length * to) / from)), to);
  const buf = off.createBuffer(1, pcm.length, from);
  buf.copyToChannel(pcm, 0);
  const src = off.createBufferSource();
  src.buffer = buf;
  src.connect(off.destination);
  src.start();
  return (await off.startRendering()).getChannelData(0);
}

// Level of the louder moments (the 90th percentile of 50 ms pieces), in dB.
function loudDb(pcm, rate) {
  const n = Math.floor(rate / 20), e = [];
  for (let i = 0; i + n <= pcm.length; i += n) {
    let s = 0;
    for (let j = i; j < i + n; j++) s += pcm[j] * pcm[j];
    e.push(s / n);
  }
  e.sort((a, b) => a - b);
  return 10 * Math.log10((e[Math.floor(e.length * 0.9)] || 0) + 1e-12);
}

/** Cleans mono samples. Resolves to { pcm, lostDb }: same length, and how much quieter the loud parts became. */
export async function cleanVoice(pcm, rate) {
  const M = await load();
  const x = await resample(pcm, rate, RATE);
  const y = new Float32Array(x.length);
  const state = M._rnnoise_create();
  const ptr = M._malloc(FRAME * 4);
  try {
    // one frame extra at the end, to collect the late output
    for (let i = 0, k = 0; i < x.length + FRAME; i += FRAME, k++) {
      const heap = M.HEAPF32, at = ptr >> 2;
      for (let j = 0; j < FRAME; j++) heap[at + j] = (x[i + j] || 0) * 32768;
      M._rnnoise_process_frame(state, ptr, ptr);
      const o = i - FRAME;
      for (let j = o < 0 ? FRAME : 0; j < FRAME && o + j < x.length; j++) {
        y[o + j] = (1 - KEEP) * (M.HEAPF32[at + j] / 32768) + KEEP * x[o + j];
      }
      if (k % 200 === 199) await new Promise((r) => setTimeout(r)); // let the page breathe
    }
  } finally {
    M._free(ptr);
    M._rnnoise_destroy(state);
  }
  const back = await resample(y, RATE, rate);
  const out = new Float32Array(pcm.length);
  out.set(back.subarray(0, out.length));
  return { pcm: out, lostDb: loudDb(pcm, rate) - loudDb(out, rate) };
}
