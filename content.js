'use strict';
// Runs on ServiceNow pages. Two jobs:
//  1. report the page's g_ck (session CSRF token) so background REST calls work
//  2. proxy a fetch from the page's origin if the background's direct call fails

(function () {
  if (typeof browser === 'undefined') globalThis.browser = chrome;

  // Firefox lets content scripts see page globals through wrappedJSObject.
  // Chrome can't, so page.js (run in the page's own world) sends it over in
  // an 'sn-jump-token' event.
  let eventToken = null;
  const pageToken = () => {
    try {
      if (window.wrappedJSObject) return window.wrappedJSObject.g_ck || null;
    } catch (e) { /* fall through */ }
    return eventToken;
  };

  function report() {
    const token = pageToken();
    if (token) browser.runtime.sendMessage({ type: 'sn-token', token }).catch(() => {});
  }
  document.addEventListener('sn-jump-token', (e) => {
    if (typeof e.detail === 'string' && e.detail) {
      eventToken = e.detail;
      report();
    }
  });
  report();
  setTimeout(report, 3000); // Next Experience sets it late sometimes

  if (window !== window.top) return; // only the top frame answers fetch requests

  const pageFetch = (typeof content !== 'undefined' && content.fetch)
    ? content.fetch.bind(content)
    : fetch;

  // sendResponse + `return true`: Chrome doesn't accept a returned promise.
  browser.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.type !== 'sn-fetch') return false;
    (async () => {
      const token = pageToken() || msg.token;
      const res = await pageFetch(location.origin + msg.path, {
        credentials: 'same-origin',
        headers: { Accept: 'application/json', ...(token ? { 'X-UserToken': token } : {}) },
      });
      if (!res.ok) return { ok: false, status: res.status };
      return { ok: true, json: await res.json() };
    })().then(sendResponse, (e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  });
})();
