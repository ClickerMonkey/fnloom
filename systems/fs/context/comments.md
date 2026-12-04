---
key: comments
title: Comments on files
description: How comments people leave on files from the Files tab reach the agent, and the items on finding, reading and answering them.
summary: "People comment on files from the Files tab; the agent finds them (fs/commented_files, fs/comments), reads one (fs/comment) and answers (fs/comment_reply, fs/comment_resolve)."
question: How do comments people leave on files reach me?
when: "When the person says they left comments or notes on files, asks to work through feedback on a file, or before changing a file people have commented on."
askedBy: system
lastModified: 2026-11-28
fns: ["fs/commented_files", "fs/comments", "fs/comment", "fs/comment_reply", "fs/comment_resolve"]
imports: ["fs/comments.find", "fs/comments.read", "fs/comments.answer"]
tags: ["files"]
---
People leave comments on files from the Files tab of the Machines page: on a whole file, on lines of it, on text
selected in it, or on a marked area of a picture, sometimes with photos. Each fs instance (each machine) keeps its own
comments. A comment is `open` until it is resolved, and has replies from people and from the agent.

The agent never writes a new comment; it finds what people asked, reads it with the file, does the work, and answers.
Each step has its own item, loaded with this one:

- [How do I find the comments people left on files?](context:fs/comments.find)
- [How do I see exactly what a comment on a file is about?](context:fs/comments.read)
- [How do I answer a comment someone left on a file?](context:fs/comments.answer)
