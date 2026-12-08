// Пакетная генерация в Google Flow. Запуск: node run.js [--login|--inspect|--only slot|--item имя]
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const { productsDir, listItems, loadSettings } = require('./lib');
const { ensureChrome, PORT } = require('./chrome');
const ROOT = __dirname;
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const val = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const IMG = /\.(jpe?g|png|webp)$/i;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').trim();
const files = (dir) => fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => IMG.test(f)).sort().map((f) => path.join(dir, f)) : [];

async function first(page, list, { timeout = 3000, visible = true } = {}) {
  for (const sel of list) {
    const loc = page.locator(sel).first();
    try { await loc.waitFor({ state: visible ? 'visible' : 'attached', timeout }); return loc; } catch {}
  }
  return null;
}

async function srcs(page) {
  return page.evaluate((sels) => {
    const out = new Set();
    for (const s of sels) document.querySelectorAll(s).forEach((i) => {
      if (i.tagName === 'IMG' && i.naturalWidth >= 400 && i.src) out.add(i.src);
    });
    return [...out];
  }, cfg.selectors.resultImg);
}

async function getBytes(page, url) {
  try {
    const b64 = await page.evaluate(async (u) => {
      const r = await fetch(u); if (!r.ok) throw new Error('http ' + r.status); const b = await r.blob();
      return await new Promise((ok) => { const f = new FileReader(); f.onload = () => ok(f.result.split(',')[1]); f.readAsDataURL(b); });
    }, url);
    return Buffer.from(b64, 'base64');
  } catch { const r = await page.context().request.get(url); return await r.body(); }
}
const extOf = (b) => (b[0] === 0xff && b[1] === 0xd8 ? '.jpg' : b[0] === 0x89 && b[1] === 0x50 ? '.png' : b.slice(0, 4).toString() === 'RIFF' ? '.webp' : '.png');
const mimeOf = (b) => ({ '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' }[extOf(b)]);
// Упрощённый «отпечаток» картинки (16x16, чёрно-белый) — чтобы отличать результат от загруженных референсов.
async function hashBuf(buf, cover = false) { // cover: центральный квадрат (как миниатюры в библиотеке)
  try {
    return await globalThis.__page.evaluate(async ([b64, mime, cover]) => { // без новых вкладок: createImageBitmap + OffscreenCanvas
      const bin = atob(b64), u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      const bmp = await createImageBitmap(new Blob([u8], { type: mime }));
      const c = new OffscreenCanvas(16, 16), x = c.getContext('2d');
      if (cover) { const s = Math.min(bmp.width, bmp.height); x.drawImage(bmp, (bmp.width - s) / 2, (bmp.height - s) / 2, s, s, 0, 0, 16, 16); } else x.drawImage(bmp, 0, 0, 16, 16);
      const d = x.getImageData(0, 0, 16, 16).data, g = []; for (let i = 0; i < d.length; i += 4) g.push(d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11);
      const m = g.reduce((s, v) => s + v, 0) / g.length; return g.map((v) => (v > m ? '1' : '0')).join('');
    }, [buf.toString('base64'), mimeOf(buf), cover]);
  } catch { return null; }
}
const hamming = (a, b) => { let n = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++; return n; };

// ---- «Зрение»: снимки шагов и автопроверки ----
const LIVE = path.join(ROOT, 'live');
let cur = { key: '', n: 0, clicked: false };
async function snap(page, label) {
  try {
    const dir = path.join(LIVE, 'steps', cur.key); fs.mkdirSync(dir, { recursive: true });
    const name = String(++cur.n).padStart(2, '0') + '-' + label + '.jpg';
    await page.screenshot({ path: path.join(dir, name), type: 'jpeg', quality: 60, timeout: 8000 });
    console.log(`@@STEP ${cur.key}|${name}`);
  } catch {}
}
function pruneSteps() { // оставляем 6 последних слотов
  const base = path.join(LIVE, 'steps'); if (!fs.existsSync(base)) return;
  const dirs = fs.readdirSync(base).map((d) => ({ d, t: fs.statSync(path.join(base, d)).mtimeMs })).sort((a, b) => b.t - a.t);
  dirs.slice(6).forEach((x) => fs.rmSync(path.join(base, x.d), { recursive: true, force: true }));
}
const warn = (m) => console.log('@@WARN ' + m);
const PROBLEM_SRC = '(don.?t see|do not see|can.?t see|cannot see|no reference|not attached|haven.?t (received|attached)|please (upload|attach)|не вижу|прикрепите|загрузите|лимит|квот|исчерп|limit|quota|exceed|слишком много|too many|ошибк|не удалось|failed|something went wrong|try again|попробуйте (ещё|еще|снова)|заблокирован|нарушает|policy)';
const REFS_RE = /(don.?t see|do not see|can.?t see|cannot see|no reference|not attached|haven.?t (received|attached)|please (upload|attach)|не вижу|прикрепите|загрузите)/i;
const LIMIT_RE = /(лимит|квот|исчерп|limit|quota|exceed|слишком много|too many)/i;
async function problems(page) { // строки текста на странице, похожие на ошибку или лимит
  return page.evaluate((src) => {
    const re = new RegExp(src, 'i'), out = new Set();
    (document.body.innerText || '').split('\n').forEach((l) => { l = l.trim(); if (l && l.length < 700 && re.test(l)) out.add(l); });
    return [...out].slice(0, 12);
  }, PROBLEM_SRC).catch(() => []);
}
const imgCount = (page) => page.evaluate(() => document.querySelectorAll('img').length).catch(() => 0);


// ---- Прикрепление референсов: несколько способов + проверка, что в окне запроса что-то прибавилось ----
const RECIPE = path.join(ROOT, 'attach_recipe.json'), STRAT_FILE = path.join(ROOT, 'attach_strategy.json');
async function composerCount(page) { // сколько картинок/«чипов» в окне запроса
  return page.evaluate(([boxSels, addSels]) => {
    const q = (sels) => { for (const s of sels) { try { const e = document.querySelector(s); if (e) return e; } catch {} } return null; };
    const box = q(boxSels), add = q(addSels); if (!box) return 0;
    let c = box; for (let i = 0; i < 8 && c.parentElement; i++) { c = c.parentElement; if (add && c.contains(add)) break; }
    return c.querySelectorAll('img, canvas, video, [class*=chip i], [class*=attach i], [class*=ingredient i], [class*=thumb i], [class*=preview i]').length;
  }, [cfg.selectors.promptBox, cfg.selectors.promptAddBtn]).catch(() => 0);
}
const fileData = (f) => { const b = fs.readFileSync(f); return { name: path.basename(f), type: mimeOf(b), b64: b.toString('base64') }; };
async function attachPaste(page, list) { // как Ctrl+V с картинкой
  const box = await first(page, cfg.selectors.promptBox); if (!box) throw new Error('ATTACH: нет поля промпта для вставки.');
  await box.click();
  for (const f of list) {
    await page.evaluate(([d, sels]) => {
      const el = (() => { for (const s of sels) { const e = document.querySelector(s); if (e) return e; } return document.activeElement; })();
      const bin = atob(d.b64), u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      const dt = new DataTransfer(); dt.items.add(new File([u8], d.name, { type: d.type })); el.focus();
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, [fileData(f), cfg.selectors.promptBox]);
    await sleep(2500);
  }
}
async function attachDrop(page, list) { // как перетаскивание файла в окно запроса
  for (const f of list) {
    await page.evaluate(([d, sels]) => {
      const box = (() => { for (const s of sels) { const e = document.querySelector(s); if (e) return e; } return document.body; })();
      let t = box; for (let i = 0; i < 4 && t.parentElement; i++) t = t.parentElement;
      const bin = atob(d.b64), u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      const dt = new DataTransfer(); dt.items.add(new File([u8], d.name, { type: d.type }));
      for (const type of ['dragenter', 'dragover', 'drop']) t.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
    }, [fileData(f), cfg.selectors.promptBox]);
    await sleep(2500);
  }
}
// Запись: пользователь один раз прикрепляет референс руками, программа запоминает клики.
const CAPTURE_JS = `(() => {
  if (window.__fbRecOn) return; window.__fbRecOn = true;
  const vis = (e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
  const KEY = 'button,[role=button],[role=menuitem],[role=option],[role=tab],a,li,mat-option,[tabindex]';
  document.addEventListener('click', (ev) => {
    const el = ev.target; if (el.closest && el.closest('#flowbatch-open,#flowbatch-frame')) return;
    const t = (el.closest && el.closest(KEY)) || el;
    const aria = t.getAttribute('aria-label'), text = (t.innerText || '').trim().slice(0, 40), tag = t.tagName.toLowerCase(), role = t.getAttribute('role');
    const cls = (t.getAttribute('class') || '').split(/\\s+/).filter((c) => c && !/^(ng-|mat-mdc-|cdk-)/.test(c)).slice(0, 2).join('.');
    const clsOf = (x) => (x.getAttribute('class') || '').split(/\\s+/).filter((c) => c && !/^(ng-|mat-mdc-|cdk-)/.test(c)).slice(0, 2).join('.');
    const inOv = !!t.closest('.cdk-overlay-pane');
    const same = [...document.querySelectorAll(tag)].filter((x) => vis(x) && x.getAttribute('aria-label') === aria && (x.innerText || '').trim().slice(0, 40) === text && clsOf(x) === cls && (!inOv || x.closest('.cdk-overlay-pane')));
    const hasImg = t.tagName === 'IMG' || !!t.querySelector('img') || /url\\(/.test(getComputedStyle(t).backgroundImage);
    window.__fbRec({ tag, aria, text, role, cls, inOverlay: inOv, hasImg, idx: Math.max(0, same.indexOf(t)), count: same.length });
  }, true);
})()`;
async function findByDesc(page, d) {
  const h = await page.evaluateHandle((d) => {
    const vis = (e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
    const clsOf = (x) => (x.getAttribute('class') || '').split(/\s+/).filter((c) => c && !/^(ng-|mat-mdc-|cdk-)/.test(c)).slice(0, 2).join('.');
    let c = [...document.querySelectorAll(d.tag)].filter((x) => vis(x) && x.getAttribute('aria-label') === d.aria && (x.innerText || '').trim().slice(0, 40) === d.text && clsOf(x) === (d.cls || '') && (!d.inOverlay || x.closest('.cdk-overlay-pane')));
    // «новейший» элемент списка: если при записи кликнули по последнему (или список был из одного) — берём последний; если по первому — первый
    const i = d.count <= 1 || d.idx === d.count - 1 ? c.length - 1 : Math.min(d.idx || 0, c.length - 1);
    return c[i] || null;
  }, d);
  const el = h.asElement(); if (!el) await h.dispose(); return el;
}
async function attachRecipe(page, list) {
  const rec = JSON.parse(fs.readFileSync(RECIPE, 'utf8'));
  for (const file of list) {
    for (let i = 0; i < rec.steps.length; i++) {
      const s = rec.steps[i]; if (s.type === 'file') continue;
      await sleep(Math.min(Math.max(s.wait || 0, 400), 8000));
      let el = null; for (let k = 0; k < 8 && !el; k++) { el = await findByDesc(page, s); if (!el) await sleep(500); }
      if (!el) throw new Error(`ATTACH: не найден элемент записанного шага ${i + 1} («${s.text || s.aria || s.tag}»). Запишите прикрепление заново.`);
      const next = rec.steps[i + 1];
      if (next && next.type === 'file') { const [fc] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), el.click()]); await fc.setFiles(file); }
      else await el.click();
    }
    await sleep(2500);
  }
}
async function recordAttach(page, lib = false) {
  const sample = [...files(path.join(ROOT, cfg.slots[0].foundationDir)), ...listItems().flatMap((i) => i.photos)][0];
  if (!lib && !sample) throw new Error('Для записи нужен хотя бы один образец (шаг 3) или фото товара.');
  const steps = []; let t0 = Date.now();
  const push = (s) => { steps.push({ ...s, wait: Date.now() - t0 }); t0 = Date.now(); console.log('@@REC ' + steps.length + ' ' + (s.type === 'file' ? 'выбор файла' : '«' + (s.text || s.aria || s.tag) + '»')); };
  await page.exposeBinding('__fbRec', (_, d) => push({ type: 'click', ...d }));
  page.on('filechooser', async (fc) => { if (lib) { await fc.setFiles([]).catch(() => {}); return; } push({ type: 'file' }); await fc.setFiles(sample); });
  await page.evaluate(CAPTURE_JS);
  console.log(lib ? 'Запись идёт. В окне Flow: «+» → кликните по ОДНОМУ образцу в библиотеке (он должен прикрепиться к запросу). Затем нажмите «Готово» в панели.'
    : 'Запись идёт. В окне Flow прикрепите ОДИН референс руками: «+» → «Загрузить» → (файл подставится сам) → клик по картинке, если нужно. Когда референс виден в поле запроса, нажмите «Готово» в панели.');
  await new Promise((r) => process.stdin.once('data', r));
  if (lib) {
    if (!steps.some((s) => s.type === 'click')) throw new Error('В записи нет кликов. Повторите: «+» → клик по образцу.');
    // выбор образца = последний клик по картинке; всё после него (закрыть, убрать и т.п.) отбрасываем
    let pi = -1; steps.forEach((s, i) => { if (s.type === 'click' && s.hasImg) pi = i; });
    if (pi < 0) pi = steps.length - 1;
    steps.length = pi + 1; steps[pi].pick = true;
  } else if (!steps.some((s) => s.type === 'file')) throw new Error('В записи не было выбора файла. Повторите: «+» → «Загрузить».');
  fs.writeFileSync(lib ? LIB_RECIPE : RECIPE, JSON.stringify({ savedAt: new Date().toISOString(), steps }, null, 1));
  console.log(`Записано шагов: ${steps.length}.`);
}
function strategies() {
  const all = [...(fs.existsSync(RECIPE) ? ['recipe'] : []), 'menu', 'paste', 'drop'];
  let good = null; try { good = JSON.parse(fs.readFileSync(STRAT_FILE, 'utf8')).good; } catch {}
  return good && all.includes(good) ? [good, ...all.filter((x) => x !== good)] : all;
}
async function attachRefs(page, list, strat) {
  if (!list.length) return;
  if (strat === 'recipe') return attachRecipe(page, list);
  if (strat === 'paste') return attachPaste(page, list);
  if (strat === 'drop') return attachDrop(page, list);
  return attachMenu(page, list);
}


// ---- Библиотека проекта Flow: образцы загружены один раз, дальше выбираем их по картинке ----
const LIB_RECIPE = path.join(ROOT, 'attach_library_recipe.json'), LIB_FILE = path.join(ROOT, 'library.json');
const projectId = (u) => (String(u).match(/\/project\/([^/?#]+)/) || [])[1] || String(u).split('?')[0];
async function pickByHash(page, file, d = {}) { // найти среди видимых миниатюр ту, что похожа на файл образца, вернуть локатор
  const target = fs.readFileSync(file);
  const targets = [await hashBuf(target), await hashBuf(target, true)].filter(Boolean);
  if (!targets.length) throw new Error('ATTACH: не удалось посчитать отпечаток образца ' + path.basename(file));
  const list = await page.evaluate(() => {
    const ov = [...document.querySelectorAll('.cdk-overlay-pane')], scope = ov.length ? ov : [document], out = []; let id = 0;
    document.querySelectorAll('[data-fbpick]').forEach((e) => e.removeAttribute('data-fbpick'));
    for (const s of scope) for (const e of s.querySelectorAll('img, [style*="background-image"]')) {
      const b = e.getBoundingClientRect(); if (b.width < 24 || b.height < 24 || e.closest('#flowbatch-frame')) continue;
      const src = e.tagName === 'IMG' ? (e.currentSrc || e.src) : ((getComputedStyle(e).backgroundImage.match(/url\(["']?(.*?)["']?\)/) || [])[1]);
      if (!src) continue; e.setAttribute('data-fbpick', String(id)); out.push({ id: id++, src });
    }
    return out.slice(0, 80);
  });
  let best = null;
  for (const c of list) {
    let buf; try { buf = await getBytes(page, c.src); } catch { continue; }
    const h = await hashBuf(buf); if (!h) continue;
    const dist = Math.min(...targets.map((t) => hamming(t, h)));
    if (process.env.FB_DEBUG) console.log('DBG pick', c.id, dist);
    if (!best || dist < best.dist) best = { ...c, dist };
  }
  if (!best || best.dist > (cfg.pickThreshold ?? 70)) throw new Error(`ATTACH: образец «${path.basename(file)}» не найден среди ${list.length} картинок в окне (лучшее совпадение: ${best ? best.dist : '—'}). Нажмите «Загрузить образцы в проект Flow».`);
  return page.locator(`[data-fbpick="${best.id}"]`).first();
}
async function attachLibrary(page, file, mode) {
  if (mode === 'recipe' && fs.existsSync(LIB_RECIPE)) {
    const rec = JSON.parse(fs.readFileSync(LIB_RECIPE, 'utf8')), clicks = rec.steps.filter((s) => s.type === 'click');
    for (let i = 0; i < clicks.length; i++) {
      const s = clicks[i]; await sleep(Math.min(Math.max(s.wait || 0, 400), 6000));
      if (i === clicks.length - 1 || s.pick) { await (await pickByHash(page, file)).click(); continue; }
      let el = null; for (let k = 0; k < 8 && !el; k++) { el = await findByDesc(page, s); if (!el) await sleep(500); }
      if (!el) throw new Error(`ATTACH: не найден элемент записанного шага ${i + 1} («${s.text || s.aria || s.tag}»). Запишите выбор из библиотеки заново.`);
      await el.click();
    }
  } else { // без записи: открыть «+» и поискать образец среди миниатюр
    const add = await first(page, cfg.selectors.promptAddBtn); if (!add) throw new Error('ATTACH: не найдена кнопка «+» в окне запроса.');
    await add.click(); await sleep(1500);
    await (await pickByHash(page, file)).click();
  }
  await sleep(1800);
}
async function uploadLibrary(page) { // один раз: загрузить образцы в библиотеку текущего проекта
  const all = cfg.slots.flatMap((s) => files(path.join(ROOT, s.foundationDir)).map((f) => ({ slot: s.name, f })));
  if (!all.length) throw new Error('Нет образцов: добавьте фото в шаге 3.');
  cur = { key: 'library', n: 0, clicked: false };
  console.log(`Загружаю ${all.length} образцов в проект Flow...`);
  await attachMenu(page, all.map((x) => x.f));
  await snap(page, 'library-uploaded');
  const hashes = {}; for (const x of all) hashes[x.slot] = await hashBuf(fs.readFileSync(x.f));
  fs.writeFileSync(LIB_FILE, JSON.stringify({ project: projectId(page.url()), at: new Date().toISOString(), files: all.map((x) => path.basename(x.f)), hashes }, null, 1));
  console.log('Образцы загружены в проект. Теперь для каждой генерации программа будет выбирать их из библиотеки.');
}
async function clearComposer(page) { // убрать уже прикреплённое в окне запроса (остатки прошлой попытки)
  for (let round = 0; round < 6; round++) {
    const clicked = await page.evaluate(([boxSels, addSels, genSels]) => {
      const q = (sels) => { for (const s of sels) { try { const e = document.querySelector(s); if (e) return e; } catch {} } return null; };
      const box = q(boxSels), add = q(addSels), gen = q(genSels); if (!box) return false;
      let c = box; for (let i = 0; i < 8 && c.parentElement; i++) { c = c.parentElement; if (add && c.contains(add)) break; }
      const re = /(remove|delete|удал|убрать|^close$|^cancel$|^clear$|закрыть|очистить)/i;
      for (const b of c.querySelectorAll('button,[role=button]')) {
        if (b === add || b === gen || add?.contains(b) || gen?.contains(b)) continue;
        const label = (b.getAttribute('aria-label') || '') + ' ' + (b.innerText || '').trim();
        if (re.test(label.trim()) && b.getBoundingClientRect().width > 0) { b.click(); return true; }
      }
      return false;
    }, [cfg.selectors.promptBox, cfg.selectors.promptAddBtn, cfg.selectors.generateBtn]).catch(() => false);
    if (!clicked) return; await sleep(500);
  }
}
async function closeOverlays(page) { // закрыть открытые меню/окна, которые перекрывают страницу
  for (let i = 0; i < 4; i++) {
    const bd = page.locator('.cdk-overlay-backdrop-showing, .cdk-overlay-backdrop.cdk-overlay-dark-backdrop').first();
    if (!(await bd.isVisible().catch(() => false))) return;
    await page.keyboard.press('Escape'); await sleep(700);
    if (i === 2 && await bd.isVisible().catch(() => false)) await bd.click({ position: { x: 5, y: 5 }, force: true }).catch(() => {});
  }
}

async function attachMenu(page, list) {
  if (!list.length) return;
  const wait = () => sleep(4000 + list.length * 1500); // дать картинкам загрузиться
  const input = await first(page, cfg.selectors.fileInput, { timeout: 1000, visible: false });
  if (input) { await input.setInputFiles(list); return wait(); }
  const add = await first(page, cfg.selectors.promptAddBtn);
  if (!add) throw new Error('ATTACH: не найдена кнопка «+» в окне запроса (selectors.promptAddBtn).');
  await add.click();
  const item = await first(page, cfg.selectors.uploadItem, { timeout: 3000 });
  if (!item) { await page.screenshot({ path: path.join(ROOT, 'inspect_menu.png') }).catch(() => {}); throw new Error('ATTACH: не найден пункт «Загрузить» в меню «+» (selectors.uploadItem). Снимок меню: inspect_menu.png'); }
  const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), item.click()]);
  await chooser.setFiles(list);
  await sleep(3000); await snap(page, 'refs-3s');
  await wait();
  await page.screenshot({ path: path.join(ROOT, 'inspect_after_upload.png') }).catch(() => {}); // для диагностики: что видно после загрузки
  await snap(page, 'refs');
  await page.evaluate(() => [...document.querySelectorAll('.cdk-overlay-pane, [role=textbox]')].map((e) => { const p = e.closest('form,section,[class*=composer],[class*=prompt]') || e.parentElement; return (p || e).outerHTML.slice(0, 5000); }).join('\n\n=====\n\n')).then((h) => fs.writeFileSync(path.join(ROOT, 'inspect_composer.html'), h)).catch(() => {});
  await closeOverlays(page);
}

// Встроенная панель справа может перекрыть элементы Flow: на время слота она не перехватывает клики.
async function shieldPanel(page, on) {
  await page.evaluate(([on, sels]) => {
    const f = document.getElementById('flowbatch-frame'); if (!f) return;
    if (!on) { f.style.pointerEvents = ''; return; }
    const fr = f.getBoundingClientRect(), hit = (e) => { const b = e.getBoundingClientRect(); return b.width && b.right > fr.left && b.left < fr.right && b.bottom > fr.top && b.top < fr.bottom; };
    if (sels.some((s) => { try { return [...document.querySelectorAll(s)].some(hit); } catch { return false; } })) f.style.pointerEvents = 'none';
  }, [on, [...cfg.selectors.promptBox, ...cfg.selectors.promptAddBtn, ...cfg.selectors.generateBtn]]).catch(() => {});
}

async function generate(page, prompt, refs, outBase, bases = []) {
  await closeOverlays(page);
  await clearComposer(page);
  await shieldPanel(page, true);
  try { return await generate_(page, prompt, refs, outBase, bases); } finally { await shieldPanel(page, false); }
}

async function generate_(page, prompt, refs, outBase, bases = []) {
  for (const bf of bases) { // образцы — из библиотеки проекта (находим по картинке)
    const m0 = await composerCount(page);
    await attachLibrary(page, bf, cur.libMode);
    await closeOverlays(page);
    await snap(page, 'library-' + path.basename(bf).slice(0, 12));
    if ((await composerCount(page)) <= m0) {
      warn(`Образец «${path.basename(bf)}» выбран из библиотеки, но в окне запроса ничего не прибавилось.`);
      if (!cur.lastStrategy) throw new Error('ATTACH: образец из библиотеки не прикрепился.');
    }
  }
  const strat = cur.strategy, n0 = await composerCount(page);
  await attachRefs(page, refs, strat);
  await closeOverlays(page);
  const grew = (await composerCount(page)) - n0;
  await snap(page, 'attached-' + strat);
  if (refs.length && grew <= 0) {
    warn(`Способ «${strat}»: в окне запроса ничего не прибавилось — референсы, скорее всего, не прикрепились.`);
    if (!cur.lastStrategy) throw new Error('ATTACH: способ «' + strat + '» не сработал.');
  }
  const before = new Set(await srcs(page)); // всё, что уже на странице (в т.ч. загруженные референсы), результатом не считаем
  const box = await first(page, cfg.selectors.promptBox);
  if (!box) throw new Error('Не нашёл поле промпта (selectors.promptBox).');
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const typed = async (insert) => {
    await box.click();
    await page.keyboard.press('Control+A'); await page.keyboard.press('Delete');
    if (insert) await page.keyboard.insertText(prompt); else await box.fill(prompt).catch(async () => { await page.keyboard.insertText(prompt); });
    return norm(await box.innerText().catch(() => '')).includes(norm(prompt).slice(0, 25));
  };
  if (!(await typed(false)) && !(await typed(true))) throw new Error('Промпт не вписался в поле (после двух попыток).');
  await snap(page, 'prompt');
  const baseline = new Set(await problems(page)); // что уже написано на странице до запуска — не считаем проблемой
  const gen = await first(page, cfg.selectors.generateBtn);
  if (gen) await gen.click(); else await page.keyboard.press('Control+Enter');
  cur.clicked = true;
  await sleep(3000); await snap(page, 'generating');
  // ждём новые картинки и пока их число перестанет расти; параллельно следим за сообщениями об ошибке/лимите
  const refHashes = []; for (const f of [...bases, ...refs]) { const h = await hashBuf(fs.readFileSync(f)); if (h) refHashes.push(h); }
  const end = Date.now() + cfg.waitSeconds * 1000, warned = new Set();
  let fresh = [], stable = 0, last = -1, results = [];
  const collect = async (urls) => { // скачать и отсеять референсы/мелочь
    const keep = [];
    for (const u of urls) {
      let buf; try { buf = await getBytes(page, u); } catch { continue; }
      if (buf.length < (+process.env.FB_MIN_BYTES || 3000)) continue;
      const h = await hashBuf(buf);
      if (process.env.FB_DEBUG) console.log('DBG', u.slice(0, 40), buf.length, h ? Math.min(...refHashes.map((x) => hamming(x, h))) : 'nohash', 'refs', refHashes.length);
      if (h && refHashes.some((x) => hamming(x, h) <= 10)) { if (!warned.has('ref')) { warned.add('ref'); warn('Найдена картинка, похожая на ваш референс: это не результат, пропускаю.'); } continue; }
      keep.push(buf);
    }
    return keep;
  };
  while (Date.now() < end) {
    await sleep(3000);
    for (const l of await problems(page)) {
      if (baseline.has(l) || warned.has(l)) continue; warned.add(l); warn('Flow пишет: «' + l + '»');
      if (LIMIT_RE.test(l) && !REFS_RE.test(l)) { await snap(page, 'limit'); throw new Error('LIMIT: ' + l); }
      if (REFS_RE.test(l) && !fresh.length) { await snap(page, 'no-refs'); throw new Error('REFS: агент Flow пишет, что референсы не прикреплены: ' + l.slice(0, 120)); }
      if (!fresh.length) { await snap(page, 'flow-error'); throw new Error('Flow показал ошибку: ' + l); }
    }
    fresh = (await srcs(page)).filter((s) => !before.has(s));
    if (fresh.length && fresh.length === last) {
      if (++stable >= 3) {
        results = await collect(fresh);
        if (results.length) break;
        fresh.forEach((u) => before.add(u)); fresh = []; stable = 0; last = -1; continue; // всё было референсами — ждём дальше
      }
    } else stable = 0;
    last = fresh.length;
  }
  if (!results.length) { await snap(page, 'no-result'); throw new Error('Результат не появился за ' + cfg.waitSeconds + ' c. (картинки были только референсами или их нет)'); }
  let saved = 0;
  results.forEach((buf, i) => { const f = `${outBase}_${String.fromCharCode(97 + i)}${extOf(buf)}`; fs.writeFileSync(f, buf); saved++; });
  await snap(page, 'result');
  return saved;
}

(async () => {
  if (!flag('--login') && !flag('--inspect') && !flag('--record-attach') && !flag('--record-library') && !flag('--upload-library') && !read(cfg.masterPromptFile)) { console.log('ОШИБКА: мастер-промпт пустой. Впишите его в интерфейсе (шаг 2).'); return; }
  try { await ensureChrome(console.log); } catch (e) { console.log('ОШИБКА: ' + e.message); return; }
  if (flag('--login')) { console.log('Chrome открыт. Войдите в Google в этом окне и откройте Flow. Панель программы: значок расширения справа от адресной строки.'); return; }
  const browser = await chromium.connectOverCDP('http://127.0.0.1:' + PORT);
  const ctx = browser.contexts()[0]; globalThis.__ctx = ctx;
  const isFlow = (p) => new RegExp(cfg.pageMatch || '(labs|flow)\\.google').test(p.url());
  let page = ctx.pages().find((p) => isFlow(p) && /\/project\//.test(p.url())) || ctx.pages().find(isFlow);
  if (!page) { page = await ctx.newPage(); await page.goto(cfg.flowUrl); }
  await page.bringToFront(); globalThis.__page = page;

  if (flag('--record-attach')) { await recordAttach(page); await browser.close(); return; }
  if (flag('--record-library')) { await recordAttach(page, true); await browser.close(); return; }
  if (flag('--upload-library')) { await uploadLibrary(page); await browser.close(); return; }
  if (flag('--inspect')) {
    console.log('Откройте в Flow экран создания картинки (с полем промпта), затем нажмите Enter здесь.');
    await new Promise((r) => process.stdin.once('data', r));
    const info = await page.evaluate(() => {
      const vis = (e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
      const d = (e) => ({ tag: e.tagName.toLowerCase(), text: (e.innerText || '').trim().slice(0, 40), aria: (e.getAttribute('aria-label') || '').includes('@') ? '[скрыто]' : e.getAttribute('aria-label'), type: e.getAttribute('type'), role: e.getAttribute('role'),
        id: e.id || null, cls: (e.getAttribute('class') || '').slice(0, 80), ph: e.getAttribute('placeholder'), testid: e.getAttribute('data-testid'), visible: vis(e), html: e.outerHTML.includes('@') ? '' : e.outerHTML.slice(0, 160) });
      return { url: location.href, title: document.title,
        buttons: [...document.querySelectorAll('button,[role=button]')].map(d),
        inputs: [...document.querySelectorAll('input,textarea,[contenteditable=true],[role=textbox]')].map(d),
        imgs: [...document.querySelectorAll('img')].filter((i) => i.naturalWidth > 100).slice(0, 30).map((i) => ({ w: i.naturalWidth, h: i.naturalHeight, cls: (i.className || '').toString().slice(0, 60), src: (i.src || '').slice(0, 60) })) };
    });
    fs.writeFileSync(path.join(ROOT, 'inspect.json'), JSON.stringify(info, null, 1));
    await page.screenshot({ path: path.join(ROOT, 'inspect.png') });
    console.log('Готово: inspect.json и inspect.png. Пришлите их мне — подгоню селекторы.');
    await browser.close(); return;
  }

  const master = read(cfg.masterPromptFile);
  if (!master) { console.log('ОШИБКА: мастер-промпт пустой. Впишите его в интерфейсе (шаг 2) или в prompts/master.txt.'); await browser.close(); return; }
  const only = val('--only'), pick = val('--items') ? val('--items').split('|') : (val('--item') ? [val('--item')] : null);
  const items = listItems().filter((it) => !pick || pick.includes(it.name));
  console.log(`Папка товаров: ${productsDir()}`);
  if (!items.length) console.log('В папке нет фото товаров.');
  const slots = cfg.slots.filter((s) => !only || s.name === only);
  console.log(`@@TOTAL ${items.length * slots.length}`);

  let fatal = false, fails = 0, stop = '';
  fs.rmSync(path.join(LIVE, 'steps'), { recursive: true, force: true });
  for (const item of items) {
    if (fatal) break;
    const outDir = path.join(ROOT, 'output', item.name); fs.mkdirSync(outDir, { recursive: true });
    for (const slot of slots) {
      if (fatal) break;
      if (fs.readdirSync(outDir).some((f) => f.startsWith(slot.name + '_') && !f.includes('_error'))) { console.log(`[${item.name}] ${slot.name}: уже есть, пропускаю`); console.log(`@@SKIP ${item.name}|${slot.name}`); continue; }
      const prompt = [master, read(slot.promptFile)].filter(Boolean).join('\n\n');
      const useLib = !!loadSettings().useLibrary, baseFiles = files(path.join(ROOT, slot.foundationDir)), productFiles = slot.withProduct ? item.photos : [];
      const refs = useLib ? productFiles : [...baseFiles, ...productFiles], bases = useLib ? baseFiles : [];
      console.log(`@@START ${item.name}|${slot.name}`);
      console.log(`[${item.name}] ${slot.name}: ${refs.length} реф., генерирую...`);
      try {
        if (cfg.selectors.newProject.length) { const np = await first(page, cfg.selectors.newProject, { timeout: 1500 }); if (np) { await np.click(); await sleep(2500); } }
        let n; const strs = strategies(), maxAttempts = Math.max((cfg.retries ?? 1) + 1, strs.length);
        for (let attempt = 0; ; attempt++) {
          const si = Math.min(attempt, strs.length - 1);
          const libModes = [...(fs.existsSync(LIB_RECIPE) ? ['recipe'] : []), 'auto'];
          cur = { key: `${item.name}__${slot.name}`, n: attempt ? cur.n : 0, clicked: false, strategy: strs[si], lastStrategy: si === strs.length - 1, libMode: libModes[Math.min(attempt, libModes.length - 1)] };
          try { n = await generate(page, prompt, refs, path.join(outDir, slot.name), bases); fs.writeFileSync(STRAT_FILE, JSON.stringify({ good: cur.strategy })); break; }
          catch (e) { // повтор: до запуска генерации, либо если агент написал, что нет референсов (лимит при этом не тратится)
            const retriable = (!cur.clicked || /^REFS/.test(e.message)) && attempt < maxAttempts - 1 && !/^(Не нашёл|LIMIT)/.test(e.message);
            if (retriable) { warn(`Повтор ${attempt + 1} (следующий способ прикрепления: «${strs[Math.min(attempt + 1, strs.length - 1)]}»): ${e.message}`); await closeOverlays(page); await sleep(2500); continue; }
            throw e;
          }
        }
        fs.rmSync(path.join(outDir, slot.name + '_error.png'), { force: true }); console.log(`   готово, вариантов: ${n}`); fails = 0; console.log(`@@DONE ${item.name}|${slot.name}#${n}`);
      } catch (e) {
        console.log('ОШИБКА: ' + e.message); console.log(`@@FAIL ${item.name}|${slot.name}`);
        if (/^LIMIT/.test(e.message)) { console.log('@@LIMIT'); stop = 'Похоже, исчерпан дневной лимит этого аккаунта. Переключите аккаунт (блок «Подготовка») и запустите снова: готовые слоты пропустятся.'; fatal = true; }
        else if (/^Не нашёл/.test(e.message)) { stop = 'Не найден элемент на странице Flow. Нужна настройка селекторов (Подготовка → Проверить страницу Flow).'; fatal = true; }
        else if (++fails >= 2) { stop = 'Две ошибки подряд — остановлено. Посмотрите шаги и предупреждения в панели.'; fatal = true; }
        cur.key = cur.key || `${item.name}__${slot.name}`; await snap(page, 'error');
        await page.screenshot({ path: path.join(outDir, slot.name + '_error.png') }).catch(() => {});
      }
      await sleep(cfg.pauseBetweenSlotsSec * 1000);
    }
  }
  pruneSteps();
  if (fatal) console.log('Остановлено: ' + stop);
  else console.log('Всё. Результаты в output/.');
  await browser.close();
})().catch((e) => { console.log('ОШИБКА: ' + String(e.message).split('\n')[0]); process.exit(1); });
