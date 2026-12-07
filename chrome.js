// Запуск обычного Chrome с профилем программы, панелью-расширением и портом удалённой отладки.
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const ROOT = __dirname;
const L = require('./lib');
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const PORT = cfg.chromePort || 9333;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function chromeUp() { try { return (await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(1500) })).ok; } catch { return false; } }
function chromePath() {
  const c = [process.env.CHROME_PATH, cfg.chromePath,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    (process.env.LOCALAPPDATA || '') + '\\Google\\Chrome\\Application\\chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  return c.find((p) => p && fs.existsSync(p));
}
async function ensureChrome(say = console.log) {
  if (await chromeUp()) return false;
  const exe = chromePath();
  if (!exe) throw new Error('Не нашёл Chrome. Укажите путь в config.json: "chromePath".');
  const ext = path.join(ROOT, 'extension');
  const args = ['--user-data-dir=' + L.profileDir(), '--remote-debugging-port=' + PORT, '--load-extension=' + ext,
    '--disable-features=DisableLoadExtensionCommandLineSwitch', '--no-first-run', '--no-default-browser-check', ...(process.getuid && process.getuid() === 0 ? ['--no-sandbox'] : []), cfg.flowUrl];
  say('Открываю Chrome...');
  spawn(exe, args, { detached: true, stdio: 'ignore' }).unref();
  for (let i = 0; i < 40; i++) { if (await chromeUp()) return true; await sleep(500); }
  throw new Error('Chrome не открылся за 20 секунд (возможно, он уже запущен без нашего профиля — закройте все окна Chrome и повторите).');
}
async function closeChrome() { // закрыть Chrome через CDP
  if (!(await chromeUp())) return;
  const j = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json();
  await new Promise((ok) => { const ws = new WebSocket(j.webSocketDebuggerUrl); ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Browser.close' })); ws.onclose = ws.onerror = () => ok(); setTimeout(ok, 5000); });
  for (let i = 0; i < 20 && await chromeUp(); i++) await sleep(300);
}
// Встраивает панель в страницу Flow справа (без расширения): через порт управления Chrome.
const PANEL_JS = `(() => {
  if (document.getElementById('flowbatch-open')) return;
  const W = 420, URL_ = 'http://localhost:' + __PORT__ + '/?panel=1'; let frame = null;
  const b = document.createElement('button'); b.id = 'flowbatch-open';
  b.style.cssText = 'position:fixed;right:0;top:45%;z-index:2147483647;padding:8px 6px;border:0;border-radius:8px 0 0 8px;background:#4f46e5;color:#fff;font:600 12px system-ui;cursor:pointer;writing-mode:vertical-rl;opacity:.9';
  const store = (v) => { try { sessionStorage.setItem('fb-closed', v); } catch {} };
  function dock() { if (frame) return; frame = document.createElement('iframe'); frame.id = 'flowbatch-frame'; frame.src = URL_;
    frame.style.cssText = 'position:fixed;top:0;right:0;width:' + W + 'px;height:100vh;border:0;z-index:2147483646;background:#fff;box-shadow:-2px 0 8px #0006';
    document.documentElement.appendChild(frame); document.documentElement.style.width = 'calc(100% - ' + W + 'px)'; b.textContent = 'Flow Batch ✕'; b.style.right = W + 'px'; store('0'); }
  function undock() { if (frame) frame.remove(); frame = null; document.documentElement.style.width = ''; b.textContent = 'Flow Batch ▸'; b.style.right = '0'; store('1'); }
  b.onclick = () => (frame ? undock() : dock());
  b.textContent = 'Flow Batch ▸'; document.documentElement.appendChild(b);
  let closed = false; try { closed = sessionStorage.getItem('fb-closed') === '1'; } catch {}
  if (!closed) dock();
})()`;
function startInjector({ port, busy = () => false, say = () => {} }) {
  const { chromium } = require('playwright');
  const code = PANEL_JS.replace('__PORT__', String(port));
  const match = new RegExp(cfg.pageMatch || '(labs|flow)\\.google');
  let browser = null, connecting = false;
  async function connect() {
    connecting = true;
    try {
      browser = await chromium.connectOverCDP('http://127.0.0.1:' + PORT);
      browser.on('disconnected', () => { browser = null; });
      const ctx = browser.contexts()[0];
      const hook = async (page) => {
        const inject = () => page.evaluate(code).catch(() => {});
        let fresh = false;
        try { const s = await ctx.newCDPSession(page); await s.send('Page.enable'); await s.send('Page.setBypassCSP', { enabled: true }); fresh = true; } catch {}
        page.on('load', () => { if (match.test(page.url())) setTimeout(inject, 500); });
        if (match.test(page.url())) {
          // политика безопасности Flow могла запретить встроенную панель: после включения обхода один раз перезагружаем (не во время запуска)
          if (fresh && !busy()) { await page.reload().catch(() => {}); } else await inject();
        }
      };
      ctx.pages().forEach(hook); ctx.on('page', hook);
      say('Панель встроена в страницу Flow.');
    } catch (e) { browser = null; } finally { connecting = false; }
  }
  setInterval(async () => { if (!browser && !connecting && await chromeUp()) connect(); }, 3000);
}

async function closeChrome() { // закрыть Chrome через CDP
  if (!(await chromeUp())) return;
  const j = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json();
  await new Promise((ok) => { const ws = new WebSocket(j.webSocketDebuggerUrl); ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Browser.close' })); ws.onclose = ws.onerror = () => ok(); setTimeout(ok, 5000); });
  for (let i = 0; i < 20 && await chromeUp(); i++) await sleep(300);
}
module.exports = { startInjector, closeChrome, ensureChrome, chromeUp, PORT };
