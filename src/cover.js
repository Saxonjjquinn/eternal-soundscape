// Writes "I made this '<name>' soundscape with Little HumBub’s" onto the Little HumBub’s cover (public/cover-*.jpg,
// made by scripts/make-covers.js). ffmpeg-static has no drawtext, but it has
// libass, so the name is laid out as a one-line subtitle in our own font.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const ffmpegPath = require('./ffmpeg-path');

const PUBLIC = path.join(__dirname, '..', 'public');
const FONTS = path.join(__dirname, '..', 'assets', 'fonts');
const LAYOUT = {
  vertical: { base: 'cover-vertical.jpg', w: 720, h: 1280, cy: 780, margin: 70 },
  art: { w: 720, h: 1280, cy: 490, margin: 70 }, // over a music picture (public/music-art), in its clear sky
  square: { base: 'cover-square.jpg', w: 1000, h: 1000, cy: 590, margin: 110 },
};

function assText(s) {
  return String(s || '').replace(/[\r\n]+/g, ' ').replace(/[{}]/g, '').replace(/\\/g, '/').trim().slice(0, 80);
}

// Pictures with a dark sky, where the words need to be cream instead of maroon.
const DARK_ART = ['guitar-lullaby', 'ukulele-lullaby', 'lullaby-glow', 'midnight-house', 'late-night-jazz'];

// The cover with `title` on it, written to `out` (a .jpg). `art` is a music id for kind 'art'.
function makeCover(kind, title, out, art) {
  const L = LAYOUT[kind];
  const base = kind === 'art' ? path.join('music-art', `${art}-tall.jpg`) : L.base;
  const ink = kind !== 'art' ? '1F3137' : DARK_ART.includes(art) ? 'DBEBF4' : '2B2D85'; // blue, green, red
  const name = assText(title);
  const line = name ? `I made this \u2018${name}\u2019 soundscape with Little HumBub’s` : 'I made this soundscape with Little HumBub’s';
  // shorter lines bigger; long names wrap onto more lines
  const size = Math.round(L.w * (line.length <= 50 ? 0.095 : line.length <= 70 ? 0.08 : 0.066));
  const ass = `[Script Info]
ScriptType: v4.00+
PlayResX: ${L.w}
PlayResY: ${L.h}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: T,Archivo Expanded ExtraBold,${size},&H00${ink},&H00${ink},&H00000000,&H00000000,0,0,0,0,100,100,-1,0,1,0,0,5,${L.margin},${L.margin},0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.00,0:00:05.00,T,,0,0,0,,{\\pos(${L.w / 2},${L.cy})}${line}
`;
  const dir = path.dirname(out);
  const assFile = path.basename(out) + '.ass';
  fs.writeFileSync(path.join(dir, assFile), ass);
  fs.copyFileSync(path.join(FONTS, 'Archivo-ExpandedExtraBold.ttf'), path.join(dir, 'cover-font.ttf'));
  // run inside the folder so the filter needs no path escaping
  return new Promise((resolve, reject) => execFile(ffmpegPath, ['-y', '-loglevel', 'error', '-threads', '1', '-i', path.join(PUBLIC, base),
    '-vf', `ass=${assFile}:fontsdir=.`, '-frames:v', '1', '-q:v', '3', path.basename(out)], { cwd: dir }, (err, so, se) => {
    fs.rmSync(path.join(dir, assFile), { force: true });
    fs.rmSync(path.join(dir, 'cover-font.ttf'), { force: true });
    return err ? reject(new Error(se || err.message)) : resolve(out);
  }));
}

module.exports = { makeCover };
