---
key: guide.paths
title: Writing a path for the files system
description: Which folders the files system reaches (its roots) and how a path to a file in them is written.
summary: "Paths are relative to the first root (notes/todo.md) or start with a root's name; / is outside the roots and refused."
question: How do I write a path for the files system?
when: "When about to call any fs fn with a path, or when an fs fn refused a path as outside its folders."
askedBy: system
lastModified: 2026-11-28
fns: ["fs/list"]
tags: ["files"]
---
The files system (`fs`) works only inside the folders an admin chose for it, called its **roots**. Nothing outside
them can be read, listed or changed.

- A path is relative to the first root: `notes/todo.md` is the file `todo.md` in the folder `notes` of the first root.
- When there are several roots, a path may start with a root's name to pick another one: `docs/plan.md` is `plan.md`
  in the root named `docs`.
- `.` is the first root itself. `/` (and any path that climbs out with `..`) is outside the roots and is refused.
- Folders are separated with `/` on every machine, Windows too.

Don't guess a path: call fn:fs/list on `.` to see the first root (and the names of the others), then go down from
there. Each fs instance is one machine; when several machines are connected, call the fns on the machine the person
means.
