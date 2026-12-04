---
key: guide.documents
title: Keeping a document for the person
description: How to keep a note, a list or a summary for the person as a markdown file they can find later.
summary: "Write a markdown file with fs/write (notes/ideas.md), check that it was created, and tell the person its path."
question: How do I keep a note, a list or a summary for the person as a file?
when: "When the person asks to save, write down, keep or make a document of something from the chat: a list, notes, a summary, a plan."
askedBy: system
lastModified: 2026-11-28
fns: ["fs/write", "fs/list"]
tags: ["files"]
---
Keep it as a markdown file under the roots, where the person can open it later:

1. Pick a clear path in a fitting folder (fn:fs/list shows what is there), for example `notes/ideas.md`.
2. Write it with fn:fs/write: `{"path":"notes/ideas.md","text":"# Ideas\n\n- First idea\n- Second idea\n"}`. Start
   with a `#` title, and use lists and short paragraphs.
3. Check the result: `created` says a new file was made. Only then say it is saved.
4. Tell the person the path, so they can find it.

To add to a document that exists, read it and use fs/edit, so the rest stays as it is.
