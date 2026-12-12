// Builds the Little Echoes cover background used when a soundscape has no photo:
// public/cover-vertical.jpg (720x1280, the share video) and
// public/cover-square.jpg (1000x1000, cover art inside the MP3).
// Run: node scripts/make-covers.js (needs Playwright + Chromium).
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const PUB = path.join(__dirname, '..', 'public');
const art = 'data:image/svg+xml;base64,' + fs.readFileSync(path.join(PUB, 'echo.svg')).toString('base64');
// Leaves a clear band in the middle where the server writes the soundscape's
// name (src/cover.js, with ffmpeg + libass and assets/fonts).
const page = (w, h, art_w, top, brand) => `<!doctype html><html><head>
<link href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@125,800&family=Bricolage+Grotesque:opsz,wght@12..96,700&display=block" rel="stylesheet">
<style>
html,body{margin:0;width:${w}px;height:${h}px;background:#DED9BF;color:#37311F;overflow:hidden;position:relative}
img{position:absolute;left:50%;top:${top}px;width:${art_w}px;transform:translateX(-50%)}
.brand{position:absolute;left:0;right:0;top:${brand}px;text-align:center}
h1{margin:0;font:800 ${Math.round(w / 15)}px/1 Archivo,sans-serif;font-stretch:125%;letter-spacing:-.03em}
h1 b{color:#E4522C;font-weight:800}
p{margin:${Math.round(w / 60)}px 0 0;font:700 ${Math.round(w / 34)}px/1.3 "Bricolage Grotesque",sans-serif;color:#6B6452}
</style></head><body><img src="${art}"><div class="brand"><h1>Little <b>Echoes</b></h1><p>Little voices, softly filling the room.</p></div></body></html>`;

(async () => {
  const b = await chromium.launch();
  for (const [name, w, h, artW, top, brand] of [['cover-vertical.jpg', 720, 1280, 520, 200, 1090], ['cover-square.jpg', 1000, 1000, 480, 60, 830]]) {
    const p = await b.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
    await p.setContent(page(w, h, artW, top, brand), { waitUntil: 'networkidle' });
    await p.evaluate(() => document.fonts.ready);
    await p.screenshot({ path: path.join(PUB, name), type: 'jpeg', quality: 88 });
    await p.close();
  }
  await b.close();
})();
