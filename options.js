/* global SNLib */
'use strict';

if (typeof browser === 'undefined') globalThis.browser = chrome;

const { DEFAULT_CONFIG, isBuiltinHost, isValidSort, originPattern, normalizeHost, resolveHost } = SNLib;

const $ = (id) => document.getElementById(id);
const instanceList = $('instanceList');
const statusDiv = $('status');

const HOST_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)*$/;

let rows = [];             // [{ alias, host }] as typed
let granted = new Set();   // custom-domain origin patterns the browser has granted

// ------------------------------------------------------------ rendering ---

function defaultDomain() {
  return normalizeHost($('defaultDomain').value) || DEFAULT_CONFIG.defaultDomain;
}

/** "acme-dev" -> "acme-dev.service-now.com", using the default domain as typed right now. */
function resolveRowHost(host) {
  const h = normalizeHost(host);
  return h ? resolveHost(h, { defaultDomain: defaultDomain() }) : '';
}

function renderMeta(meta, row) {
  meta.replaceChildren();
  const host = resolveRowHost(row.host);
  if (!host) return;
  if (host !== row.host.trim()) meta.append(`→ ${host}`); // skip when it'd just repeat the input
  if (!isBuiltinHost(host)) {
    const ok = granted.has(originPattern(host));
    const badge = document.createElement('span');
    badge.className = `badge ${ok ? 'granted' : 'pending'}`;
    badge.textContent = ok ? 'custom domain · access granted' : 'custom domain · will ask for access on save';
    meta.append(badge);
  }
}

function renderInstances() {
  instanceList.replaceChildren();
  if (!rows.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'No instances configured yet';
    instanceList.append(empty);
    return;
  }

  const head = document.createElement('div');
  head.className = 'instance-head';
  head.innerHTML = '<span>Alias</span><span>Instance</span><span></span>';
  instanceList.append(head);

  rows.forEach((row, index) => {
    const item = document.createElement('div');
    item.className = 'instance-row';

    const alias = document.createElement('input');
    alias.type = 'text';
    alias.value = row.alias;
    alias.placeholder = 'dev';
    alias.dataset.index = index;
    alias.dataset.field = 'alias';

    const host = document.createElement('input');
    host.type = 'text';
    host.value = row.host;
    host.placeholder = 'acme-dev  or  servicenow.example.com';
    host.dataset.index = index;
    host.dataset.field = 'host';

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'btn-remove';
    remove.textContent = 'Remove';
    remove.addEventListener('click', () => {
      rows.splice(index, 1);
      renderInstances();
    });

    const meta = document.createElement('div');
    meta.className = 'instance-meta';
    renderMeta(meta, row);

    for (const input of [alias, host]) {
      input.addEventListener('input', () => {
        rows[index][input.dataset.field] = input.value;
        input.classList.remove('invalid');
        if (input === host) renderMeta(meta, rows[index]);
      });
    }

    item.append(alias, host, remove, meta);
    instanceList.append(item);
  });
}

function refreshAllMeta() {
  // Default domain changed: every bare-name row resolves differently now.
  instanceList.querySelectorAll('.instance-row').forEach((item, i) => {
    renderMeta(item.querySelector('.instance-meta'), rows[i]);
  });
}

// --------------------------------------------------------------- status ---

let statusTimer;
function showStatus(message, type) {
  clearTimeout(statusTimer);
  statusDiv.textContent = message;
  statusDiv.className = `status ${type}`;
  statusTimer = setTimeout(() => { statusDiv.className = 'status'; }, type === 'success' ? 3000 : 10000);
}

// ---------------------------------------------------------- load / save ---

// Sorted by alias: Chrome storage returns object keys sorted anyway, so this
// keeps both browsers the same.
const rowsFrom = (aliases) => Object.entries(aliases || {})
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([alias, host]) => ({ alias, host }));

async function refreshGranted() {
  const { origins = [] } = await browser.permissions.getAll();
  granted = new Set(origins);
}

async function load() {
  const { config: stored } = await browser.storage.local.get('config');
  const config = { ...DEFAULT_CONFIG, ...(stored || {}) };
  rows = rowsFrom(config.aliases);
  $('defaultDomain').value = config.defaultDomain;
  $('urlStyle').value = config.urlStyle;
  $('ttlHours').value = config.ttlHours;
  $('maxSuggestions').value = config.maxSuggestions;
  $('defaultSort').value = config.defaultSort;
  await refreshGranted();
  renderInstances();
  await renderCache();
}

/** Read and validate the form. Synchronous on purpose: see the submit handler. */
function collect() {
  const errors = [];
  const bad = (el, msg) => { if (el) el.classList.add('invalid'); errors.push(msg); };
  document.querySelectorAll('.invalid').forEach((el) => el.classList.remove('invalid'));
  const inputAt = (i, field) => instanceList.querySelector(`input[data-index="${i}"][data-field="${field}"]`);

  const dd = normalizeHost($('defaultDomain').value) || DEFAULT_CONFIG.defaultDomain;
  if (!HOST_RE.test(dd)) bad($('defaultDomain'), `Default domain "${dd}" isn't a valid domain.`);

  const aliases = {};
  rows.forEach((row, i) => {
    const alias = row.alias.trim();
    const host = normalizeHost(row.host);
    if (!alias && !host) return; // blank row: ignore
    if (!alias) return bad(inputAt(i, 'alias'), `Row ${i + 1}: alias is missing.`);
    if (/\s/.test(alias)) return bad(inputAt(i, 'alias'), `Alias "${alias}" can't contain spaces.`);
    if (aliases[alias]) return bad(inputAt(i, 'alias'), `Alias "${alias}" is used twice.`);
    if (!host) return bad(inputAt(i, 'host'), `Alias "${alias}": instance is missing.`);
    if (!HOST_RE.test(host)) return bad(inputAt(i, 'host'), `Alias "${alias}": "${host}" isn't a valid host (no ports or paths).`);
    aliases[alias] = host;
  });

  const ttlHours = Number($('ttlHours').value);
  if (!(ttlHours > 0)) bad($('ttlHours'), 'Refresh interval must be a positive number of hours.');
  const maxSuggestions = Number($('maxSuggestions').value);
  if (!Number.isInteger(maxSuggestions) || maxSuggestions < 1 || maxSuggestions > 50) {
    bad($('maxSuggestions'), 'Max suggestions must be a whole number from 1 to 50.');
  }

  const defaultSort = $('defaultSort').value.trim().replace(/^\^+|\^+$/g, '');
  if (defaultSort && !isValidSort(defaultSort)) {
    bad($('defaultSort'), 'Default sort must look like ORDERBYDESCsys_created_on (several joined with ^), or be empty.');
  }

  const config = {
    aliases, defaultDomain: dd, urlStyle: $('urlStyle').value, ttlHours, maxSuggestions, defaultSort,
  };
  return { config, errors };
}

/** Origin patterns for every aliased instance outside *.service-now.com. */
function customOriginsFor(config) {
  const hosts = Object.keys(config.aliases).map((a) => resolveHost(a, config));
  return [...new Set(hosts.filter((h) => !isBuiltinHost(h)).map(originPattern))];
}

$('form').addEventListener('submit', (e) => {
  e.preventDefault();
  const { config, errors } = collect();
  if (errors.length) {
    showStatus(errors.join('\n'), 'error');
    return;
  }

  // permissions.request has to be called right here, before any await:
  // Firefox only allows it while handling the click itself.
  const wanted = customOriginsFor(config);
  const missing = wanted.filter((o) => !granted.has(o));
  const asked = missing.length
    ? browser.permissions.request({ origins: missing }).catch((err) => { console.error(err); return false; })
    : Promise.resolve(true);

  asked.then(async (ok) => {
    try {
      await browser.storage.local.set({ config });

      // Give back access to custom domains no alias uses anymore.
      const keep = new Set(wanted);
      const { origins = [] } = await browser.permissions.getAll();
      const unused = origins.filter((o) => {
        const m = /^\*:\/\/([^/*]+)\/\*$/.exec(o);
        return m && !isBuiltinHost(m[1]) && !keep.has(o);
      });
      if (unused.length) await browser.permissions.remove({ origins: unused });

      await refreshGranted();
      rows = rowsFrom(config.aliases);
      renderInstances();

      const n = rows.length;
      const saved = `Saved ${n} instance${n === 1 ? '' : 's'}.`;
      if (!ok) {
        const hosts = missing.map((o) => o.slice(4, -2)).join(', ');
        showStatus(`${saved}\nAccess to ${hosts} wasn't granted, so completion won't work there (opening links still does). Save again to retry.`, 'warning');
      } else if (missing.length) {
        showStatus(`${saved} Access granted. Reload any tabs already open on the new domain.`, 'success');
      } else {
        showStatus(saved, 'success');
      }
    } catch (err) {
      showStatus(`Failed to save: ${err.message}`, 'error');
    }
  });
});

$('addInstance').addEventListener('click', () => {
  rows.push({ alias: '', host: '' });
  renderInstances();
  const inputs = instanceList.querySelectorAll('input[data-field="alias"]');
  inputs[inputs.length - 1].focus();
});

$('defaultDomain').addEventListener('input', refreshAllMeta);

// ---------------------------------------------------------------- cache ---

async function renderCache() {
  const all = await browser.storage.local.get(null);
  const entries = Object.entries(all).filter(([k]) => k.startsWith('cache:'));
  const box = $('cache');
  box.replaceChildren();
  if (!entries.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'Nothing cached yet';
    box.append(empty);
    return;
  }
  const table = document.createElement('table');
  table.innerHTML = '<thead><tr><th>Host</th><th>Tables</th><th>Schemas</th><th>Table list age</th></tr></thead>';
  const tbody = document.createElement('tbody');
  for (const [k, v] of entries) {
    const tr = document.createElement('tr');
    const age = v.tables ? `${Math.round((Date.now() - v.tables.at) / 3600e3)}h` : '—';
    for (const text of [k.slice(6), v.tables ? v.tables.list.length : 0, Object.keys(v.schemas || {}).length, age]) {
      const td = document.createElement('td');
      td.textContent = String(text);
      tr.append(td);
    }
    tbody.append(tr);
  }
  table.append(tbody);
  box.append(table);
}

$('clearCache').addEventListener('click', async () => {
  await browser.runtime.sendMessage({ type: 'clear-cache' });
  await renderCache();
  showStatus('Schema cache cleared.', 'success');
});

load();
