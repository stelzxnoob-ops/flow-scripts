// Клик по значку или по кнопке на странице открывает панель справа.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
chrome.runtime.onInstalled.addListener(() => chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }));
chrome.runtime.onMessage.addListener((m, sender, send) => {
  if (!(m && m.openPanel && sender.tab)) return;
  chrome.sidePanel.open({ windowId: sender.tab.windowId }).then(() => send('ok')).catch((e) => send(String(e)));
  return true; // ответ придёт позже
});
