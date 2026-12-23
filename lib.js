/*
 * Pure helpers: no browser APIs. Loaded by background.js and the options page,
 * and require()-able from node for tests.
 */
(function (root) {
  'use strict';

  const DEFAULT_CONFIG = {
    // short name -> instance. Bare names get "." + defaultDomain appended.
    aliases: {},
    defaultDomain: 'service-now.com',
    // "classic" -> /incident_list.do?...   "polaris" -> /now/nav/ui/classic/params/target/...
    urlStyle: 'classic',
    // How long cached table lists / schemas are trusted before a background refresh.
    ttlHours: 168,
    maxSuggestions: 10,
    // Appended to list / first-record queries that have no ORDERBY of their own.
    // Empty = leave each list's own sort alone.
    defaultSort: 'ORDERBYDESCsys_created_on',
  };

  // "ORDERBYDESCsys_created_on" or "ORDERBYpriority^ORDERBYDESCsys_updated_on".
  const SORT_RE = /^ORDERBY(DESC)?[a-z0-9_.]+(\^ORDERBY(DESC)?[a-z0-9_.]+)*$/;
  const isValidSort = (s) => SORT_RE.test(s);

  // Sort keywords offered while typing a term.
  const SORT_KEYWORDS = [
    { kw: 'ORDERBY', desc: 'sort ascending by a field' },
    { kw: 'ORDERBYDESC', desc: 'sort descending by a field' },
  ];

  // A trailing "!" token: open the first matching record instead of the list.
  const FIRST_FLAG = /(?:^|\s+)!\s*$/;

  // Hosts the manifest always has access to. Anything else is a "custom
  // domain" that needs an optional host permission granted at runtime.
  const BUILTIN_SUFFIX = '.service-now.com';
  const isBuiltinHost = (host) => host.endsWith(BUILTIN_SUFFIX);
  const originPattern = (host) => `*://${host}/*`;

  /** Whatever the user pasted ("https://x.example.com/now/nav/...", "X.example.com ") -> "x.example.com". */
  function normalizeHost(input) {
    return input.trim().toLowerCase()
      .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
      .replace(/[/?#].*$/, '');
  }

  // Prefixes that can start a term after "^" in an encoded query.
  // Order matters: longest first.
  const TERM_PREFIXES = ['ORDERBYDESC', 'ORDERBY', 'GROUPBY', 'NQ', 'OR'];

  /**
   * "dev incident active=true^pri" ->
   *   { inst: 'dev', table: 'incident', query: 'active=true^pri', stage: 'query', first: false }
   * stage = which token the cursor is on.
   * first = the query ended in a lone "!", or the table did ("incident!"); stripped from both.
   */
  function parseInput(text) {
    const s = text.replace(/^\s+/, '');
    let [, inst, sp1, rawTable, sp2, query] =
      /^(\S*)(\s*)(\S*)(\s*)([\s\S]*)$/.exec(s);
    const stage = !sp1 ? 'instance' : !sp2 ? 'table' : 'query';
    let first = stage === 'query' && FIRST_FLAG.test(query);
    if (first) query = query.replace(FIRST_FLAG, '');
    // "incident!" works too.
    let table = rawTable;
    if (table.length > 1 && table.endsWith('!')) {
      table = table.slice(0, -1);
      first = true;
    }
    return { inst, rawTable, table: normalizeTable(table), query, stage, first };
  }

  // Accept "incident", "incident_list.do", "incident.do".
  function normalizeTable(t) {
    return t.replace(/_list\.do$/, '').replace(/\.do$/, '');
  }

  /** alias -> host. "dev" -> aliases.dev, or "dev.service-now.com". */
  function resolveHost(token, cfg) {
    if (!token) return null;
    const h = (cfg.aliases && cfg.aliases[token]) || token;
    return h.includes('.') ? h : `${h}.${cfg.defaultDomain || 'service-now.com'}`;
  }

  /** Split an encoded query into everything-before-the-last-term and the last term. */
  function splitLastTerm(query) {
    const i = query.lastIndexOf('^');
    let head = query.slice(0, i + 1);
    let term = query.slice(i + 1);
    for (const p of TERM_PREFIXES) {
      if (term.startsWith(p)) {
        head += p;
        term = term.slice(p.length);
        break;
      }
    }
    return { head, term };
  }

  // Field names / dot-walk paths are lowercase. Operators (LIKE, ISEMPTY, ...)
  // are uppercase or symbols, so any of those means the field part is done.
  function isFieldPath(term) {
    return /^[a-z0-9_.]*$/.test(term);
  }

  function typeClass(t) {
    if (!t) return 'string';
    if (t === 'boolean') return 'boolean';
    if (t === 'reference' || t === 'document_id') return 'reference';
    if (/^(integer|decimal|float|longint|numeric|currency|price|percent_complete|order_index)$/.test(t)) return 'number';
    if (/(date|time)/.test(t)) return 'date';
    return 'string';
  }

  const OPS = {
    boolean: ['=true', '=false'],
    reference: ['=', '!=', 'ISEMPTY', 'ISNOTEMPTY', 'IN', '.'],
    string: ['=', '!=', 'LIKE', 'NOT LIKE', 'STARTSWITH', 'ENDSWITH', 'ISEMPTY', 'ISNOTEMPTY', 'IN'],
    number: ['=', '!=', '>', '>=', '<', '<=', 'BETWEEN', 'IN', 'ISEMPTY', 'ISNOTEMPTY'],
    date: [
      'ONToday@javascript:gs.beginningOfToday()@javascript:gs.endOfToday()',
      '>=javascript:gs.daysAgoStart(7)',
      '<javascript:gs.daysAgoStart(30)',
      '>', '<', 'ISEMPTY', 'ISNOTEMPTY',
    ],
  };

  /** Operator suggestions for a field {e, t, r}. */
  function operatorsFor(field) {
    const ops = OPS[typeClass(field.t)].slice();
    if (field.r === 'sys_user') ops.unshift('=javascript:gs.getUserID()');
    if (field.r === 'sys_user_group') ops.unshift('=javascript:getMyGroups()');
    return ops;
  }

  /** Simple ranking: exact > prefix > substring(name) > substring(label). */
  function rank(items, needle, getName, getLabel, limit) {
    const n = needle.toLowerCase();
    const scored = [];
    for (const it of items) {
      const name = getName(it).toLowerCase();
      const label = (getLabel(it) || '').toLowerCase();
      let s;
      if (!n || name.startsWith(n)) s = name === n ? 0 : 1;
      else if (name.includes(n)) s = 2;
      else if (label.includes(n)) s = 3;
      else continue;
      scored.push([s, name.length, name, it]);
    }
    scored.sort((a, b) => a[0] - b[0] || a[1] - b[1] || (a[2] < b[2] ? -1 : 1));
    return scored.slice(0, limit).map((x) => x[3]);
  }

  /** incident -> ['incident', 'task'] using a {name: parentName} map. */
  function tableChain(table, parentOf) {
    const chain = [];
    const seen = new Set();
    for (let t = table; t && !seen.has(t); t = parentOf[t]) {
      seen.add(t);
      chain.push(t);
    }
    return chain;
  }

  /** Append `sort` unless the query already sorts. */
  function applySort(query, sort) {
    if (!sort || /(^|\^)ORDERBY/.test(query)) return query;
    const head = query.replace(/\^+$/, '');
    return head ? `${head}^${sort}` : sort;
  }

  /**
   * Build the target URL.
   *  - empty table           -> instance home
   *  - query "INC0012345"    -> that record's form
   *  - query is a sys_id     -> that record's form
   *  - first                 -> form of the first record the (sorted) query matches
   *  - otherwise             -> list view with sysparm_query (sorted)
   * Queries without an ORDERBY get cfg.defaultSort.
   */
  function buildUrl(host, table, query, cfg, { first = false } = {}) {
    if (!host) return null;
    if (!table) return `https://${host}/`;
    const q = query.trim();
    const sort = (cfg && cfg.defaultSort) || '';
    let target;
    if (/^[A-Z]{2,8}\d{4,}$/.test(q)) {
      target = `${table}.do?sysparm_query=${encodeURIComponent('number=' + q)}`;
    } else if (/^[0-9a-f]{32}$/.test(q)) {
      target = `${table}.do?sys_id=${q}`;
    } else if (first) {
      // "First" needs an order; with no query at all, table.do would be a new-record form.
      const sorted = applySort(q, sort || DEFAULT_CONFIG.defaultSort);
      target = `${table}.do?sysparm_query=${encodeURIComponent(sorted)}`;
    } else {
      const sorted = applySort(q, sort);
      target = `${table}_list.do` + (sorted ? `?sysparm_query=${encodeURIComponent(sorted)}` : '');
    }
    if (cfg && cfg.urlStyle === 'polaris') {
      return `https://${host}/now/nav/ui/classic/params/target/${encodeURIComponent(target)}`;
    }
    return `https://${host}/${target}`;
  }

  const api = {
    DEFAULT_CONFIG, SORT_KEYWORDS, isBuiltinHost, originPattern, normalizeHost, isValidSort,
    parseInput, normalizeTable, resolveHost, splitLastTerm, isFieldPath,
    typeClass, operatorsFor, rank, tableChain, applySort, buildUrl,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SNLib = api;
})(this);
