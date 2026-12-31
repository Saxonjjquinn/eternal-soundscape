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
  red: '#D63A32', coral: '#EE8064', peach: '#F7B98F', green: '#408D6F', leaf: '#5E9C57', lime: '#7AB66C', wood: '#C77B45', tan: '#E3A868', lilac: '#A99BD0', plum: '#6B4A86',
};

// Everything is measured in u, 1% of the short side. The ground sits at the
// bottom edge: b(n) is n units up from it. x() and y() are shares of the frame.
function frame(W, H) {
  const u = Math.min(W, H) / 100, r = (n) => Math.round(n * 10) / 10;
  const f = {
    W, H, u, x: (n) => n * W, y: (n) => n * H, b: (n) => H - n * u,
    rect: (x, y, w, h, c, rx = 0) => `<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" rx="${r(rx)}" fill="${c}"/>`,
    circle: (x, y, rad, c) => `<circle cx="${r(x)}" cy="${r(y)}" r="${r(rad)}" fill="${c}"/>`,
    ellipse: (x, y, rx, ry, c) => `<ellipse cx="${r(x)}" cy="${r(y)}" rx="${r(rx)}" ry="${r(ry)}" fill="${c}"/>`,
    path: (d, c) => `<path d="${d}" fill="${c}"/>`,
    line: (d, c, w) => `<path d="${d}" fill="none" stroke="${c}" stroke-width="${r(w)}" stroke-linecap="round" stroke-linejoin="round"/>`,
    at: (x, y, s, deg, inner) => `<g transform="translate(${r(x)} ${r(y)}) rotate(${deg}) scale(${r(s * 100) / 100})">${inner}</g>`,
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
  // piano keys across the bottom, `h` units tall
  f.keys = (h, white, black, gap, n = Math.round((W / u) / 14.3)) => {
    const w = W / n; let s = f.rect(0, f.b(h), W, h * u, gap);
    for (let i = 0; i < n; i++) s += f.rect(i * w + 0.5 * u, f.b(h), w - u, (h + 5) * u, white, 1.6 * u);
    for (let i = 0; i < n - 1; i++) if (![2, 6].includes(i % 7)) s += f.rect((i + 1) * w - w * 0.3, f.b(h + 1), w * 0.6, h * 0.62 * u, black, 1.4 * u);
    return s;
  };
  return f;
}

// Instruments stand upright around (0,0), about 100 tall; place them with at().
const T = frame(100, 100);
const guitar = (body, hole, neck, head = neck) =>
  T.rect(-3.2, -62, 6.4, 60, neck) + T.rect(-5.4, -74, 10.8, 14, head, 3) +
  T.path('M0 -22C12 -24 17 -14 14 -5C12 1 23 5 23 19C23 33 12 38 0 38C-12 38 -23 33 -23 19C-23 5 -12 1 -14 -5C-17 -14 -12 -24 0 -22Z', body) +
  T.circle(0, 5, 7, hole) + T.rect(-9, 22, 18, 3.6, hole, 1.8);
const violin = (body, detail, neck) =>
  T.rect(-2.4, -62, 4.8, 50, neck) + T.circle(0, -63, 5, neck) +
  T.path('M0 -26C12 -27 18 -19 15 -9C13 -3 9 -2 9 3C9 8 14 9 17 15C22 29 12 38 0 38C-12 38 -22 29 -17 15C-14 9 -9 8 -9 3C-9 -2 -13 -3 -15 -9C-18 -19 -12 -27 0 -26Z', body) +
  T.rect(-2.4, -26, 4.8, 28, neck) + T.path('M-3 18L3 18L2 34L-2 34Z', neck) +
  T.line('M-8 6Q-12 10 -8 14T-9 21', detail, 1.8) + T.line('M8 6Q12 10 8 14T9 21', detail, 1.8);
const palm = (trunk, leaf) =>
  T.line('M0 40Q-8 0 4 -36', trunk, 6) +
  [[-34, -30], [-24, -54], [8, -62], [36, -48], [38, -22]].map(([x, y]) => T.path(`M4 -36Q${(x + 4) / 2 + (y + 36) * 0.35} ${(y - 36) / 2 - 12} ${x} ${y}Q${(x + 4) / 2} ${(y - 36) / 2 + 5} 4 -36Z`, leaf)).join('');
const note = (c) => T.ellipse(-7, 14, 8, 6.2, c) + T.rect(-2.4, -18, 3.6, 33, c, 1.4) + T.path('M-1 -18Q2 -8 12 -6Q15 2 10 8Q11 -1 -1 -5Z', c);

const ART = {
  // piano keys as the ground, under a big soft sun
  'classical-piano': (f) => f.bg(C.pink) + f.circle(f.x(0.8), f.y(0.2), 17 * f.u, C.yellow) + f.hill(f.x(0.2), 58, 62, C.coral) + f.hill(f.x(0.92), 46, 60, C.red) + f.keys(30, C.white, C.maroon, C.maroon),
  // looking out at the hills from a cushioned seat
  'window-seat': (f) => {
    const w = Math.min(76 * f.u, f.b(27) - f.y(0.1)), x = f.W / 2 - w / 2, top = f.y(0.1), sill = f.b(27), mid = (top + sill) / 2, id = 'pane', arch = `M${x} ${sill}L${x} ${top + w / 2}A${w / 2} ${Math.min(w / 2, (sill - top) * 0.6)} 0 0 1 ${x + w} ${top + w / 2}L${x + w} ${sill}Z`;
    return f.bg(C.peach) + `<clipPath id="${id}"><path d="${arch}"/></clipPath><g clip-path="url(#${id})">` +
      f.rect(x, top, w, sill - top, C.sky) + f.circle(x + w * 0.74, top + (sill - top) * 0.2, 8 * f.u, C.sun) + f.hill(x + w * 0.2, 47, 42, C.leaf) + f.hill(x + w * 0.9, 41, 40, C.lime) +
      f.rect(f.W / 2 - 1.6 * f.u, top, 3.2 * f.u, sill - top, C.white) + f.rect(x, mid, w, 3.2 * f.u, C.white) + '</g>' +
      f.line(arch, C.white, 4 * f.u) +
      f.rect(0, f.b(27), f.W, 5 * f.u, C.white) + f.rect(0, f.b(22), f.W, 22 * f.u, C.maroon) + f.rect(f.W / 2 - 44 * f.u, f.b(24), 88 * f.u, 11 * f.u, C.red, 5.5 * f.u) + f.circle(f.W / 2 + 30 * f.u, f.b(31), 9 * f.u, C.yellow);
  },
  // a guitar leaning on the porch post
  'acoustic-porch': (f) => f.bg(C.sky) + f.circle(f.x(0.3), f.y(0.27), 13 * f.u, C.sun) + f.hill(f.x(0.12), 46, 60, C.leaf) + f.hill(f.x(0.75), 38, 70, C.lime) +
    f.rect(0, 0, f.W, f.y(0.09), C.maroon) + f.rect(0, f.y(0.09), f.W, 3 * f.u, C.dark) + f.rect(f.x(0.8), f.y(0.09), 8 * f.u, f.H, C.cream) +
    f.rect(0, f.b(18), f.W, 18 * f.u, C.wood) + f.rect(0, f.b(18), f.W, 3 * f.u, C.tan) + f.rect(0, f.b(8), f.W, 0.9 * f.u, C.maroon) +
    f.at(f.x(0.8) - 15 * f.u, f.b(37), 0.62 * f.u, 14, guitar(C.gold, C.maroon, C.maroon)),
  // the moon is the guitar's sound hole
  'guitar-lullaby': (f) => f.bg(C.night) + f.stars(C.sun, [[0.16, 0.14, 4], [0.8, 0.1, 3], [0.88, 0.32, 4.5], [0.1, 0.42, 3], [0.3, 0.27, 2.4]]) +
    f.at(f.W / 2, f.b(20), 1.12 * f.u, 0, T.rect(-3.4, -250, 6.8, 250, '#3557A0') + T.path('M0 -30C17 -32 24 -20 20 -8C17 1 38 6 38 26C38 46 20 52 0 52C-20 52 -38 46 -38 26C-38 6 -17 1 -20 -8C-24 -20 -17 -32 0 -30Z', C.mid) + T.circle(0, 2, 11, C.deep) + T.moon(1.5, 2, 7.6, C.sun, C.deep)),
  // guitar strings across a low evening sun
  'nylon-evening': (f) => f.bg(C.coral) + f.circle(f.x(0.5), f.b(46), 32 * f.u, C.sun) + f.rect(0, f.b(42), f.W, 42 * f.u, C.maroon) +
    [0, 1, 2, 3, 4, 5].map((i) => { const y = 36 - i * 6.2; return f.line(`M0 ${f.b(y)}Q${f.x(0.5)} ${f.b(y - 5 + i * 0.6)} ${f.W} ${f.b(y)}`, C.peach, (0.45 + i * 0.16) * f.u); }).join(''),
  // three flowers swaying in three-time
  'morning-fingerpick': (f) => f.bg(C.pale) + f.circle(f.x(0.2), f.y(0.24), 14 * f.u, C.yellow) + f.hill(f.x(0.85), 40, 70, C.leaf) + f.hill(f.x(0.2), 30, 90, C.lime) +
    [[-27, 44, C.red, -5], [1, 56, C.pink, 1], [28, 47, C.white, 7]].map(([x, h, c, lean]) => {
      const X = f.W / 2 + x * f.u, tx = X + lean * f.u, ty = f.b(h);
      return f.line(`M${X} ${f.b(6)}Q${X} ${f.b(h * 0.6)} ${tx} ${ty}`, C.green, 1.8 * f.u) + [0, 72, 144, 216, 288].map((a) => f.circle(tx + Math.sin(a * Math.PI / 180) * 6 * f.u, ty - Math.cos(a * Math.PI / 180) * 6 * f.u, 4.6 * f.u, c)).join('') + f.circle(tx, ty, 3.8 * f.u, C.gold);
    }).join(''),
  // a violin resting over the piano
  'violin-piano': (f) => f.bg(C.blush) + f.circle(f.x(0.5), f.b(56), 38 * f.u, C.red) + f.at(f.W / 2 + 2 * f.u, f.b(54), 0.72 * f.u, 24, violin(C.gold, C.maroon, C.maroon)) + f.keys(20, C.white, C.maroon, C.maroon),
  // long slow bands, like bows drawn across strings
  'evening-strings': (f) => f.bg(C.lilac) + f.circle(f.x(0.74), f.y(0.22), 12 * f.u, C.sun) + [[56, C.pink], [47, C.coral], [38, C.red], [29, C.maroon], [20, C.plum], [11, C.night]].map(([t, c], i) => f.wave(t, 6 - i * 0.5, c, 0.5 + i * 0.35)).join(''),
  // the beach, first thing
  'ukulele-morning': (f) => f.bg(C.sky) + f.circle(f.x(0.76), f.y(0.2), 14 * f.u, C.yellow) + f.rect(0, f.b(42), f.W, 42 * f.u, C.mid) + f.hill(f.x(0.3), 27, 110, C.sun) +
    f.at(f.x(0.2), f.b(48), 0.85 * f.u, 0, palm(C.wood, C.green)) + f.at(f.x(0.5) + 16 * f.u, f.b(25), 0.5 * f.u, 32, guitar(C.coral, C.maroon, C.maroon)),
  // the same beach, asleep
  'ukulele-lullaby': (f) => f.bg(C.blue) + f.moon(f.x(0.3), f.y(0.2), 12 * f.u, C.cream, C.blue) + f.stars(C.cream, [[0.62, 0.12, 3], [0.9, 0.16, 3.2], [0.12, 0.38, 2.6], [0.55, 0.34, 2.2]]) +
    f.rect(0, f.b(42), f.W, 42 * f.u, C.night) + [[36, 9], [32, 14], [28, 7]].map(([t, w]) => f.rect(f.x(0.3) - w * f.u, f.b(t), 2 * w * f.u, 1.3 * f.u, C.sun, 0.65 * f.u)).join('') + f.hill(f.x(0.75), 24, 100, C.green) +
    f.at(f.x(0.84), f.b(45), 0.85 * f.u, 0, `<g transform="scale(-1 1)">${palm(C.dark, C.leaf)}</g>`) + f.at(f.x(0.5) - 2 * f.u, f.b(21), 0.5 * f.u, -58, guitar(C.pink, C.maroon, C.maroon)),
  // a nightlight and its rings of light
  'lullaby-glow': (f) => { const x = f.W / 2, y = f.b(46); return f.bg(C.plum) + f.circle(x, y, 60 * f.u, '#85609A') + f.circle(x, y, 45 * f.u, '#B07FA6') + f.circle(x, y, 31 * f.u, C.pink) + f.rect(0, f.b(17), f.W, 17 * f.u, C.maroon) +
    f.path(`M${x - 6 * f.u} ${f.b(40)}L${x + 6 * f.u} ${f.b(40)}L${x + 9 * f.u} ${f.b(17)}L${x - 9 * f.u} ${f.b(17)}Z`, C.cream) + f.path(`M${x - 22 * f.u} ${f.b(38)}A${22 * f.u} ${22 * f.u} 0 0 1 ${x + 22 * f.u} ${f.b(38)}Z`, C.yellow); },
  // an open music box with stars floating out
  'music-box': (f) => { const x = f.W / 2, u = f.u; return f.bg(C.blush) + f.rect(0, f.b(16), f.W, 16 * u, C.pink) +
    f.path(`M${x - 28 * u} ${f.b(36)}L${x + 28 * u} ${f.b(36)}L${x + 23 * u} ${f.b(58)}L${x - 23 * u} ${f.b(58)}Z`, C.maroon) + f.path(`M${x - 23 * u} ${f.b(38)}L${x + 23 * u} ${f.b(38)}L${x + 19.5 * u} ${f.b(55)}L${x - 19.5 * u} ${f.b(55)}Z`, C.coral) +
    f.rect(x - 1 * u, f.b(48), 2 * u, 14 * u, C.gold) + f.star(x, f.b(52), 9 * u, C.yellow) + f.rect(x - 30 * u, f.b(37), 60 * u, 27 * u, C.red, 3 * u) + f.rect(x - 30 * u, f.b(37), 60 * u, 5 * u, C.maroon, 2 * u) + f.circle(x, f.b(21), 5 * u, C.yellow) +
    f.line(`M${x + 30 * u} ${f.b(22)}L${x + 37 * u} ${f.b(22)}L${x + 37 * u} ${f.b(30)}`, C.maroon, 2 * u) + f.circle(x + 37 * u, f.b(31), 2.8 * u, C.yellow) +
    [[-20, 70, 4.5, C.red], [16, 74, 6, C.white], [-4, 84, 3.6, C.yellow], [30, 88, 3.6, C.red], [-32, 90, 3.2, C.white]].map(([a, b, s, c]) => f.star(x + a * u, f.b(b), s * u, c)).join(''); },
  // a little house with music coming out of the chimney
  'lofi-jazz-house': (f) => { const x = f.W / 2, u = f.u; return f.bg(C.peach) + f.circle(f.x(0.24), f.y(0.24), 13 * u, C.yellow) + f.hill(f.x(0.95), 34, 60, C.green) + f.hill(f.x(0.1), 24, 90, C.leaf) +
    f.rect(x + 9 * u, f.b(62), 8 * u, 20 * u, C.maroon) + f.rect(x - 22 * u, f.b(44), 44 * u, 34 * u, C.blue) + f.path(`M${x - 29 * u} ${f.b(43)}L${x} ${f.b(66)}L${x + 29 * u} ${f.b(43)}Z`, C.red) +
    f.rect(x - 15 * u, f.b(37), 12 * u, 12 * u, C.yellow, 1.5 * u) + f.rect(x + 4 * u, f.b(33), 11 * u, 23 * u, C.pink, 1.5 * u) + f.rect(0, f.b(11), f.W, 11 * u, C.leaf) +
    f.at(x + 17 * u, f.b(73), 0.42 * u, 8, note(C.maroon)) + f.at(x + 32 * u, f.b(84), 0.5 * u, -8, note(C.maroon)); },
  // the sun going down, its reflection laid out like keys
  'sunset-house': (f) => { const x = f.W / 2, u = f.u; return f.bg(C.pink) + f.circle(x, f.b(44), 34 * u, C.yellow) + f.rect(0, f.b(44), f.W, 44 * u, C.red) +
    [[41, 33], [34.5, 28], [28, 23], [21.5, 18], [15, 13], [8.5, 8]].map(([t, w], i) => f.rect(x - w * u, f.b(t), 2 * w * u, 4.6 * u, i % 2 ? C.maroon : C.yellow, 1.4 * u)).join(''); },
  // a city at midnight standing on the keys
  'midnight-house': (f) => { const u = f.u, n = Math.round(f.W / u / 14.3), w = f.W / n, hs = [30, 44, 24, 38, 52, 28, 40, 34, 48, 26, 42]; return f.bg(C.night) + f.circle(f.x(0.74), f.y(0.2), 13 * u, C.sun) + f.stars(C.sun, [[0.16, 0.12, 3], [0.42, 0.24, 2.4], [0.12, 0.36, 3], [0.9, 0.38, 2.4]]) +
    Array.from({ length: n }, (_, i) => { const h = hs[i % hs.length], x = i * w; return f.rect(x + 0.8 * u, f.b(18 + h), w - 1.6 * u, h * u, i % 2 ? C.blue : C.deep, 1.2 * u) + [0, 1, 2].filter((k) => (i * 2 + k) % 3 && h > 12 + k * 10).map((k) => f.rect(x + w / 2 - 2 * u, f.b(14 + h - k * 10), 4 * u, 5 * u, C.sun, 0.8 * u)).join(''); }).join('') + f.keys(20, C.cream, C.deep, C.deep); },
  // everything gold
  'golden-hour': (f) => f.bg(C.sun) + f.circle(f.x(0.66), f.b(56), 25 * f.u, C.white) + f.hill(f.x(0.1), 56, 66, C.gold) + f.hill(f.x(0.95), 43, 62, C.coral) + f.hill(f.x(0.3), 26, 90, C.wood) +
    [[-34, 30], [-25, 38], [-16, 32]].map(([x, h]) => { const X = f.W / 2 + x * f.u; return f.line(`M${X} ${f.b(4)}L${X} ${f.b(h)}`, C.maroon, 1.2 * f.u) + [0, 1, 2, 3].map((k) => f.ellipse(X - 2.4 * f.u, f.b(h - k * 4.2), 2.2 * f.u, 1.7 * f.u, C.maroon) + f.ellipse(X + 2.4 * f.u, f.b(h - k * 4.2 + 1.6), 2.2 * f.u, 1.7 * f.u, C.maroon)).join(''); }).join(''),
  // a sun half lost in soft bands of haze
  'lofi-electronic': (f) => f.bg(C.lilac) + f.circle(f.W / 2, f.b(58), 33 * f.u, C.coral) + [[62, -30, 74, C.lilac, 3], [53, -8, 90, C.lilac, 4.5], [44, -60, 88, C.blush, 9], [34, -22, 100, C.pink, 10], [23, -90, 130, C.blush, 11]].map(([t, x, w, c, h]) => f.rect(f.W / 2 + x * f.u, f.b(t), w * f.u, h * f.u, c, h * f.u / 2)).join('') + f.rect(0, f.b(12), f.W, 12 * f.u, C.plum),
  // a double bass under the stage light
  'late-night-jazz': (f) => { const x = f.W / 2, u = f.u; return f.bg(C.deep) + f.path(`M${x - 9 * u} 0L${x + 9 * u} 0L${x + 44 * u} ${f.b(14)}L${x - 44 * u} ${f.b(14)}Z`, C.blue) + f.rect(0, f.b(16), f.W, 16 * u, C.maroon) + f.ellipse(x, f.b(12), 44 * u, 6 * u, C.red) +
    f.rect(x - 0.8 * u, f.b(24), 1.6 * u, 13 * u, C.cream) + f.at(x, f.b(41), 0.72 * u, 7, violin(C.gold, C.dark, C.cream)); },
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
