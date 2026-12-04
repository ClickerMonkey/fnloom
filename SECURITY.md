# Security

## Reporting a vulnerability

Please report security problems privately, not in a public issue, pull request or discussion.

Use GitHub's private vulnerability reporting: on this repository, open **Security › Report a vulnerability**
(<https://github.com/ClickerMonkey/fnloom/security/advisories/new>). Only the maintainers see the report.

Include what you found, the version (`fnloom --version` or the package version), how to reproduce it, and what an
attacker could do with it. We'll acknowledge the report within a few days, keep you posted while we fix it, and credit
you in the advisory unless you'd rather we didn't.

## Supported versions

Fixes go into the latest release. Upgrade with `npm install -g fnloom@latest`.

## Scope

fnloom's hub, web app, CLI, SDK and the premade systems in this repository. A system you install from elsewhere is its
author's responsibility, though a way for an installed system to get around the hub's permissions, approvals or
budgets is in scope.
