# Contributing to fnloom

Thanks for helping. Bug reports, fixes, new premade systems and docs are all welcome.

## Before you start

- For anything bigger than a small fix, open an issue first so we can agree on the approach.
- Security problems: don't open an issue. See [SECURITY.md](SECURITY.md).
- [`docs/architecture.md`](docs/architecture.md) explains how the code is laid out and the rules every part follows.
  System authors start with [`packages/sdk/AUTHORING.md`](packages/sdk/AUTHORING.md).

## Making a change

1. Node.js 22.21 or newer. `npm ci`, then copy `.env.example` to `.env` and set the admin account.
2. Keep each change focused, with tests. Behavior that can be checked without a browser gets a unit, component or
   API-level test; only layout, focus and real rendering get browser tests.
3. Run `npm run check` (manifest and docs checks, typecheck, lint, unit tests with coverage). It must pass.
4. In the product's words (UI, docs, fn descriptions), use plain words a customer would use, US spelling, and call
   the things models call **fns**.

## Sign your commits (DCO)

fnloom is licensed under the [Apache License 2.0](LICENSE), and contributions come in under the same license
(inbound = outbound). We use the [Developer Certificate of Origin](https://developercertificate.org/) instead of a
contributor license agreement: by adding a `Signed-off-by` line to each commit, you certify that you wrote the change
or otherwise have the right to submit it under the project's license.

```sh
git commit -s -m "Fix the run drawer's scroll on phones"
```

adds `Signed-off-by: Your Name <you@example.com>` using your git `user.name` and `user.email`. Pull requests with
unsigned commits can't be merged; `git commit --amend -s` or `git rebase --signoff main` fixes them.

## Pull requests

- Describe what changed and why, and how you checked it.
- Checks don't run automatically on pull requests from forks. A maintainer runs `npm run check` (and the end-to-end
  suites where the change needs them) before merging.

## Editions

The public repository is fnloom's Personal edition: everything one person needs. Multi-person features (people and
group administration, single sign-on, seats) are part of fnloom Enterprise, which is sold separately and isn't in this
repository. The public code exposes extension points for them ([`docs/extending.md`](docs/extending.md)); changes to
those points are welcome here.
