---
key: guide.commands
title: Running a command
description: How to run a program, a build, tests or git with fs/bash and fs/cd, how to tell whether it worked, and what the person approves.
summary: "fs/bash runs a bash command in the folder fs/cd set; exitCode 0 means it worked; a command not marked safe asks first and can't be undone."
question: How do I run a command, a build, tests or git on the person's machine?
when: "When the work needs a program run: a build, tests, git, a script, a package manager, or anything no other fs fn does."
askedBy: system
lastModified: 2026-11-28
fns: ["fs/bash", "fs/cd"]
tags: ["files"]
---
- fn:fs/bash runs one bash command (bash, not PowerShell, on every machine). Set the folder it runs in once with
  fn:fs/cd; it lasts for this chat. The folder must be inside a root.
- Check `exitCode` in the result: anything but 0 means the command failed. Read what it printed before trying again.
- A command the shell setting does not mark safe asks the person first. What a command changes **can't** be undone,
  unlike fs/edit, fs/write and fs/remove, so prefer those fns for changing files and keep commands for what only a
  program can do.
- Use forward slashes in paths, and quote paths that have spaces.
