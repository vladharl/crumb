// Right-click a selection, "Send to Crumb": keep what was picked, then open
// the popup with it. Where a browser can't open the popup from here, the
// popup opens in a small window instead.
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({ id: "crumb-send", title: "Send to Crumb", contexts: ["selection", "page", "link"] });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== "crumb-send") return;
  await chrome.storage.session.set({
    pending: { url: info.pageUrl || tab?.url || "", title: tab?.title || "", selection: info.selectionText || "", at: Date.now() },
  });
  try {
    await chrome.action.openPopup();
  } catch {
    chrome.windows.create({ url: chrome.runtime.getURL("popup.html?window=1"), type: "popup", width: 400, height: 640 });
  }
});
