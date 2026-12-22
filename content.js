'use strict';
// Runs on ServiceNow pages. Two jobs:
//  1. report the page's g_ck (session CSRF token) so background REST calls work
//  2. proxy a fetch from the page's origin if the background's direct call fails

(function () {
  // Firefox lets content scripts see page globals through wrappedJSObject.
  const pageToken = () => {
    try { return window.wrappedJSObject.g_ck || null; } catch (e) { return null; }
  };

  function report() {
    const token = pageToken();
    if (token) browser.runtime.sendMessage({ type: 'sn-token', token }).catch(() => {});
  }
  report();
  setTimeout(report, 3000); // Next Experience sets it late sometimes

  if (window !== window.top) return; // only the top frame answers fetch requests

  const pageFetch = (typeof content !== 'undefined' && content.fetch)
    ? content.fetch.bind(content)
    : fetch;

  browser.runtime.onMessage.addListener((msg) => {
    if (!msg || msg.type !== 'sn-fetch') return undefined;
    return (async () => {
      const token = pageToken() || msg.token;
      const res = await pageFetch(location.origin + msg.path, {
        credentials: 'same-origin',
        headers: { Accept: 'application/json', ...(token ? { 'X-UserToken': token } : {}) },
      });
      if (!res.ok) return { ok: false, status: res.status };
      return { ok: true, json: await res.json() };
    })();
  });
})();
