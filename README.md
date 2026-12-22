# SN Jump

Address-bar query builder for ServiceNow. Focus the URL bar (`Ctrl-L` / `F6`), type `sn`, then a space:

```
sn dev incident active=true^assigned_to=javascript:gs.getUserID()^ORDERBYDESCsys_updated_on
sn prod sc_req_item caller_id.department.name=IT
sn test incident INC0012345           # opens the record form
sn test sys_user 6816f79cc0a8016401c5a33be04be441   # opens by sys_id
sn dev                                # instance home
```

Completion: instance aliases → table names/labels → field names (with dot-walking through references)
→ operators once a field is complete. `Tab`/arrows pick a suggestion; `Alt+Enter` opens in a new tab.

## Install

Firefox release builds only accept signed extensions:

- Try it now: `about:debugging` → This Firefox → Load Temporary Add-on → pick `manifest.json` (gone after restart).
- Keep it: sign it as an unlisted (self-distributed) add-on with your free AMO API keys:
  `web-ext sign --channel=unlisted --api-key=... --api-secret=...`, then install the `.xpi`.
- Or use Developer Edition / Nightly with `xpinstall.signatures.required = false`.

Then open the add-on's Preferences and set your aliases.

## How schema data is fetched

- Tables: `sys_db_object` (name, label, super_class) — once per instance.
- Fields: `sys_dictionary` for the table **and its ancestors** (incident → task), so inherited fields show up.
- Cached in `storage.local`; served stale-while-revalidate after `ttlHours`. If a dot-walk hits an
  unknown field and the schema is >10 min old, it re-fetches that table immediately.
- Auth reuses your browser session. ServiceNow wants the `g_ck` token alongside the cookie for REST, so
  a content script grabs it whenever you have that instance open. If there's no token yet, the
  extension falls back to fetching through an open tab of that instance. If neither works, the
  suggestion row asks you to open the instance once.
- The schema calls need read access to `sys_db_object` / `sys_dictionary`, which admins and devs have.

## Custom domains

If an instance lives on its own domain (e.g. `servicenow.myuni.edu`), add it to `permissions`,
`content_scripts.matches` in `manifest.json` and the `onAuthRequired` URL filter in `background.js`, then
alias it with the full host.

## Tridactyl

There's no way to plug custom completion into Tridactyl's command line, so completion goes through the
address bar. To reuse aliases from Tridactyl without completion:

```
command snj jsb -d@ browser.runtime.sendMessage("sn-jump@local", {type: "open", text: JS_ARGS.filter(Boolean).join(" "), disposition: "newForegroundTab"}) @
```

`:snj dev incident active=true`
