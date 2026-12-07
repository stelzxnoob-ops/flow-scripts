// Пакетная генерация в Google Flow. Запуск: node run.js [--login|--inspect|--only slot|--item имя]
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const { productsDir, listItems } = require('./lib');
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

async function save(page, url, file) {
  try {
    const b64 = await page.evaluate(async (u) => {
      const r = await fetch(u); if (!r.ok) throw new Error('http ' + r.status); const b = await r.blob();
      return await new Promise((ok) => { const f = new FileReader(); f.onload = () => ok(f.result.split(',')[1]); f.readAsDataURL(b); });
    }, url);
    fs.writeFileSync(file, Buffer.from(b64, 'base64'));
  } catch { const r = await page.context().request.get(url); fs.writeFileSync(file, await r.body()); }
}

async function closeOverlays(page) { // закрыть открытые меню/окна, которые перекрывают страницу
  for (let i = 0; i < 4; i++) {
    const bd = page.locator('.cdk-overlay-backdrop-showing, .cdk-overlay-backdrop.cdk-overlay-dark-backdrop').first();
    if (!(await bd.isVisible().catch(() => false))) return;
    await page.keyboard.press('Escape'); await sleep(700);
    if (i === 2 && await bd.isVisible().catch(() => false)) await bd.click({ position: { x: 5, y: 5 }, force: true }).catch(() => {});
  }
}

async function uploadRefs(page, list) {
  if (!list.length) return;
  const wait = () => sleep(4000 + list.length * 1500); // дать картинкам загрузиться
  const input = await first(page, cfg.selectors.fileInput, { timeout: 1000, visible: false });
  if (input) { await input.setInputFiles(list); return wait(); }
  const add = await first(page, cfg.selectors.promptAddBtn);
  if (!add) throw new Error('Не нашёл кнопку «+» в окне запроса (selectors.promptAddBtn).');
  await add.click();
  const item = await first(page, cfg.selectors.uploadItem, { timeout: 3000 });
  if (!item) { await page.screenshot({ path: path.join(ROOT, 'inspect_menu.png') }).catch(() => {}); throw new Error('Не нашёл пункт «Загрузить» в меню «+» (selectors.uploadItem). Снимок меню: inspect_menu.png'); }
  const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), item.click()]);
  await chooser.setFiles(list);
  await wait();
  await page.screenshot({ path: path.join(ROOT, 'inspect_after_upload.png') }).catch(() => {}); // для диагностики: что видно после загрузки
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

async function generate(page, prompt, refs, outBase) {
  await closeOverlays(page);
  await shieldPanel(page, true);
  try { return await generate_(page, prompt, refs, outBase); } finally { await shieldPanel(page, false); }
}

async function generate_(page, prompt, refs, outBase) {
  await uploadRefs(page, refs);
  const before = new Set(await srcs(page)); // всё, что уже на странице (в т.ч. загруженные референсы), результатом не считаем
  const box = await first(page, cfg.selectors.promptBox);
  if (!box) throw new Error('Не нашёл поле промпта (selectors.promptBox).');
  await box.click();
  await page.keyboard.press('Control+A'); await page.keyboard.press('Delete');
  await box.fill(prompt).catch(async () => { await page.keyboard.insertText(prompt); });
  const gen = await first(page, cfg.selectors.generateBtn);
  if (gen) await gen.click(); else await page.keyboard.press('Control+Enter');
  // ждём новые картинки и пока их число перестанет расти
  const end = Date.now() + cfg.waitSeconds * 1000;
  let fresh = [], stable = 0, last = -1;
  while (Date.now() < end) {
    await sleep(3000);
    // референсы тоже картинки: исключаем уже виденные и файлы, которые мы только что загрузили (они мелкие/blob до ответа)
    fresh = (await srcs(page)).filter((s) => !before.has(s));
    if (fresh.length && fresh.length === last) { if (++stable >= 3) break; } else stable = 0;
    last = fresh.length;
  }
  if (!fresh.length) throw new Error('Результат не появился за ' + cfg.waitSeconds + ' c.');
  fresh.forEach((u, i) => save(page, u, `${outBase}_${String.fromCharCode(97 + i)}.png`).catch(() => {}));
  await sleep(2500);
  return fresh.length;
}

(async () => {
  if (!flag('--login') && !flag('--inspect') && !read(cfg.masterPromptFile)) { console.log('ОШИБКА: мастер-промпт пустой. Впишите его в интерфейсе (шаг 2).'); return; }
  try { await ensureChrome(console.log); } catch (e) { console.log('ОШИБКА: ' + e.message); return; }
  if (flag('--login')) { console.log('Chrome открыт. Войдите в Google в этом окне и откройте Flow. Панель программы: значок расширения справа от адресной строки.'); return; }
  const browser = await chromium.connectOverCDP('http://127.0.0.1:' + PORT);
  const ctx = browser.contexts()[0];
  const isFlow = (p) => /(labs|flow)\.google/.test(p.url());
  let page = ctx.pages().find((p) => isFlow(p) && /\/project\//.test(p.url())) || ctx.pages().find(isFlow);
  if (!page) { page = await ctx.newPage(); await page.goto(cfg.flowUrl); }
  await page.bringToFront();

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

  let fatal = false, fails = 0;
  for (const item of items) {
    if (fatal) break;
    const outDir = path.join(ROOT, 'output', item.name); fs.mkdirSync(outDir, { recursive: true });
    for (const slot of slots) {
      if (fatal) break;
      if (fs.readdirSync(outDir).some((f) => f.startsWith(slot.name + '_') && !f.includes('_error'))) { console.log(`[${item.name}] ${slot.name}: уже есть, пропускаю`); console.log(`@@SKIP ${item.name}|${slot.name}`); continue; }
      const prompt = [master, read(slot.promptFile)].filter(Boolean).join('\n\n');
      const refs = [...files(path.join(ROOT, slot.foundationDir)), ...(slot.withProduct ? item.photos : [])];
      console.log(`@@START ${item.name}|${slot.name}`);
      console.log(`[${item.name}] ${slot.name}: ${refs.length} реф., генерирую...`);
      try {
        if (cfg.selectors.newProject.length) { const np = await first(page, cfg.selectors.newProject, { timeout: 1500 }); if (np) { await np.click(); await sleep(2500); } }
        const n = await generate(page, prompt, refs, path.join(outDir, slot.name));
        console.log(`   готово, вариантов: ${n}`); fails = 0; console.log(`@@DONE ${item.name}|${slot.name}#${n}`);
      } catch (e) { console.log('ОШИБКА: ' + e.message); if (/^Не нашёл/.test(e.message) || ++fails >= 2) fatal = true; console.log(`@@FAIL ${item.name}|${slot.name}`); await page.screenshot({ path: path.join(outDir, slot.name + '_error.png') }).catch(() => {}); }
      await sleep(cfg.pauseBetweenSlotsSec * 1000);
    }
  }
  if (fatal) console.log('Остановлено: не найден элемент на странице Flow. Нужна настройка селекторов (Подготовка → Проверить страницу Flow).');
  else console.log('Всё. Результаты в output/.');
  await browser.close();
})().catch((e) => { console.log('ОШИБКА: ' + String(e.message).split('\n')[0]); process.exit(1); });
