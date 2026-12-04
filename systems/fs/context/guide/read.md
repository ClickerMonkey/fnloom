---
key: guide.read
title: Reading a file
description: How to read a text file a window at a time with fs/read, and a pdf, document or picture through the hub's resource fns.
summary: "fs/read reads text a window at a time; a pdf or document goes through hub/resource_read, a picture through hub/resource_send."
question: How do I read one of the person's files?
when: "When the answer depends on what a file says: a note, a document, code, a pdf or a picture under the roots."
askedBy: system
lastModified: 2026-11-28
fns: ["fs/read", "hub/resource_read", "hub/resource_send"]
tags: ["files"]
---
- **Text** (notes, markdown, code, csv, json): fn:fs/read reads it. A long file is read a window at a time: `offset`
  is the first line and `limit` how many lines; read the next window when you need more instead of guessing what it
  says.
- **A pdf, a Word document or another document:** fs/read reads text only. Read the document's text with
  hub/resource_read, by the file's `file://` uri (fs/list gives a file's path; its uri is `file://` and that path).
- **A picture, or a pdf page that has no text:** look at it with hub/resource_send, by its `file://` uri.

Say only what you read: when a file was cut short or a window was not read, say so rather than filling in the rest.
A sensitive file (an env file, a key) is read only by its path and only after the person agrees.
