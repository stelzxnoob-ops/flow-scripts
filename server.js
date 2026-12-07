// Локальный интерфейс: node server.js  (или npm run ui) -> http://localhost:3030
const http = require('http'), fs = require('fs'), path = require('path');
const { spawn, exec } = require('child_process');
const ROOT = __dirname, PORT = process.env.PORT || 3030;
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const IMG = /\.(jpe?g|png|webp)$/i;
const ls = (d) => fs.existsSync(d) ? fs.readdirSync(d).sort() : [];
const safeName = (s) => String(s || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+/, '').trim();
const inRoot = (p) => { const f = path.resolve(ROOT, p); return f.startsWith(ROOT + path.sep) ? f : null; };
const ALLOWED = ['input', 'output', 'foundation'];
const okRel = (rel) => { const f = inRoot(rel); return f && ALLOWED.includes(path.relative(ROOT, f).split(path.sep)[0]) ? f : null; };

let child = null, mode = null, log = [];
const clients = new Set();
function push(line, kind = 'log') {
  const e = { t: new Date().toLocaleTimeString('ru-RU'), line, kind };
  log.push(e); if (log.length > 600) log.shift();
  for (const c of clients) c.write(`data: ${JSON.stringify(e)}\n\n`);
}
function status() { for (const c of clients) c.write(`event: status\ndata: ${JSON.stringify({ running: !!child, mode })}\n\n`); }

function start(m, args) {
  if (child) return 'Уже что-то запущено: ' + mode;
  mode = m; log = [];
  push('Запуск: node run.js ' + args.join(' '), 'sys');
  child = spawn(process.execPath, ['run.js', ...args], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
  const onData = (kind) => (b) => String(b).split(/\r?\n/).filter(Boolean).forEach((l) => push(l, /ОШИБКА|Error|error/.test(l) ? 'err' : kind));
  child.stdout.on('data', onData('log')); child.stderr.on('data', onData('err'));
  child.on('close', (code) => { push(code === 0 || code === null ? 'Завершено.' : 'Остановлено, код ' + code, 'sys'); child = null; mode = null; status(); });
  status(); return null;
}

function state() {
  const slots = cfg.slots.map((s) => ({ name: s.name, promptFile: s.promptFile, foundationDir: s.foundationDir, foundation: ls(path.join(ROOT, s.foundationDir)).filter((f) => IMG.test(f)) }));
  const items = ls(path.join(ROOT, 'input')).filter((n) => fs.statSync(path.join(ROOT, 'input', n)).isDirectory()).map((n) => {
    const out = ls(path.join(ROOT, 'output', n));
    return { name: n, photos: ls(path.join(ROOT, 'input', n)).filter((f) => IMG.test(f)),
      outputs: Object.fromEntries(cfg.slots.map((s) => [s.name, { files: out.filter((f) => f.startsWith(s.name + '_') && !f.includes('_error')), error: out.includes(s.name + '_error.png') }])) };
  });
  const prompts = { master: fs.readFileSync(path.join(ROOT, cfg.masterPromptFile), 'utf8'), ...Object.fromEntries(cfg.slots.map((s) => [s.name, fs.readFileSync(path.join(ROOT, s.promptFile), 'utf8')])) };
  return { running: !!child, mode, slots, items, prompts, loggedIn: fs.existsSync(path.join(ROOT, 'profile')) };
}

const body = (req) => new Promise((ok) => { const c = []; req.on('data', (b) => c.push(b)); req.on('end', () => ok(Buffer.concat(c))); });
const json = (res, o, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'); const q = (k) => u.searchParams.get(k);
  try {
    if (u.pathname === '/') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(fs.readFileSync(path.join(ROOT, 'ui.html'))); }
    if (u.pathname === '/api/state') return json(res, state());
    if (u.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      log.forEach((e) => res.write(`data: ${JSON.stringify(e)}\n\n`)); clients.add(res); status();
      return req.on('close', () => clients.delete(res));
    }
    if (u.pathname.startsWith('/files/')) {
      const f = okRel(decodeURIComponent(u.pathname.slice(7)));
      if (!f || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(f).toLowerCase()] || 'application/octet-stream' }); return fs.createReadStream(f).pipe(res);
    }
    if (req.method !== 'POST') { res.writeHead(404); return res.end(); }
    const b = await body(req);
    if (u.pathname === '/api/prompt') {
      const name = q('name'); const file = name === 'master' ? cfg.masterPromptFile : (cfg.slots.find((s) => s.name === name) || {}).promptFile;
      if (!file) return json(res, { error: 'нет такого промпта' }, 400);
      fs.writeFileSync(path.join(ROOT, file), b.toString('utf8')); return json(res, { ok: true });
    }
    if (u.pathname === '/api/upload') { // dir=foundation/slot1 | input/<товар>; ?name=file.jpg ; тело = байты
      const dir = okRel(q('dir')), name = safeName(q('name'));
      if (!dir || !IMG.test(name)) return json(res, { error: 'нужна картинка jpg/png/webp' }, 400);
      fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name), b); return json(res, { ok: true });
    }
    if (u.pathname === '/api/delete') {
      const f = okRel(q('path')); if (!f || !fs.existsSync(f)) return json(res, { error: 'нет файла' }, 400);
      fs.rmSync(f, { recursive: true, force: true }); return json(res, { ok: true });
    }
    if (u.pathname === '/api/item') { const n = safeName(q('name')); if (!n) return json(res, { error: 'пустое имя' }, 400); fs.mkdirSync(path.join(ROOT, 'input', n), { recursive: true }); return json(res, { ok: true, name: n }); }
    if (u.pathname === '/api/start') {
      const m = q('mode'); let args = [];
      if (m === 'login') args = ['--login']; else if (m === 'inspect') args = ['--inspect'];
      else if (m === 'run') {
        const item = q('item'), only = q('only');
        if (item) args.push('--item', item); if (only) args.push('--only', only);
        if (q('redo') === '1') { // стереть прежний результат, чтобы пересоздать
          const items = item ? [item] : ls(path.join(ROOT, 'input'));
          for (const i of items) for (const s of cfg.slots) if (!only || s.name === only)
            ls(path.join(ROOT, 'output', i)).filter((f) => f.startsWith(s.name + '_')).forEach((f) => fs.rmSync(path.join(ROOT, 'output', i, f)));
        }
      } else return json(res, { error: 'неизвестный режим' }, 400);
      const err = start(m, args); return json(res, err ? { error: err } : { ok: true }, err ? 409 : 200);
    }
    if (u.pathname === '/api/enter') { if (child) child.stdin.write('\n'); return json(res, { ok: true }); }
    if (u.pathname === '/api/stop') { if (child) child.kill(); return json(res, { ok: true }); }
    res.writeHead(404); res.end();
  } catch (e) { json(res, { error: e.message }, 500); }
}).listen(PORT, '127.0.0.1', () => {
  const url = 'http://localhost:' + PORT; console.log('Интерфейс: ' + url + '  (Ctrl+C — выход)');
  if (!process.env.NO_OPEN) exec((process.platform === 'win32' ? 'start ""' : process.platform === 'darwin' ? 'open' : 'xdg-open') + ' ' + url);
});
