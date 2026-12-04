---
key: guide.find
title: Finding a file or a line
description: How to find files by name, lines inside files, and the newest files, with fs/glob, fs/grep and fs/list.
summary: "fs/glob finds files by name, fs/grep finds lines by a regular expression, fs/list shows one folder with modified times."
question: How do I find a file or a line in the person's files?
when: "When the person refers to a file or folder without giving its exact path, asks where something is written, or asks for the newest or this year's files."
askedBy: system
lastModified: 2026-11-28
fns: ["fs/glob", "fs/grep", "fs/list"]
tags: ["files"]
---
Look before you guess a path ([how paths are written](context:fs/guide.paths)):

- **By name:** fn:fs/glob finds files by a pattern: `*.md` (a pattern without `/` matches file names at any depth),
  `notes/**` (everything under `notes`), `src/**/*.test.ts`. Folders such as `node_modules` and `.git` are left out.
- **By what is inside:** fn:fs/grep finds lines by a regular expression, each with its path and line number. It is
  case-sensitive: write `[Rr]eport` for either case, never `(?i)`. Narrow a big search with `glob` (`*.md`) and
  `limit`, then read around a match with fs/read.
- **One folder:** fn:fs/list shows one folder's files and folders, each with its size and modified time.
- **By date:** when the request is about when files are from ("this year's", "the newest", "what changed today"),
  list the folder: fs/list gives every file's modified time, which a search by meaning doesn't.

Listings and searches leave out sensitive files (git-ignored files, env files, keys, credentials) and count them in
`hidden`. Read one by its path only when the task needs it; the person is asked first.
