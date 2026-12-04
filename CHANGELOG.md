# Changelog

Every package (`fnloom`, `@fnloom/core`, `@fnloom/sdk`, `@fnloom/hub`, `@fnloom/web`) is released together with the
same version.

## Unreleased

Chats stay quick when there is a lot of background work, and deleting a chat clears the work it left waiting.

- **Chat first.** Work waiting to run now goes in order of priority on every hub, so a message you send runs before a
  backlog of background work (indexing, scheduled jobs, background runs) instead of behind it. Background work still
  runs whenever chats leave room.
- **Deleting a chat clears its waiting work.** Anything the chat had queued is taken off the queue at once, on every
  hub sharing the data, and each of its runs shows as cancelled. Cancelling or stopping a run does the same for what it
  had queued.
- **Groundwork for the update panel.** The hub now knows what kind of work is waiting, and for which run and chat, so a
  coming update panel can show what is still running before you update. Nothing to see yet.
- **The Context page, group by group.** Choose a group in the tree to see its Items, Settings, Search, Sources,
  Contributors, Review, Costs and Activity; "Just this group" leaves out the groups under it and is remembered.
- **See how context is found.** The Search tab runs a context search and crawl as a test, loading nothing, and shows
  every step as a tree as it happens: scores, the questions asked, yes or no against the threshold, tokens, cost, and
  why a link was skipped, with optional written reasons (Explain). Agents' searches and crawls are kept for two weeks
  (`FNLOOM_CONTEXT_TRACE_DAYS`) and every chat answer links to them (**Show the crawl**). Also `hub/ctx_trace`.
- **What context costs.** Every model call spent on context now says what it was for (its group, owner, source, item,
  kind of work and who started it), so the Costs tab can chart spend over time and break it down every way, with cost
  per used item, receipts and CSV. Budgets can be set on a context group or a source.
- **Usage, feedback and test questions.** Items count how often they are found, loaded, crawled and injected; a thumbs
  down on an answer puts the context it used in Review; test questions check a group still finds what it should.
- A data folder from 0.9.0 is brought up to date on the first start; nothing to do. Built on `@ayepi` 0.8.

## 0.9.0

The groundwork for safe updates, more for extensions, and key sign-ins.

### Safer updates (the groundwork)

- **A backup before every update.** Before a new version changes your hub's database, the hub copies it into
  `<data>/backups` first, and keeps the last few (`FNLOOM_BACKUPS`, `FNLOOM_BACKUP_KEEP`, `FNLOOM_BACKUP_DAYS`). A
  Postgres database is backed up by your deployment instead.
- **Nothing runs twice.** Two hubs can share one data folder (a new version starting beside the old one during an
  update): every run belongs to one hub, and a hub's runs are taken over only after it has stopped answering for a
  while (`FNLOOM_HUB_LEASE`). A hub started with `FNLOOM_HANDOVER=standby` serves but takes no work until it is
  switched on.
- **Scheduled jobs run once.** The hub's jobs run on schedules every hub on the data shares, so each firing runs on one
  hub; a job cut short by a stop is handed back instead of being counted as done.
- **Live updates from any hub.** Chat text and run updates reach your open windows whichever hub on the data made them.
  A hub alone on its data writes and polls nothing extra (`FNLOOM_PUBSUB_POLL`).
- **Versions check each other.** Systems say which SDK and protocol versions they speak, and the hub picks the newest
  both know (a system with none in common is refused with a clear reason); a built system's `system.json` names the
  hub versions it is for; and a window open on an older version of the web app is offered a reload.
- Each release now comes with a signed manifest that says how to move to it, worked out from what changed, ready for
  the updater to come.

### Extensions

- **Default models per person** (`HubExtension.modelDefaults`): when a person's chat or run has no model chosen, an
  extension can name one for them (a group's default model) before the `chat` role decides; a default can be pinned to
  its provider.
- **Rows in the hub's database** (`extensionRows`): one table extensions share for their own records, keyed by
  extension, collection and id, indexed by time, its fields as JSON that list reads filter and search. They live in the
  hub's database, so they're in its transactions and backups.
- The auditable events `auth.signed-in`, `auth.sign-in-refused` and `admin.action` carry the client's address
  (`from`) when it is known.

### Key sign-ins

- **Key sign-ins** (`HubExtension.keySignIns`): long-lived keys with their own prefix, checked by an extension and
  limited to the endpoints their scopes name, so automation can call the web API without a person's sign-in. A key
  never reaches the sign-in endpoints, the account behind it is checked again on every call, and a key's prefix can't start
  with `ey` (every sign-in token does).

### Fixes

- `@fnloom/sdk` compiles from `node_modules` without js-yaml's types (an extension's typecheck no longer fails).

## 0.8.0 (first public release)

The source is public under Apache 2.0, and the SDK and the hub's contracts are on npm as their own packages.

### Packages

- **New on npm:** `@fnloom/core`, `@fnloom/sdk`, `@fnloom/hub` and `@fnloom/web`, released with `fnloom` at the same
  version. System authors depend on `@fnloom/sdk` (and `@fnloom/core`); extensions on `@fnloom/hub/extend` and
  `@fnloom/web/extensions`.
- **Renamed:** the workspace packages were `@fnloom/*` and are `@fnloom/*` (`@fnloom/sdk` → `@fnloom/sdk`, and so
  on). A system folder that imports `@fnloom/…` keeps working inside the `fnloom` package for now, and client
  renderers built before the rename still load; change the imports to `@fnloom/…` (`node scripts/rename-scope.mjs
  <folder>` from a clone does it for a folder under git).
- `fnloom` is no longer deprecated.

### Images

- A new premade system, **images**: make and edit pictures with image models (Replicate among the providers), mark up
  a picture with areas, arrows and notes to say what to change, and act on any picture the hub holds. Pictures lose
  their location data (including HEIC, HEIF and AVIF) before any of them goes to a provider. Artifacts can put a picture
  in a document.

### The desktop app

- **fnloom for the desktop** (`packages/desktop`): runs your own hub or connects to one elsewhere, with a tray icon,
  launch at login, notifications, `fnloom://` links and updates. Before its first start on this computer it asks which
  folder the fs system works in (`Documents/fnloom` unless you choose another). Installers are built from release tags.

### New hubs say fnloom

- A new hub keeps its data in `~/.fnloom` (the CLI and the desktop app) and `fnloom start` makes the admin
  `admin@fnloom.local`. When both folders exist, `~/.fnloom` is used and a line says so. A hub an earlier
  version made in `~/.harness` keeps using that folder and its saved sign-in.

### One person, and extension points

- **fnloom is for one person**, the hub's owner (the first account made at first start). Other people a hub already
  has are kept with everything they made, but can't sign in, and the admin sees how many are kept. People and group
  administration, OpenID Connect sign-in and seats moved out of the public code into fnloom Enterprise.
- **Extension points** (`docs/extending.md`): a hub loads the packages `FNLOOM_EXTENSIONS` names. An extension adds
  capabilities (turned on only by a valid signed license, checked offline), routes and endpoints, jobs, identity
  providers, hub fns (`HubExtension.hubFns`, run like the hub's own), store drivers, and web app pages, nav entries
  and slots. The public code enforces sharing, budgets and context rules for other people; managing them needs the
  capabilities an extension turns on.
- **The store's dialect seam** (`StoreDriver`): all of the hub's SQL is behind it, with SQLite as the public driver;
  another database's driver can run on it (values inside JSON compared per dialect, the driver's types and helpers in
  `@fnloom/hub/extend`, the store's tests on a registered test driver in `@fnloom/hub/extend/testing`).
- Sign-in limits and proxy trust moved to Settings › Hub.

### Fixes

- Scheduled ticks never stop on a store failure, and retries can't lose a job (`@ayepi` 0.6.1).
- Contributed hub fns are refused before anyone is asked when their capability is off; a fn off at start is never
  implemented.
- A refused external sign-in rolls back what it wrote; a revert never restores a refused owner.

### Libraries

- `@ayepi/*` 0.7.0 (the SQLite rate store comes from `@ayepi/sqlite/rate`) and `@aeye/*` 0.13.0.

### Repository

- `CONTRIBUTING.md` (contributions under Apache 2.0 with a DCO sign-off), `SECURITY.md` (private vulnerability
  reports) and this changelog.
- The release workflow publishes every package with npm trusted publishing and provenance.

## 0.7.0

Published as `fnloom` before the source was public.
