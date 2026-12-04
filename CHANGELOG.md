# Changelog

Every package (`fnloom`, `@fnloom/core`, `@fnloom/sdk`, `@fnloom/hub`, `@fnloom/web`) is released together with the
same version.

## Unreleased

### Extensions

- **Default models per person** (`HubExtension.modelDefaults`): when a person's chat or run has no model chosen, an
  extension can name one for them (a group's default model) before the `chat` role decides.
- **Rows in the hub's database** (`extensionRows`): one table extensions share for their own records, keyed by
  extension, collection and id, indexed by time, its fields as JSON that list reads filter and search.
- **Key sign-ins** (`HubExtension.keySignIns`): long-lived keys with their own prefix, checked by the extension and
  limited to the endpoints their scopes name, so automation can call the web API without a person's sign-in.
- The auditable events `auth.signed-in`, `auth.sign-in-refused` and `admin.action` carry the client's address
  (`from`) when it is known.
- `@fnloom/sdk` compiles from `node_modules` without js-yaml's types (its declaration is referenced from the file
  that uses it).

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
