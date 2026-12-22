'use strict';
// Chrome only: runs in the page's own JS world (manifest "world": "MAIN"), where
// g_ck is visible, and hands it to content.js. Firefox doesn't need this, since
// its content scripts can read page globals through wrappedJSObject.

(function () {
  function send() {
    const token = window.g_ck;
    if (typeof token !== 'string' || !token) return;
    document.dispatchEvent(new CustomEvent('sn-jump-token', { detail: token }));
  }
  send();
  // Again later: Next Experience sets g_ck late sometimes, and this also covers
  // the case where content.js wasn't listening yet the first time.
  setTimeout(send, 3000);
})();
