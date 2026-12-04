---
key: guide.change
title: Changing a file
description: How to change part of a file with fs/edit, write a whole file with fs/write and delete one with fs/remove, and what the person approves and can undo.
summary: "fs/edit replaces exact text, fs/write writes a whole file, fs/remove deletes one; each may ask the person first and can be undone."
question: How do I change one of the person's files?
when: "When the person asks to edit, fix, rename inside, add to, rewrite, create or delete a file under the roots."
askedBy: system
lastModified: 2026-11-28
fns: ["fs/read", "fs/edit", "fs/write", "fs/remove"]
tags: ["files"]
---
Read the file first with fn:fs/read, so the change is made to what it says now. Then:

- **Part of a file:** fn:fs/edit replaces exact text. Copy `find` from what fs/read gave, spaces and line breaks
  included, with enough around it to be unique; an edit that matches nothing, or more than once, fails, so read again
  and copy more of it. `all: true` replaces every match (renaming a word).
- **A whole new file, or a small file replaced:** fn:fs/write writes all of its text. It makes the folders the path
  needs, so never make them first.
- **Deleting one file:** fn:fs/remove.

Each of them may ask the person first; wait for the answer and say what happened. Each keeps the old content, so the change can be undone with the turn. Check the result before saying
the change is made (`created` for a new file, the edit's result for an edit).
