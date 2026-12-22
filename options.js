'use strict';

if (typeof browser === 'undefined') globalThis.browser = chrome;

const EXAMPLE = {
  aliases: {
    dev: 'acme-dev',
    test: 'acme-test',
    prod: 'acme',
  },
  defaultDomain: 'service-now.com',
  urlStyle: 'classic',
  ttlHours: 168,
  maxSuggestions: 10,
};

const $ = (id) => document.getElementById(id);
const flash = (msg) => { $('status').textContent = msg; setTimeout(() => { $('status').textContent = ''; }, 1500); };

async function load() {
  const { config } = await browser.storage.local.get('config');
  $('cfg').value = JSON.stringify(config || EXAMPLE, null, 2);
  await renderCache();
}

async function renderCache() {
  const all = await browser.storage.local.get(null);
  const tbody = $('cache').querySelector('tbody');
  tbody.replaceChildren();
  for (const [k, v] of Object.entries(all)) {
    if (!k.startsWith('cache:')) continue;
    const tr = document.createElement('tr');
    const age = v.tables ? `${Math.round((Date.now() - v.tables.at) / 3600e3)}h` : '—';
    for (const text of [k.slice(6), v.tables ? v.tables.list.length : 0, Object.keys(v.schemas || {}).length, age]) {
      const td = document.createElement('td');
      td.textContent = String(text);
      tr.append(td);
    }
    tbody.append(tr);
  }
}

$('save').addEventListener('click', async () => {
  $('err').textContent = '';
  try {
    const config = JSON.parse($('cfg').value);
    await browser.storage.local.set({ config });
    flash('Saved');
  } catch (e) {
    $('err').textContent = e.message;
  }
});

$('clear').addEventListener('click', async () => {
  await browser.runtime.sendMessage({ type: 'clear-cache' });
  await renderCache();
  flash('Cache cleared');
});

load();
