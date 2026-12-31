// Builds public/og.png (1200x630), the picture shown when someone texts or posts a link.
// Colours match public/app.css. Run: node scripts/make-og.js (needs Playwright + Chromium).
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const PUB = path.join(__dirname, '..', 'public');
const art = 'data:image/svg+xml;base64,' + fs.readFileSync(path.join(PUB, 'echo.svg')).toString('base64');
const font = 'data:font/ttf;base64,' + fs.readFileSync(path.join(__dirname, '..', 'assets', 'fonts', 'Archivo-ExpandedExtraBold.ttf')).toString('base64');
const html = `<!doctype html><html><head>
<link href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:wght@600&display=swap" rel="stylesheet">
<style>
@font-face{font-family:Head;src:url(${font})}
body{margin:0;width:1200px;height:630px;background:#F4EBDB;color:#852D2B;position:relative;overflow:hidden}
h1{position:absolute;left:74px;top:70px;margin:0;font:400 92px/90px Head,sans-serif;letter-spacing:-.02em}
h1 span{background:#FBE44F;border-radius:26px;padding:0 20px;margin-left:-4px}
img{position:absolute;left:712px;top:176px;width:436px}
.brand{position:absolute;left:74px;bottom:50px;font:400 37px/33px Head,sans-serif;letter-spacing:-.02em}
.brand b{display:block;font-weight:400;color:#D63A32}
p{position:absolute;right:72px;bottom:60px;margin:0;font:600 25px/1.2 "Bricolage Grotesque",sans-serif;color:#6E3B36}
</style></head><body><h1>Little <span>HumBub’s</span>,<br>softly filling<br>the room<br>with love.</h1><img src="${art}">
<div class="brand">Little<b>HumBub’s</b></div><p>Your kids’ voices, woven into soft sound</p></body></html>`;

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
  await p.setContent(html, { waitUntil: 'networkidle' });
  await p.evaluate(() => document.fonts.ready);
  await p.screenshot({ path: path.join(PUB, 'og.png') });
  await b.close();
})();
