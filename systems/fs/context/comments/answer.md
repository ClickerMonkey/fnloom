---
key: comments.answer
title: Answering a comment on a file
description: How to answer a comment people left on a file with fs/comment_reply, and mark it done with fs/comment_resolve once what it asks is done.
summary: "Do what it asks, say what you did with fs/comment_reply, then mark it done with fs/comment_resolve; ask in a reply when unsure."
question: How do I answer a comment someone left on a file?
when: "When a comment on a file asks for a change or a question, after doing the work or when something needs asking first."
askedBy: system
lastModified: 2026-11-28
parent: fs/comments
fns: ["fs/comment_reply", "fs/comment_resolve"]
tags: ["files"]
---
1. Do what the comment asks, with the fs fns ([changing a file](context:fs/guide.change)).
2. Reply with fn:fs/comment_reply (`id`, `body`): say what you did ("Renamed it to loadSettings in src/main.ts."),
   or ask what you need to know before you can.
3. Once what it asks is done, mark it resolved with fn:fs/comment_resolve (`id`). Never resolve a comment you only
   replied to with a question. `resolved: false` opens it again.

Replies show on the Files tab under the comment, marked as the agent's. Only people write new comments, and only a
comment's author or an admin deletes one.
