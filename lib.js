// Общее для run.js и server.js: настройки и список товаров.
const fs = require('fs'), path = require('path');
const ROOT = __dirname, IMG = /\.(jpe?g|png|webp)$/i;
const SETTINGS = path.join(ROOT, 'settings.json');
const loadSettings = () => { try { return JSON.parse(fs.readFileSync(SETTINGS, 'utf8')); } catch { return {}; } };
const saveSettings = (s) => fs.writeFileSync(SETTINGS, JSON.stringify(s, null, 1));
const productsDir = () => path.resolve(ROOT, loadSettings().productsDir || 'input');
const ls = (d) => { try { return fs.readdirSync(d).sort(); } catch { return []; } };
const imgs = (d) => ls(d).filter((f) => IMG.test(f)).map((f) => path.join(d, f));
// Каждый файл-картинка в папке = один товар. Подпапка = товар с несколькими фото.
function listItems() {
  const dir = productsDir(), out = [];
  for (const f of ls(dir)) {
    const p = path.join(dir, f); let st; try { st = fs.statSync(p); } catch { continue; }
    if (st.isFile() && IMG.test(f)) out.push({ name: f.replace(/\.[^.]+$/, ''), photos: [p] });
    else if (st.isDirectory()) { const ph = imgs(p); if (ph.length) out.push({ name: f, photos: ph }); }
  }
  return out;
}
module.exports = { ROOT, IMG, loadSettings, saveSettings, productsDir, ls, imgs, listItems };
