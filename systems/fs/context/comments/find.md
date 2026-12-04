---
key: comments.find
title: Finding comments on files
description: How to find which files have comments and read their comments with fs/commented_files and fs/comments.
summary: "fs/commented_files lists the files with comments and how many are open; fs/comments lists a file's or folder's comments, newest first."
question: How do I find the comments people left on files?
when: "When the person asks what feedback or comments are waiting, or before working on a file or folder people may have commented on."
askedBy: system
lastModified: 2026-11-28
parent: fs/comments
next: fs/comments.read
fns: ["fs/commented_files", "fs/comments"]
tags: ["files"]
---
1. fn:fs/commented_files lists the files that have comments or picture markup, each with how many are open and
   resolved, how many have markup or photos, and when the last was written. It lists every such file by default;
   `status: "open"` keeps only the files with open comments.
2. fn:fs/comments lists the comments, newest first, each with its path, the lines or quote it is on, its text, its
   author, its status and its replies. Give `path` (a root's name and the path under it, `app/docs/plan.md`) for one
   file, or a folder for everything under it; `status` (`open`, the default, `resolved` or `all`); `since` for only
   what was written, answered or resolved since a time; `limit` for at most that many (`more` says there are more).

Read the open comments of a file before working on it.
