/* global SNLib, importScripts */
'use strict';

// Firefox: MV2 background page, `browser.*`, lib.js loaded by the manifest.
// Chrome:  MV3 service worker, `chrome.*` (promise-based), lib.js loaded here.
if (typeof browser === 'undefined') globalThis.browser = chrome;
if (typeof SNLib === 'undefined') importScripts('lib.js');
const IS_FIREFOX = typeof browser.runtime.getBrowserInfo === 'function';

const {
  DEFAULT_CONFIG, SORT_KEYWORDS, isBuiltinHost,
  parseInput, resolveHost, splitLastTerm, isFieldPath,
  operatorsFor, rank, tableChain, buildUrl,
} = SNLib;

// ---------------------------------------------------------------- config ---

let configCache = null;
async function getConfig() {
  if (!configCache) {
    const { config } = await browser.storage.local.get('config');
    configCache = { ...DEFAULT_CONFIG, ...(config || {}) };
  }
  return configCache;
}
browser.storage.onChanged.addListener((changes) => {
  if (changes.config) configCache = null;
});

// ------------------------------------------------------------ auth tokens ---
// ServiceNow wants X-UserToken (g_ck) alongside the session cookie for REST
// calls. content.js reports it whenever you have an instance open.

// Chrome kills the idle service worker, so tokens are mirrored to
// storage.session (in memory only, gone when the browser closes).
const tokens = new Map(); // host -> g_ck
const session = browser.storage.session;

async function getToken(host) {
  if (!tokens.has(host) && session) {
    const key = `token:${host}`;
    const stored = (await session.get(key))[key];
    if (stored) tokens.set(host, stored);
  }
  return tokens.get(host);
}

function setToken(host, token) {
  if (tokens.get(host) === token) return;
  tokens.set(host, token);
  if (session) session.set({ [`token:${host}`]: token }).catch(() => {});
}

// sendResponse + `return true` instead of returning a promise: Chrome only
// supports the former.
browser.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'sn-token' && msg.token && sender.url) {
    setToken(new URL(sender.url).host, msg.token);
    return false;
  }
  if (msg && msg.type === 'clear-cache') {
    mem.clear();
    browser.storage.local.get(null)
      .then((all) => browser.storage.local.remove(Object.keys(all).filter((k) => k.startsWith('cache:'))))
      .finally(() => sendResponse());
    return true;
  }
  return false;
});

// Never let a background REST call pop a Basic-auth dialog.
// (Chrome needs the webRequestAuthProvider permission for this.)
// <all_urls> only ever matches hosts we have access to: *.service-now.com plus
// custom domains granted on the options page.
browser.webRequest.onAuthRequired.addListener(
  (details) => (details.tabId === -1 ? { cancel: true } : {}),
  { urls: ['<all_urls>'] },
  ['blocking'],
);

// ------------------------------------------------------- custom domains ---
// The manifests cover *.service-now.com. For any other host the options page
// requests an optional host permission; here we attach the content scripts to
// whatever has been granted. Pages already open on a newly granted host pick
// them up on their next load.

async function customOrigins() {
  const { origins = [] } = await browser.permissions.getAll();
  // Keep exact-host patterns ("*://servicenow.example.com/*") only.
  return origins.filter((o) => {
    const m = /^\*:\/\/([^/*]+)\/\*$/.exec(o);
    return m && !isBuiltinHost(m[1]);
  }).sort();
}

let ffRegistration = null; // Firefox: contentScripts.register handle (not persistent)
const CUSTOM_IDS = ['custom-content', 'custom-page'];

async function syncContentScripts() {
  const origins = await customOrigins();

  if (IS_FIREFOX) {
    if (ffRegistration) { await ffRegistration.unregister(); ffRegistration = null; }
    if (origins.length) {
      ffRegistration = await browser.contentScripts.register({
        matches: origins, js: [{ file: 'content.js' }], allFrames: true, runAt: 'document_idle',
      });
    }
    return;
  }

  // Chrome: registrations persist, so only touch them when the set changed.
  const existing = await browser.scripting.getRegisteredContentScripts({ ids: CUSTOM_IDS });
  const unchanged = origins.length
    ? existing.length === 2 && existing.every((s) => [...s.matches].sort().join() === origins.join())
    : existing.length === 0;
  if (unchanged) return;
  if (existing.length) await browser.scripting.unregisterContentScripts({ ids: existing.map((s) => s.id) });
  if (origins.length) {
    const common = { matches: origins, allFrames: true, runAt: 'document_idle' };
    await browser.scripting.registerContentScripts([
      { id: 'custom-content', js: ['content.js'], ...common },
      { id: 'custom-page', js: ['page.js'], world: 'MAIN', ...common },
    ]);
  }
}

let syncing = Promise.resolve();
const resync = () => {
  syncing = syncing.then(syncContentScripts).catch((e) => console.error('content script sync failed', e));
  return syncing;
};
browser.permissions.onAdded.addListener(resync);
browser.permissions.onRemoved.addListener(resync);
resync();

class NeedsLogin extends Error {
  constructor(host) { super(`No usable session for ${host}`); this.host = host; }
}

/** GET a JSON path on an instance: direct first, then through an open tab. */
async function snGet(host, path) {
  const tok = await getToken(host);
  try {
    const res = await fetch(`https://${host}${path}`, {
      credentials: 'include',
      headers: { Accept: 'application/json', ...(tok ? { 'X-UserToken': tok } : {}) },
    });
    const ct = res.headers.get('content-type') || '';
    if (res.ok && ct.includes('json')) return res.json();
  } catch (e) { /* fall through */ }

  const tabs = await browser.tabs.query({ url: `*://${host}/*` });
  for (const tab of tabs) {
    try {
      const r = await browser.tabs.sendMessage(tab.id, { type: 'sn-fetch', path, token: tok }, { frameId: 0 });
      if (r && r.ok) return r.json;
    } catch (e) { /* tab not ready / no content script */ }
  }
  throw new NeedsLogin(host);
}

async function tableApiAll(host, table, params) {
  const out = [];
  const page = 5000;
  for (let offset = 0; ; offset += page) {
    const qs = new URLSearchParams({
      ...params,
      sysparm_exclude_reference_link: 'true',
      sysparm_limit: String(page),
      sysparm_offset: String(offset),
    });
    const j = await snGet(host, `/api/now/table/${table}?${qs}`);
    out.push(...j.result);
    if (j.result.length < page) return out;
  }
}

// ------------------------------------------------------------------ cache ---
// storage.local["cache:<host>"] = {
//   tables:  { at, list: [{ n, l, p, i }] }          // name, label, parent, sys_id
//   schemas: { <table>: { at, fields: [{ e, l, t, r }] } }  // element, label, type, ref table
// }

const mem = new Map();
const inflight = new Map();
const saveTimers = new Map();

async function hostCache(host) {
  if (!mem.has(host)) {
    const key = `cache:${host}`;
    const stored = (await browser.storage.local.get(key))[key];
    mem.set(host, stored || { tables: null, schemas: {} });
  }
  return mem.get(host);
}

function persist(host) {
  clearTimeout(saveTimers.get(host));
  saveTimers.set(host, setTimeout(() => {
    browser.storage.local.set({ [`cache:${host}`]: mem.get(host) });
  }, 500));
}

function once(key, fn) {
  if (!inflight.has(key)) {
    inflight.set(key, fn().finally(() => inflight.delete(key)));
  }
  return inflight.get(key);
}

const isStale = (entry, cfg) => Date.now() - entry.at > cfg.ttlHours * 3600e3;

/** Stale-while-revalidate: return cached data now, refresh in background if old. */
async function getTables(host, { force = false } = {}) {
  const cfg = await getConfig();
  const c = await hostCache(host);
  const refresh = () => once(`tables:${host}`, async () => {
    const rows = await tableApiAll(host, 'sys_db_object', {
      sysparm_query: 'ORDERBYsys_id',
      sysparm_fields: 'sys_id,name,label,super_class',
    });
    const nameById = Object.fromEntries(rows.map((r) => [r.sys_id, r.name]));
    c.tables = {
      at: Date.now(),
      list: rows.map((r) => ({ n: r.name, l: r.label, p: nameById[r.super_class] || '', i: r.sys_id })),
    };
    persist(host);
    return c.tables;
  });
  if (c.tables && !force) {
    if (isStale(c.tables, cfg)) refresh().catch(() => {});
    return c.tables;
  }
  return refresh();
}

async function getSchema(host, table, { force = false } = {}) {
  const cfg = await getConfig();
  const c = await hostCache(host);
  const refresh = () => once(`schema:${host}:${table}`, async () => {
    const tables = await getTables(host);
    const parentOf = {};
    const nameById = {};
    for (const t of tables.list) { parentOf[t.n] = t.p; nameById[t.i] = t.n; }
    const chain = tableChain(table, parentOf);

    const rows = await tableApiAll(host, 'sys_dictionary', {
      sysparm_query: `nameIN${chain.join(',')}^elementISNOTEMPTY^ORDERBYsys_id`,
      sysparm_fields: 'name,element,column_label,internal_type,internal_type.name,reference',
    });

    // Nearest table in the hierarchy wins (child overrides parent).
    const depth = (n) => { const d = chain.indexOf(n); return d < 0 ? 99 : d; };
    const byElement = new Map();
    for (const r of rows) {
      const prev = byElement.get(r.element);
      if (prev && depth(prev.from) <= depth(r.name)) continue;
      // Some instances return sys_ids for these refs; map back to names.
      const ref = /^[0-9a-f]{32}$/.test(r.reference) ? nameById[r.reference] : r.reference;
      byElement.set(r.element, {
        e: r.element,
        l: r.column_label,
        t: r['internal_type.name'] || r.internal_type,
        r: ref || '',
        from: r.name,
      });
    }
    const fields = [...byElement.values()]
      .map(({ from, ...f }) => f)
      .sort((a, b) => (a.e < b.e ? -1 : 1));
    c.schemas[table] = { at: Date.now(), fields };
    persist(host);
    return c.schemas[table];
  });

  const s = c.schemas[table];
  if (s && !force) {
    if (isStale(s, cfg)) refresh().catch(() => {});
    return s;
  }
  return refresh();
}

/** Look up a field; if it's missing and the schema is >10 min old, refetch once (new field?). */
async function findField(host, table, element) {
  let schema = await getSchema(host, table);
  let f = schema.fields.find((x) => x.e === element);
  if (!f && Date.now() - schema.at > 10 * 60e3) {
    schema = await getSchema(host, table, { force: true });
    f = schema.fields.find((x) => x.e === element);
  }
  return f;
}

// -------------------------------------------------------------- omnibox ---

// Chrome parses descriptions as XML, so `<`, `>` and `&` (operators, URLs)
// must be escaped. Firefox shows them as plain text.
const xmlEsc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const desc = IS_FIREFOX ? (t) => t : xmlEsc;
const setDefault = (text) => browser.omnibox.setDefaultSuggestion({ description: desc(text) });

const USAGE = 'sn <instance> <table> [encoded query | INC0012345 | sys_id] [! = open first match]';
setDefault(USAGE);

async function complete(p, host, cfg) {
  const max = cfg.maxSuggestions;

  if (p.stage === 'instance') {
    return rank(Object.entries(cfg.aliases), p.inst, ([a]) => a, ([, h]) => h, max)
      .map(([alias, h]) => ({ content: `${alias} `, description: `${alias}  →  ${resolveHost(h, cfg)}` }));
  }

  if (p.stage === 'table') {
    const { list } = await getTables(host);
    return rank(list, p.rawTable, (t) => t.n, (t) => t.l, max)
      .map((t) => ({ content: `${p.inst} ${t.n} `, description: `${t.n}  —  ${t.l}` }));
  }

  // A trailing "!" means the query is done.
  if (p.first) return [];

  // stage === 'query': complete the field path in the last term.
  const out = [];
  const rawTerm = p.query.slice(p.query.lastIndexOf('^') + 1);
  const rawHead = p.query.slice(0, p.query.length - rawTerm.length);
  if (/^[A-Z]+$/.test(rawTerm)) {
    for (const { kw, desc: d } of SORT_KEYWORDS) {
      if (kw !== rawTerm && kw.startsWith(rawTerm)) {
        out.push({ content: `${p.inst} ${p.table} ${rawHead}${kw}`, description: `${kw}<field>  —  ${d}` });
      }
    }
  }

  const { head, term } = splitLastTerm(p.query);
  if (!isFieldPath(term)) return out.slice(0, max);
  const base = `${p.inst} ${p.table} ${head}`;
  // ORDERBY / GROUPBY take a bare field: no operators after it.
  const wantsOps = !/(ORDERBY|ORDERBYDESC|GROUPBY)$/.test(head);

  // Walk dot-walked references: caller_id.department.na|
  const segs = term.split('.');
  const last = segs.pop();
  let table = p.table;
  for (const seg of segs) {
    const f = await findField(host, table, seg);
    if (!f || !f.r) return [];
    table = f.r;
  }
  const prefix = segs.length ? `${segs.join('.')}.` : '';
  const { fields } = await getSchema(host, table);

  const exact = fields.find((f) => f.e === last);
  if (exact && wantsOps) {
    for (const op of operatorsFor(exact)) {
      out.push({ content: base + prefix + last + op, description: `${prefix}${last}${op}` });
    }
  }
  for (const f of rank(fields, last, (x) => x.e, (x) => x.l, max)) {
    if (f === exact) continue;
    out.push({
      content: base + prefix + f.e,
      description: `${prefix}${f.e}  —  ${f.l}  [${f.t}${f.r ? ` → ${f.r}` : ''}]`,
    });
  }
  return out.slice(0, max);
}

let seq = 0;
browser.omnibox.onInputChanged.addListener(async (text, suggest) => {
  const mine = ++seq;
  const cfg = await getConfig();
  const p = parseInput(text);
  const host = resolveHost(p.inst, cfg);
  const url = buildUrl(host, p.table, p.query, cfg, { first: p.first });
  setDefault(url ? `Open ${p.first ? 'first match ' : ''}${url}` : USAGE);

  try {
    const results = await complete(p, host, cfg);
    if (mine === seq) suggest(results.map((r) => ({ ...r, description: desc(r.description) })));
  } catch (e) {
    if (mine !== seq) return;
    if (e instanceof NeedsLogin) {
      setDefault(`${url ? `Open ${url}  ·  ` : ''}no completions: open & log in to ${e.host} once so I can read its schema`);
    } else {
      console.error(e);
    }
    suggest([]);
  }
});

async function openText(text, disposition = 'currentTab') {
  const cfg = await getConfig();
  const p = parseInput(text);
  const host = resolveHost(p.inst, cfg);
  const url = buildUrl(host, p.table, p.query, cfg, { first: p.first });
  if (!url) return;
  if (disposition === 'newForegroundTab') await browser.tabs.create({ url });
  else if (disposition === 'newBackgroundTab') await browser.tabs.create({ url, active: false });
  else await browser.tabs.update({ url });
  // Warm the cache once the page (and its g_ck) has had a moment to load.
  if (p.table) setTimeout(() => getSchema(host, p.table).catch(() => {}), 5000);
}

browser.omnibox.onInputEntered.addListener((text, disposition) => openText(text, disposition));

// Lets other extensions (e.g. a Tridactyl :command) reuse aliases + URL building.
browser.runtime.onMessageExternal.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'open' && typeof msg.text === 'string') {
    openText(msg.text, msg.disposition).finally(() => sendResponse());
    return true;
  }
  return false;
});
