// Little moments made from real recordings (Saxon's, in assets/recordings).
// Each recording is cleaned (background hiss learned from a quiet stretch and
// taken out, rumble filtered), trimmed to the sound itself, softly faded, and
// levelled. Variants are the same sound a touch lower or higher in pitch, or
// a single ring of the bell, so repeats don't sound identical.
//   node scripts/make-recorded-moments.js [id ...]
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const ffmpeg = require('../src/ffmpeg-path');

const SRC = path.join(__dirname, '..', 'assets', 'recordings');
const OUT = path.join(__dirname, '..', 'public', 'moments');

// noise: a stretch with only background noise [start, end] (null = track it)
// clips: [start, end, rate] for each variant (rate 1 = as recorded)
const RECORDED = {
  whistle: { noise: [0.05, 1.05], hp: 350, nr: 24, target: -27, clips: [[1.1, 6.4, 1], [1.1, 6.4, 0.96], [1.1, 6.4, 1.04]] },
  footsteps: { noise: [3.5, 4.7], hp: 70, nr: 20, target: -28, clips: [[0.15, 3.6, 1], [0.15, 3.6, 0.95], [0.15, 3.6, 1.05]] },
  bikebell: { noise: [0.05, 0.95], hp: 300, nr: 24, target: -29, clips: [[0.95, 3.0, 1], [2.95, 4.72, 1], [0.95, 4.72, 1]] },
  chimes: { noise: null, hp: 330, nr: 22, target: -26, clips: [[0, 8.1, 1], [0, 8.1, 0.95], [0, 8.1, 1.05]] },
};
module.exports = { RECORDED };

if (require.main === module) {
  const only = process.argv.slice(2);
  for (const [id, r] of Object.entries(RECORDED)) {
    if (only.length && !only.includes(id)) continue;
    const src = path.join(SRC, `${id}.m4a`);
    r.clips.forEach(([a, b, rate], i) => {
      let graph;
      if (r.noise) {
        // put the quiet stretch first so the denoiser learns the hiss, then cut it off again
        const [n0, n1] = r.noise, nl = n1 - n0;
        graph = `[0:a]asplit[x][y];[x]atrim=${n0}:${n1},asetpts=PTS-STARTPTS[n];[y]asetpts=PTS-STARTPTS[s];[n][s]concat=v=0:a=1,` +
          `asendcmd=c='0.0 afftdn sn start;${(nl - 0.05).toFixed(2)} afftdn sn stop',afftdn=nr=${r.nr}:nf=-50,` +
          `atrim=${(nl + a).toFixed(3)}:${(nl + b).toFixed(3)},asetpts=PTS-STARTPTS`;
      } else {
        graph = `[0:a]afftdn=nr=${r.nr}:nf=-40:tn=1,afftdn=nr=${Math.round(r.nr / 2)}:nf=-50:tn=1,atrim=${a}:${b},asetpts=PTS-STARTPTS`;
      }
      if (rate !== 1) graph += `,asetrate=${Math.round(48000 * rate)},aresample=48000`;
      graph += `,highpass=f=${r.hp},highpass=f=${r.hp},lowpass=f=13000,afade=t=in:d=0.04,areverse,afade=t=in:d=0.4,areverse,` +
        `loudnorm=I=${r.target}:TP=-3:LRA=20,aformat=channel_layouts=stereo[o]`;
      execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-i', src, '-filter_complex', graph, '-map', '[o]', '-ar', '44100', '-b:a', '160k', path.join(OUT, `${id}-${i + 1}.mp3`)]);
    });
    // remove variants left over from the old synthesised set
    for (let v = r.clips.length + 1; v <= 8; v++) fs.rmSync(path.join(OUT, `${id}-${v}.mp3`), { force: true });
    console.log('wrote', id, r.clips.length);
  }
}
