// Запуск обычного Chrome с профилем программы, панелью-расширением и портом удалённой отладки.
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const ROOT = __dirname;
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
  const args = ['--user-data-dir=' + path.join(ROOT, 'profile'), '--remote-debugging-port=' + PORT, '--load-extension=' + ext,
    '--disable-features=DisableLoadExtensionCommandLineSwitch', '--no-first-run', '--no-default-browser-check', ...(process.getuid && process.getuid() === 0 ? ['--no-sandbox'] : []), cfg.flowUrl];
  say('Открываю Chrome...');
  spawn(exe, args, { detached: true, stdio: 'ignore' }).unref();
  for (let i = 0; i < 40; i++) { if (await chromeUp()) return true; await sleep(500); }
  throw new Error('Chrome не открылся за 20 секунд (возможно, он уже запущен без нашего профиля — закройте все окна Chrome и повторите).');
}
module.exports = { ensureChrome, chromeUp, PORT };
