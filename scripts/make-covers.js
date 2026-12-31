// Builds the Little HumBub’s cover background used when a soundscape has no photo:
// public/cover-vertical.jpg (720x1280, the share video) and
// public/cover-square.jpg (1000x1000, cover art inside the MP3).
// Run: node scripts/make-covers.js (needs Playwright + Chromium).
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const PUB = path.join(__dirname, '..', 'public');
const art = 'data:image/svg+xml;base64,' + fs.readFileSync(path.join(PUB, 'echo.svg')).toString('base64');
const font = 'data:font/ttf;base64,' + fs.readFileSync(path.join(__dirname, '..', 'assets', 'fonts', 'Archivo-ExpandedExtraBold.ttf')).toString('base64');
// Orange, the characters, a stacked Little / HumBub’s logo, and a clear band in
// the middle where the server writes "I made this '<name>' soundscape..." (src/cover.js, with ffmpeg + libass and assets/fonts).
const page = (w, h, art_w, top, brand, logo) => `<!doctype html><html><head>
<style>
@font-face{font-family:Archivo;src:url(${font})}
html,body{margin:0;width:${w}px;height:${h}px;background:#ED9B20;color:#37311F;overflow:hidden;position:relative}
img{position:absolute;left:50%;top:${top}px;width:${art_w}px;transform:translateX(-50%)}
.brand{position:absolute;left:0;right:0;top:${brand}px;text-align:center}
h1{margin:0;font:400 ${logo}px/.95 Archivo,sans-serif;letter-spacing:-.03em}
h1 b{display:block;color:#E4522C;font-weight:400}
</style></head><body><img id="art" src="${art}"><div class="brand"><h1>Little<b>HumBub’s</b></h1></div><script>
// the orange character would vanish on the orange background: make it cream
window.recolour = async () => {
  const img = document.getElementById('art'); await img.decode();
  const c = document.createElement('canvas'); c.width = img.naturalWidth * 2; c.height = img.naturalHeight * 2;
  const x = c.getContext('2d'); x.drawImage(img, 0, 0, c.width, c.height);
  const d = x.getImageData(0, 0, c.width, c.height), p = d.data;
  for (let i = 0; i < p.length; i += 4) {
    const [r, g, b] = [p[i], p[i + 1], p[i + 2]];
    if (r > 200 && g > 120 && g < 185 && b < 90) { p[i] = 0xF3; p[i + 1] = 0xEC; p[i + 2] = 0xD6; } // mustard -> cream
  }
  x.putImageData(d, 0, 0); img.src = c.toDataURL(); await img.decode();
};
</script></body></html>`;

(async () => {
  const b = await chromium.launch();
  for (const [name, w, h, artW, top, brand, logo] of [['cover-vertical.jpg', 720, 1280, 520, 170, 1010, 72], ['cover-square.jpg', 1000, 1000, 460, 50, 770, 78]]) {
    const p = await b.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
    await p.setContent(page(w, h, artW, top, brand, logo), { waitUntil: 'networkidle' });
    await p.evaluate(() => document.fonts.ready);
    await p.evaluate(() => window.recolour());
    await p.screenshot({ path: path.join(PUB, name), type: 'jpeg', quality: 88 });
    await p.close();
  }
  await b.close();
})();
