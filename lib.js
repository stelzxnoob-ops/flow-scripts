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
const safe = (s) => String(s || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+/, '').trim();
const accounts = () => { const a = loadSettings().accounts; return a && a.length ? a : ['Основной']; };
const activeAccount = () => { const s = loadSettings(), a = accounts(); return a.includes(s.activeAccount) ? s.activeAccount : a[0]; };
const profileDir = (name) => path.join(ROOT, 'profiles', safe(name || activeAccount()));
const USAGE = path.join(ROOT, 'usage.json');
const today = () => new Date().toLocaleDateString('sv-SE');
const usage = () => { try { return JSON.parse(fs.readFileSync(USAGE, 'utf8')); } catch { return {}; } };
const addUsage = (acc, n) => { const u = usage(); u[acc] = u[acc] || {}; u[acc][today()] = (u[acc][today()] || 0) + n; fs.writeFileSync(USAGE, JSON.stringify(u, null, 1)); };
const usageToday = (acc) => (usage()[acc] || {})[today()] || 0;
module.exports = { safe, accounts, activeAccount, profileDir, addUsage, usageToday, ROOT, IMG, loadSettings, saveSettings, productsDir, ls, imgs, listItems };
