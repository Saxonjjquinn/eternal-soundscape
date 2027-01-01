// Draws one simple flat picture for each piece of music. It stands in wherever a
// soundscape has no photo of its own. Writes, for every music id in src/themes.js:
//   public/music-art/<id>-tall.svg, -wide.svg, -square.svg (screens)
//   public/music-art/<id>-tall.jpg, -square.jpg (share video and MP3 cover)
// Run: node scripts/make-music-art.js (needs Playwright + Chromium).
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { THEMES } = require('../src/themes');

const OUT = path.join(__dirname, '..', 'public', 'music-art');
// The app's colours, plus softer companions for skies, hills and water.
const C = {
  cream: '#F4EBDB', white: '#FFFDF8', pink: '#E8A5B8', blush: '#F3C9D3', yellow: '#FBE44F', sun: '#FFD978', gold: '#F0B541',
  blue: '#293E93', night: '#1E2C6B', deep: '#16204F', sky: '#9CCAE7', pale: '#C6E1F0', mid: '#5B86C4', maroon: '#852D2B', dark: '#5E1E22',
  red: '#D63A32', coral: '#EE8064', peach: '#F7B98F', green: '#408D6F', leaf: '#5E9C57', lime: '#7AB66C', wood: '#C77B45', lilac: '#A99BD0', plum: '#6B4A86',
};

// Everything is measured in u, 1% of the short side. The ground sits at the
// bottom edge: b(n) is n units up from it. x() and y() are shares of the frame.
function frame(W, H) {
  const u = Math.min(W, H) / 100, r = (n) => Math.round(n * 10) / 10;
  const f = {
    W, H, u, x: (n) => n * W, y: (n) => n * H, b: (n) => H - n * u,
    rect: (x, y, w, h, c, rx = 0) => `<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" rx="${r(rx)}" fill="${c}"/>`,
    circle: (x, y, rad, c) => `<circle cx="${r(x)}" cy="${r(y)}" r="${r(rad)}" fill="${c}"/>`,
    path: (d, c) => `<path d="${d}" fill="${c}"/>`,
  };
  f.bg = (c) => f.rect(0, 0, W, H, c);
  f.hill = (x, top, rad, c) => f.circle(x, f.b(top) + rad * u, rad * u, c); // a big circle whose top is `top` up
  f.moon = (x, y, rad, c, sky) => f.circle(x, y, rad, c) + f.circle(x - rad * 0.45, y - rad * 0.2, rad * 0.86, sky);
  f.star = (x, y, s, c) => f.path(`M${r(x)} ${r(y - s)}Q${r(x)} ${r(y)} ${r(x + s)} ${r(y)}Q${r(x)} ${r(y)} ${r(x)} ${r(y + s)}Q${r(x)} ${r(y)} ${r(x - s)} ${r(y)}Q${r(x)} ${r(y)} ${r(x)} ${r(y - s)}Z`, c);
  f.stars = (c, list) => list.map(([a, b, s]) => f.star(f.x(a), f.y(b), s * u, c)).join('');
  // a rolling band from edge to edge, `top` units up
  f.wave = (top, amp, c, phase = 0) => {
    let d = `M0 ${H}L0 ${r(f.b(top + amp * Math.sin(phase)))}`;
    for (let i = 1; i <= 40; i++) d += `L${r((i / 40) * W)} ${r(f.b(top + amp * Math.sin(phase + (i / 40) * (W / u) / 100 * 5.2)))}`;
    return f.path(`${d}L${W} ${H}Z`, c);
  };
  // a mountain with its peak `top` units up and `half` units wide each side, and an optional snowy tip
  f.peak = (x, top, half, c, snow) => {
    const y = f.b(top), k = 0.3, hw = half * u, ht = top * u, at = (dx, dy) => `${r(x + dx * hw)} ${r(y + dy * ht)}`;
    return f.path(`M${at(0, 0)}L${at(1, 1)}L${at(-1, 1)}Z`, c) + (snow ? f.path(`M${at(0, 0)}L${at(k, k)}L${at(k * 0.45, k * 0.78)}L${at(0, k * 1.15)}L${at(-k * 0.45, k * 0.78)}L${at(-k, k)}Z`, snow) : '');
  };
  // a river winding from `top` units up to the bottom edge, widening as it comes closer
  f.river = (x, top, bend, wide, c) => {
    const left = [], right = [];
    for (let i = 0; i <= 48; i++) {
      const t = i / 48, y = f.b(top * (1 - t)), mid = x + Math.sin(t * 6.6) * bend * u * (0.25 + t * 0.75), w = (0.8 + wide * t * t) * u;
      left.push(`${r(mid - w)} ${r(y)}`); right.unshift(`${r(mid + w)} ${r(y)}`);
    }
    return f.path(`M${left.join('L')}L${right.join('L')}Z`, c);
  };
  // light lying on water: rounded bars [units up, half width]
  f.glints = (x, c, list) => list.map(([t, w]) => f.rect(x - w * u, f.b(t), 2 * w * u, 1.8 * u, c, 0.9 * u)).join('');
  return f;
}

// Saxon's rule: simple, abstract nature only. No instruments, buildings or objects.
const ART = {
  // still lake under snowy mountains
  'classical-piano': (f) => f.bg(C.pink) + f.circle(f.x(0.78), f.y(0.19), 14 * f.u, C.yellow) + f.peak(f.x(0.8), 60, 58, C.coral, C.white) + f.peak(f.x(0.26), 74, 62, C.maroon, C.white) + f.rect(0, f.b(27), f.W, 27 * f.u, C.blush) + f.glints(f.x(0.3), C.white, [[21, 20], [15, 13], [9, 17]]),
  // soft hills with a slow river
  'window-seat': (f) => f.bg(C.pale) + f.circle(f.x(0.24), f.y(0.2), 11 * f.u, C.sun) + f.hill(f.x(0.12), 56, 48, C.lime) + f.hill(f.x(0.88), 50, 50, C.leaf) + f.wave(34, 2, C.green, 1) + f.river(f.W / 2, 32, 15, 15, C.sky),
  // two green hills and a golden field
  'acoustic-porch': (f) => f.bg(C.sky) + f.circle(f.x(0.78), f.y(0.2), 14 * f.u, C.sun) + f.hill(f.x(0.18), 58, 62, C.leaf) + f.hill(f.x(0.95), 44, 62, C.lime) + f.hill(f.x(0.35), 22, 120, C.gold),
  // sleeping hills under a crescent moon
  'guitar-lullaby': (f) => f.bg(C.night) + f.moon(f.x(0.72), f.y(0.2), 13 * f.u, C.sun, C.night) + f.stars(C.sun, [[0.16, 0.12, 3.4], [0.4, 0.22, 2.4], [0.9, 0.4, 3], [0.12, 0.38, 2.6]]) + f.hill(f.x(0.8), 54, 56, C.blue) + f.hill(f.x(0.15), 42, 62, C.mid) + f.hill(f.x(0.8), 22, 90, C.deep),
  // the sun touching a warm sea
  'nylon-evening': (f) => f.bg(C.coral) + f.circle(f.x(0.5), f.b(48), 28 * f.u, C.sun) + f.rect(0, f.b(42), f.W, 42 * f.u, C.red) + f.wave(29, 2.4, C.maroon, 0.4) + f.wave(14, 2.4, C.dark, 2.4),
  // three hills, one-two-three
  'morning-fingerpick': (f) => f.bg(C.blush) + f.circle(f.x(0.62), f.b(66), 19 * f.u, C.yellow) + f.hill(f.x(0.86), 58, 40, C.green) + f.hill(f.x(0.5), 46, 42, C.leaf) + f.hill(f.x(0.1), 35, 48, C.lime),
  // a great red sun between two peaks
  'violin-piano': (f) => f.bg(C.blush) + f.circle(f.x(0.5), f.b(62), 30 * f.u, C.red) + f.peak(f.x(0.14), 66, 60, C.plum) + f.peak(f.x(0.9), 56, 58, C.maroon) + f.wave(18, 3, C.pink, 2),
  // long slow bands of evening land
  'evening-strings': (f) => f.bg(C.lilac) + f.circle(f.x(0.74), f.y(0.22), 12 * f.u, C.sun) + [[56, C.pink], [47, C.coral], [38, C.red], [29, C.maroon], [20, C.plum], [11, C.night]].map(([t, c], i) => f.wave(t, 6 - i * 0.5, c, 0.5 + i * 0.35)).join(''),
  // a bright bay with a curve of sand
  'ukulele-morning': (f) => f.bg(C.sky) + f.circle(f.x(0.24), f.y(0.2), 14 * f.u, C.yellow) + f.hill(f.x(0.9), 56, 30, C.green) + f.rect(0, f.b(44), f.W, 44 * f.u, C.mid) + f.hill(f.x(0.16), 31, 74, C.white) + f.hill(f.x(0.13), 27, 74, C.sun),
  // moonlight on a quiet sea with two islands
  'ukulele-lullaby': (f) => f.bg(C.blue) + f.circle(f.x(0.36), f.y(0.2), 12 * f.u, C.cream) + f.stars(C.cream, [[0.68, 0.13, 3], [0.88, 0.25, 3.4], [0.12, 0.38, 2.6]]) + f.hill(f.x(0.95), 56, 26, C.green) + f.hill(f.x(0.7), 48, 18, C.leaf) + f.rect(0, f.b(40), f.W, 40 * f.u, C.night) + f.glints(f.x(0.36), C.cream, [[34, 9], [28, 15], [22, 11], [16, 19], [10, 13]]),
  // rings of light around a low moon
  'lullaby-glow': (f) => { const x = f.W / 2, y = f.b(52); return f.bg(C.plum) + f.circle(x, y, 54 * f.u, '#85609A') + f.circle(x, y, 40 * f.u, '#B07FA6') + f.circle(x, y, 27 * f.u, C.pink) + f.circle(x, y, 15 * f.u, C.yellow) + f.hill(f.x(0.12), 38, 60, C.maroon) + f.hill(f.x(0.9), 27, 70, C.dark); },
  // twinkling stars over snowy hills
  'music-box': (f) => f.bg(C.pink) + f.stars(C.white, [[0.18, 0.14, 5], [0.72, 0.1, 3.6], [0.86, 0.27, 5.6], [0.42, 0.24, 3.2], [0.12, 0.4, 3.6]]) + f.peak(f.x(0.66), 66, 50, C.red, C.white) + f.hill(f.x(0.1), 42, 54, C.blush) + f.hill(f.x(0.9), 27, 80, C.white),
  // warm desert hills with a blue river
  'lofi-jazz-house': (f) => f.bg(C.peach) + f.circle(f.x(0.5), f.b(63), 18 * f.u, C.yellow) + f.hill(f.x(0.9), 60, 46, C.coral) + f.hill(f.x(0.1), 52, 46, C.red) + f.wave(30, 2, C.maroon, 0.6) + f.river(f.W / 2, 28, 14, 15, C.mid),
  // the sun half gone, its light on the water
  'sunset-house': (f) => f.bg(C.pink) + f.circle(f.W / 2, f.b(44), 32 * f.u, C.yellow) + f.rect(0, f.b(44), f.W, 44 * f.u, C.red) + [[39, 28], [32, 21], [25, 24], [18, 14], [11, 18]].map(([t, w]) => f.rect(f.W / 2 - w * f.u, f.b(t), 2 * w * f.u, 2.8 * f.u, C.yellow, 1.4 * f.u)).join(''),
  // mountains at midnight, mirrored in a lake
  'midnight-house': (f) => f.bg(C.night) + f.circle(f.x(0.74), f.y(0.2), 13 * f.u, C.sun) + f.stars(C.sun, [[0.16, 0.12, 3], [0.42, 0.24, 2.4], [0.12, 0.36, 3]]) + f.peak(f.x(0.76), 62, 52, C.mid, C.cream) + f.peak(f.x(0.25), 72, 56, C.blue, C.cream) + f.rect(0, f.b(26), f.W, 26 * f.u, C.deep) + f.glints(f.x(0.74), C.sun, [[20, 8], [14, 14], [8, 10]]),
  // everything gold
  'golden-hour': (f) => f.bg(C.sun) + f.circle(f.x(0.62), f.b(58), 23 * f.u, C.white) + f.hill(f.x(0.1), 56, 62, C.gold) + f.hill(f.x(0.95), 43, 62, C.coral) + f.hill(f.x(0.3), 25, 100, C.wood),
  // a sun half lost in soft bands of haze
  'lofi-electronic': (f) => f.bg(C.lilac) + f.circle(f.W / 2, f.b(62), 28 * f.u, C.coral) + [[53, -62, 88, C.blush, 9], [44, -20, 100, C.pink, 10]].map(([t, x, w, c, h]) => f.rect(f.W / 2 + x * f.u, f.b(t), w * f.u, h * f.u, c, h * f.u / 2)).join('') + f.hill(f.x(0.2), 33, 70, C.plum) + f.hill(f.x(0.95), 24, 70, C.blue),
  // a moonlit river through dark hills
  'late-night-jazz': (f) => f.bg(C.deep) + f.circle(f.x(0.5), f.y(0.17), 11 * f.u, C.gold) + f.hill(f.x(0.08), 62, 50, C.blue) + f.hill(f.x(0.94), 54, 50, C.plum) + f.wave(34, 2, C.dark, 0.6) + f.river(f.W / 2, 32, 17, 13, C.gold),
  // one hill after another, all blue
  'slow-blues': (f) => f.bg(C.pale) + f.circle(f.x(0.72), f.y(0.23), 13 * f.u, C.white) + f.hill(f.x(0.75), 62, 60, C.sky) + f.hill(f.x(0.15), 52, 58, C.mid) + f.hill(f.x(0.9), 38, 62, C.blue) + f.hill(f.x(0.25), 24, 80, C.night),
};

const SHAPES = { tall: [720, 1280], wide: [1600, 1000], square: [1000, 1000] };
const svg = (id, W, H) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" preserveAspectRatio="xMidYMid slice">${ART[id](frame(W, H))}</svg>`;

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const b = await chromium.launch();
  for (const { id } of THEMES.filter((t) => t.kind === 'music')) {
    if (!ART[id]) throw new Error(`No picture drawn for ${id}`);
    for (const [shape, [W, H]] of Object.entries(SHAPES)) {
      const s = svg(id, W, H);
      fs.writeFileSync(path.join(OUT, `${id}-${shape}.svg`), s);
      if (shape === 'wide') continue;
      const p = await b.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
      await p.setContent(`<style>body{margin:0}svg{display:block}</style>${s}`);
      await p.screenshot({ path: path.join(OUT, `${id}-${shape}.jpg`), type: 'jpeg', quality: 88 });
      await p.close();
    }
  }
  await b.close();
})();
