# SN Jump privacy policy

_Last updated: 2026-12-22_

SN Jump does not collect, sell or share any data about you. It has no servers of its own, and no
analytics or telemetry.

## What it stores, and where

Everything stays in your browser:

- **Your settings.** Instance aliases and options, in the browser's extension storage.
- **A schema cache.** The table and field names, labels and types of the ServiceNow instances you
  use, so it can suggest completions. You can clear it on the options page.
- **Your instance's session token** (`g_ck`, the ServiceNow page's own CSRF token). It's kept in
  memory only and is gone when you close the browser.

Removing the extension deletes all of it.

## What it sends, and to whom

SN Jump only talks to the ServiceNow instances you configure or open. To read table and field names
(`sys_db_object`, `sys_dictionary`), it calls those instances' REST API with your existing browser
session, the same way the ServiceNow pages you have open do. It sends nothing anywhere else.

## Permissions

- **Access to `*.service-now.com`:** to read table and field names for completion, and to pick up
  the session token from ServiceNow pages you have open.
- **Access to other domains:** asked for only when you add an instance on a custom domain, and only
  for that domain. It's given back when you remove the instance.
- **Storage:** your settings and the schema cache.
- **Web requests:** only to stop a login popup from appearing when a background request to your
  instance isn't signed in.

## Contact

Questions or problems: <https://github.com/DaBenjle/sn-jump-extension/issues>
