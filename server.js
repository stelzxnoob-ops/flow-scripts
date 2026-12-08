// Локальный интерфейс: node server.js  (или npm run ui) -> http://localhost:3030
const http = require('http'), fs = require('fs'), path = require('path');
const { spawn, exec, execFile } = require('child_process');
const C = require('./chrome');
const L = require('./lib'); const { ROOT, IMG, ls } = L;
const PORT = process.env.PORT || 3030;
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const safeName = (s) => String(s || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+/, '').trim();
const inside = (base, p) => { const f = path.resolve(p); return f === base || f.startsWith(base + path.sep) ? f : null; };
const projRel = (rel) => { const f = path.resolve(ROOT, rel); const top = path.relative(ROOT, f).split(path.sep)[0]; return f.startsWith(ROOT + path.sep) && ['output', 'foundation', 'input', 'live'].includes(top) ? f : null; };

let child = null, mode = null, log = [], prog = { total: 0, done: 0, failed: 0, skipped: 0, current: null, warnings: [], limit: false };
const clients = new Set();
const send = (ev, o) => { for (const c of clients) c.write((ev ? `event: ${ev}\n` : '') + `data: ${JSON.stringify(o)}\n\n`); };
function push(line, kind = 'log') { const e = { t: new Date().toLocaleTimeString('ru-RU'), line, kind }; log.push(e); if (log.length > 800) log.shift(); send('', e); }
const status = () => send('status', { running: !!child, mode, prog });

function onLine(l) {
  let m;
  if ((m = l.match(/^@@TOTAL (\d+)/))) { prog.total = +m[1]; return true; }
  if ((m = l.match(/^@@WARN (.+)$/))) { prog.warnings.push({ t: new Date().toLocaleTimeString('ru-RU'), text: m[1] }); if (prog.warnings.length > 20) prog.warnings.shift(); push('⚠ ' + m[1], 'err'); status(); return true; }
  if (l.startsWith('@@LIMIT')) { prog.limit = true; status(); return true; }
  if (l.startsWith('@@STEP ')) { send('step', {}); return true; }
  if ((m = l.match(/^@@REC (.+)$/))) { push('● Записан шаг ' + m[1], 'sys'); return true; }
  if ((m = l.match(/^@@(START|DONE|FAIL|SKIP) (.+)\|([\w-]+)(?:#(\d+))?$/))) {
    const [, k, item, slot, cnt] = m;
    if (k === 'DONE' && cnt) L.addUsage(L.activeAccount(), +cnt);
    if (k === 'START') prog.current = { item, slot }; else { prog.current = null; if (k === 'DONE') prog.done++; else if (k === 'FAIL') prog.failed++; else prog.skipped++; }
    status(); return true;
  }
  return false;
}
function start(m, args) {
  if (child) return 'Уже запущено: ' + mode;
  mode = m; log = []; prog = { total: 0, done: 0, failed: 0, skipped: 0, current: null, warnings: [], limit: false };
  push('Запуск: node run.js ' + args.join(' '), 'sys');
  child = spawn(process.execPath, ['run.js', ...args], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
  const onData = (k) => (b) => String(b).split(/\r?\n/).filter(Boolean).forEach((l) => { if (!onLine(l)) push(l, /ОШИБКА|Error/.test(l) ? 'err' : k); });
  child.stdout.on('data', onData('log')); child.stderr.on('data', onData('err'));
  child.on('error', (e) => push('Не удалось запустить: ' + e.message, 'err'));
  child.on('close', (code) => { push(code ? 'Остановлено (код ' + code + ')' : 'Завершено.', 'sys'); child = null; mode = null; prog.current = null; status(); });
  status(); return null;
}

async function state() {
  const st = L.loadSettings(), pdir = L.productsDir();
  const slots = cfg.slots.map((s) => ({ name: s.name, foundation: ls(path.join(ROOT, s.foundationDir)).filter((f) => IMG.test(f)), foundationDir: s.foundationDir }));
  const items = L.listItems().map((it) => {
    const out = ls(path.join(ROOT, 'output', it.name));
    return { name: it.name, photos: it.photos.map((p) => path.relative(pdir, p)), outputs: Object.fromEntries(cfg.slots.map((s) => [s.name, { files: out.filter((f) => f.startsWith(s.name + '_') && !f.includes('_error')), error: out.includes(s.name + '_error.png') }])) };
  });
  const prompts = { master: fs.readFileSync(path.join(ROOT, cfg.masterPromptFile), 'utf8'), ...Object.fromEntries(cfg.slots.map((s) => [s.name, fs.readFileSync(path.join(ROOT, s.promptFile), 'utf8')])) };
  return { running: !!child, mode, prog, slots, items, prompts, productsDir: pdir, defaultDir: !st.productsDir, dirExists: fs.existsSync(pdir), loggedIn: fs.existsSync(L.profileDir()), chromeUp: await C.chromeUp(), recipe: fs.existsSync(path.join(ROOT, 'attach_recipe.json')), libRecipe: fs.existsSync(path.join(ROOT, 'attach_library_recipe.json')), useLibrary: !!st.useLibrary, library: (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'library.json'), 'utf8')); } catch { return null; } })(), strategy: (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'attach_strategy.json'), 'utf8')).good; } catch { return null; } })(), accounts: L.accounts().map((n) => ({ name: n, today: L.usageToday(n) })), account: L.activeAccount() };
}

const body = (req) => new Promise((ok) => { const c = []; req.on('data', (b) => c.push(b)); req.on('end', () => ok(Buffer.concat(c))); });
const json = (res, o, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
const serve = (res, f) => { if (!f || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'Content-Type': MIME[path.extname(f).toLowerCase()] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res); };

// Живой снимок вкладки Flow: напрямую через CDP (не мешает работе скрипта)
const PM = new RegExp(cfg.pageMatch || '(labs|flow)\\.google');
let shotBusy = false;
async function liveShot() {
  if (shotBusy) return null; shotBusy = true;
  try {
    const list = await (await fetch(`http://127.0.0.1:${C.PORT}/json/list`, { signal: AbortSignal.timeout(2000) })).json();
    const pages = list.filter((t) => t.type === 'page');
    const t = pages.find((p) => PM.test(p.url) && /\/project\//.test(p.url)) || pages.find((p) => PM.test(p.url)) || pages[0];
    if (!t) return null;
    return await new Promise((ok) => {
      const ws = new WebSocket(t.webSocketDebuggerUrl); const to = setTimeout(() => { try { ws.close(); } catch {} ok(null); }, 5000);
      ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Page.captureScreenshot', params: { format: 'jpeg', quality: 50 } }));
      ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id === 1) { clearTimeout(to); ws.close(); ok(m.result ? Buffer.from(m.result.data, 'base64') : null); } };
      ws.onerror = () => { clearTimeout(to); ok(null); };
    });
  } catch { return null; } finally { shotBusy = false; }
}
function stepsList() {
  const base = path.join(ROOT, 'live', 'steps'); if (!fs.existsSync(base)) return [];
  return ls(base).map((d) => ({ key: d, t: fs.statSync(path.join(base, d)).mtimeMs, files: ls(path.join(base, d)).filter((f) => /\.jpg$/.test(f)) })).sort((a, b) => b.t - a.t).slice(0, 3);
}

function pickFolder(cb) { // системное окно выбора папки
  const done = (e, out) => cb(e ? null : String(out).trim() || null);
  if (process.platform === 'win32') execFile('powershell', ['-NoProfile', '-STA', '-Command', 'Add-Type -AssemblyName System.Windows.Forms; $f=New-Object System.Windows.Forms.FolderBrowserDialog; $f.TopMost=$true; if($f.ShowDialog() -eq "OK"){$f.SelectedPath}'], done);
  else if (process.platform === 'darwin') execFile('osascript', ['-e', 'POSIX path of (choose folder)'], done);
  else execFile('zenity', ['--file-selection', '--directory'], done);
}
const openFolder = (d) => exec((process.platform === 'win32' ? 'explorer' : process.platform === 'darwin' ? 'open' : 'xdg-open') + ' "' + d + '"');

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'); const q = (k) => u.searchParams.get(k);
  try {
    if (u.pathname === '/') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(fs.readFileSync(path.join(ROOT, 'ui.html'))); }
    if (u.pathname === '/api/state') return json(res, await state());
    if (u.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      log.forEach((e) => res.write(`data: ${JSON.stringify(e)}\n\n`)); clients.add(res); status(); return req.on('close', () => clients.delete(res));
    }
    if (u.pathname.startsWith('/files/')) return serve(res, projRel(decodeURIComponent(u.pathname.slice(7))));
    if (u.pathname === '/api/screen.jpg') { const b = await liveShot(); if (!b) { res.writeHead(503); return res.end(); } res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' }); return res.end(b); }
    if (u.pathname === '/api/steps') return json(res, stepsList());
    if (u.pathname === '/inspect.png') return serve(res, path.join(ROOT, 'inspect.png'));
    if (u.pathname === '/pimg') return serve(res, inside(L.productsDir(), path.join(L.productsDir(), q('p') || '')));
    if (req.method !== 'POST') { res.writeHead(404); return res.end(); }
    const b = await body(req);
    if (u.pathname === '/api/prompt') {
      const name = q('name'); const file = name === 'master' ? cfg.masterPromptFile : (cfg.slots.find((s) => s.name === name) || {}).promptFile;
      if (!file) return json(res, { error: 'нет такого промпта' }, 400);
      fs.writeFileSync(path.join(ROOT, file), b.toString('utf8')); return json(res, { ok: true });
    }
    if (u.pathname === '/api/upload') { // dir=foundation/slot1 | products ; replace=1 — заменить файлы в папке
      const name = safeName(q('name')); if (!IMG.test(name)) return json(res, { error: 'нужна картинка jpg/png/webp' }, 400);
      const dir = q('dir') === 'products' ? (L.loadSettings().productsDir ? null : path.join(ROOT, 'input')) : projRel(q('dir'));
      if (!dir) return json(res, { error: 'Загрузка сюда недоступна: выбрана своя папка, положите фото в неё сами.' }, 400);
      fs.mkdirSync(dir, { recursive: true });
      if (q('replace') === '1') L.imgs(dir).forEach((f) => fs.rmSync(f));
      fs.writeFileSync(path.join(dir, name), b); return json(res, { ok: true });
    }
    if (u.pathname === '/api/delete') { const f = projRel(q('path')); if (!f || f === ROOT || !fs.existsSync(f)) return json(res, { error: 'нет файла' }, 400); fs.rmSync(f, { recursive: true, force: true }); return json(res, { ok: true }); }
    if (u.pathname === '/api/clear-output') { const n = safeName(q('name')); fs.rmSync(path.join(ROOT, 'output', n), { recursive: true, force: true }); return json(res, { ok: true }); }
    if (u.pathname === '/api/set-folder') {
      const p = (q('path') || '').trim().replace(/^"|"$/g, '');
      if (!p) { const s = L.loadSettings(); delete s.productsDir; L.saveSettings(s); return json(res, { ok: true }); }
      if (!fs.existsSync(p) || !fs.statSync(p).isDirectory()) return json(res, { error: 'Такой папки нет: ' + p }, 400);
      L.saveSettings({ ...L.loadSettings(), productsDir: p }); return json(res, { ok: true });
    }
    if (u.pathname === '/api/pick-folder') return pickFolder((p) => { if (p) L.saveSettings({ ...L.loadSettings(), productsDir: p }); json(res, p ? { ok: true } : { error: 'Окно выбора папки не сработало. Вставьте путь к папке вручную.' }, p ? 200 : 500); });
    if (u.pathname === '/api/open') { const w = q('what'); openFolder(w === 'products' ? L.productsDir() : w === 'root' ? ROOT : path.join(ROOT, 'output')); return json(res, { ok: true }); }
    if (u.pathname === '/api/start') {
      const m = q('mode'); let args = [];
      if (m === 'login') args = ['--login']; else if (m === 'inspect') args = ['--inspect']; else if (m === 'record') args = ['--record-attach']; else if (m === 'record-library') args = ['--record-library']; else if (m === 'upload-library') args = ['--upload-library'];
      else if (m === 'run') {
        const names = (q('items') || '').split('|').filter(Boolean), only = q('only');
        if (names.length) args.push('--items', names.join('|')); if (only) args.push('--only', only);
        if (q('redo') === '1') for (const n of names) for (const s of cfg.slots) if (!only || s.name === only)
          ls(path.join(ROOT, 'output', n)).filter((f) => f.startsWith(s.name + '_')).forEach((f) => fs.rmSync(path.join(ROOT, 'output', n, f)));
      } else return json(res, { error: 'неизвестный режим' }, 400);
      if (m === 'login') { try { await C.ensureChrome((x) => push(x, 'sys')); return json(res, { ok: true }); } catch (e) { return json(res, { error: e.message }, 500); } }
      const err = start(m, args); return json(res, err ? { error: err } : { ok: true }, err ? 409 : 200);
    }
    if (u.pathname === '/api/account') { // add | switch | remove
      if (child) return json(res, { error: 'Дождитесь окончания текущей задачи или остановите её.' }, 409);
      const act = q('act'), name = L.safe(q('name')); const st = L.loadSettings(), list = L.accounts();
      if (!name) return json(res, { error: 'пустое имя' }, 400);
      if (act === 'add') { if (list.includes(name)) return json(res, { error: 'Такой аккаунт уже есть' }, 400); L.saveSettings({ ...st, accounts: [...list, name], activeAccount: name }); }
      else if (act === 'switch') { if (!list.includes(name)) return json(res, { error: 'нет такого аккаунта' }, 400); L.saveSettings({ ...st, accounts: list, activeAccount: name }); }
      else if (act === 'remove') { if (list.length < 2) return json(res, { error: 'Нельзя удалить последний аккаунт' }, 400);
        await C.closeChrome(); const rest = list.filter((x) => x !== name); L.saveSettings({ ...st, accounts: rest, activeAccount: rest[0] }); fs.rmSync(L.profileDir(name), { recursive: true, force: true }); return json(res, { ok: true }); }
      else return json(res, { error: 'неизвестное действие' }, 400);
      await C.closeChrome(); // профиль другой — перезапускаем Chrome
      try { await C.ensureChrome((m) => push(m, 'sys')); } catch (e) { return json(res, { error: e.message }, 500); }
      return json(res, { ok: true });
    }
    if (u.pathname === '/api/recipe-delete') { fs.rmSync(path.join(ROOT, 'attach_recipe.json'), { force: true }); fs.rmSync(path.join(ROOT, 'attach_strategy.json'), { force: true }); return json(res, { ok: true }); }
    if (u.pathname === '/api/set-option') { const k = q('key'); if (!['useLibrary'].includes(k)) return json(res, { error: 'нет такой настройки' }, 400); L.saveSettings({ ...L.loadSettings(), [k]: q('value') === '1' }); return json(res, { ok: true }); }
    if (u.pathname === '/api/library-reset') { fs.rmSync(path.join(ROOT, 'library.json'), { force: true }); fs.rmSync(path.join(ROOT, 'attach_library_recipe.json'), { force: true }); return json(res, { ok: true }); }
    if (u.pathname === '/api/enter') { if (child) child.stdin.write('\n'); return json(res, { ok: true }); }
    if (u.pathname === '/api/stop') { if (child) child.kill(); return json(res, { ok: true }); }
    res.writeHead(404); res.end();
  } catch (e) { json(res, { error: e.message }, 500); }
}).listen(PORT, '127.0.0.1', () => {
  const url = 'http://localhost:' + PORT; console.log('Интерфейс: ' + url + '  (Ctrl+C — выход)');
  C.startInjector({ port: PORT, busy: () => !!child, say: (m) => console.log(m) });
  if (!process.env.NO_OPEN) { // одно окно: Chrome со страницей Flow, панель встраивается справа
    C.ensureChrome((m) => console.log(m)).catch((e) => {
      console.log(e.message + ' Открываю интерфейс в браузере по умолчанию.');
      exec((process.platform === 'win32' ? 'start ""' : process.platform === 'darwin' ? 'open' : 'xdg-open') + ' ' + url);
    });
  }
});
