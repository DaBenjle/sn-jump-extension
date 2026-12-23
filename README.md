# SN Jump

Address-bar query builder for ServiceNow. Focus the URL bar (`Ctrl-L` / `F6`), type `sn`, then a space:

```
sn dev incident active=true^assigned_to=javascript:gs.getUserID()^ORDERBYDESCsys_updated_on
sn prod sc_req_item caller_id.department.name=IT
sn test incident INC0012345           # opens the record form
sn test sys_user 6816f79cc0a8016401c5a33be04be441   # opens by sys_id
sn dev                                # instance home
sn dev incident active=true !         # opens the first (newest) matching record's form
sn dev incident!                      # newest incident
```

Lists and the first-record `!` are sorted by **Default sort** (options page; `ORDERBYDESCsys_created_on`
out of the box) unless your query has its own `ORDERBY`/`ORDERBYDESC`. Clear it to keep each list's
own sort. `!` opens `<table>.do?sysparm_query=…`, which loads the first match, or an empty new-record
form if nothing matches.

Completion: instance aliases → table names/labels → field names (with dot-walking through references)
→ operators once a field is complete. Typing `^O…` offers `ORDERBY` / `ORDERBYDESC`, followed by field
names. `Tab`/arrows pick a suggestion; `Alt+Enter` opens in a new tab.

In Chrome/Chromium, typing `sn` then Space or Tab switches the address bar to "SN Jump" mode. Chrome
shows fewer suggestion rows than Firefox does.

## Build

`./build.sh` (needs `jq` and `zip`) writes unpacked builds to `dist/firefox/` and `dist/chrome/`, plus
a zip of each. Tagged releases on GitHub have both zips attached.

`manifest.json` is the Firefox (MV2) manifest and the one place the version lives. `manifest.chrome.json`
is the Chrome (MV3) manifest; the build fills in its version.

## Install

### Firefox (140+)

Firefox release builds only accept signed extensions:

- Try it now: `about:debugging` → This Firefox → Load Temporary Add-on → pick `manifest.json` (gone after restart).
- Keep it: sign it as an unlisted (self-distributed) add-on with your free AMO API keys:
  `web-ext sign --source-dir dist/firefox --channel=unlisted --api-key=... --api-secret=...`, then install the `.xpi`.
- Or use Developer Edition / Nightly with `xpinstall.signatures.required = false`.

### Chrome / Chromium (111+)

`chrome://extensions` → turn on Developer mode → Load unpacked → pick `dist/chrome/` (or an unzipped
`sn-jump-chrome.zip` from a release). It stays installed across restarts.

Then open the extension's options and add your instances.

## How schema data is fetched

- Tables: `sys_db_object` (name, label, super_class) — once per instance.
- Fields: `sys_dictionary` for the table **and its ancestors** (incident → task), so inherited fields show up.
- Cached in `storage.local`; served stale-while-revalidate after `ttlHours`. If a dot-walk hits an
  unknown field and the schema is >10 min old, it re-fetches that table immediately.
- Auth reuses your browser session. ServiceNow wants the `g_ck` token alongside the cookie for REST, so
  a content script grabs it whenever you have that instance open (in Chrome, with help from `page.js`,
  which runs in the page's own context where `g_ck` lives). If there's no token yet, the
  extension falls back to fetching through an open tab of that instance. If neither works, the
  suggestion row asks you to open the instance once.
- The schema calls need read access to `sys_db_object` / `sys_dictionary`, which admins and devs have.
- Nothing leaves your browser except requests to your own instances. See [PRIVACY.md](PRIVACY.md).

## Custom domains

If an instance lives on its own domain (e.g. `servicenow.example.com`), add it on the options page
with the full host. When you save, the browser asks for access to that domain. Completion needs that
access, but opening links doesn't. Reload any tabs already open on it afterward. Access to a domain no
alias uses anymore is given back on the next save.
