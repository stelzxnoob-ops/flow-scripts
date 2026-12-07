// Кнопка «Flow Batch» на странице Flow: открывает боковую панель Chrome, а если она не открылась — встраивает панель справа прямо в страницу.
(() => {
  if (document.getElementById('flowbatch-open')) return;
  const W = 420; let frame = null;
  const b = document.createElement('button');
  b.id = 'flowbatch-open'; b.textContent = 'Flow Batch ▸';
  const place = (r) => { b.style.right = r + 'px'; };
  b.style.cssText = 'position:fixed;right:0;top:45%;z-index:2147483647;padding:8px 6px;border:0;border-radius:8px 0 0 8px;background:#4f46e5;color:#fff;font:600 12px system-ui;cursor:pointer;writing-mode:vertical-rl;opacity:.85';
  function dock() {
    if (frame) return;
    frame = document.createElement('iframe'); frame.id = 'flowbatch-frame'; frame.src = chrome.runtime.getURL('panel.html');
    frame.style.cssText = `position:fixed;top:0;right:0;width:${W}px;height:100vh;border:0;z-index:2147483646;background:#fff;box-shadow:-2px 0 8px #0006`;
    document.documentElement.appendChild(frame); document.documentElement.style.width = `calc(100% - ${W}px)`;
    b.textContent = 'Flow Batch ✕'; place(W);
  }
  function undock() { if (frame) frame.remove(); frame = null; document.documentElement.style.width = ''; b.textContent = 'Flow Batch ▸'; place(0); }
  b.onclick = () => {
    if (frame) return undock();
    let done = false; const t = setTimeout(() => { if (!done) { done = true; dock(); } }, 1500);
    chrome.runtime.sendMessage({ openPanel: true }, (r) => { if (done) return; done = true; clearTimeout(t); b.dataset.result = String(r || ''); if (r !== 'ok') dock(); });
  };
  document.documentElement.appendChild(b);
})();
