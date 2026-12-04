---
key: comments.read
title: Reading one comment with its lines
description: How to see exactly what one comment is about, with the file's lines it is on as they are now, with fs/comment.
summary: "fs/comment gives one comment, its replies and the file's lines it is on as they are now, with a few lines around them."
question: How do I see exactly what a comment on a file is about?
when: "When about to answer a comment or change a file because of one, and the comment's lines, quote or picture area need checking against the file as it is now."
askedBy: system
lastModified: 2026-11-28
parent: fs/comments
next: fs/comments.answer
fns: ["fs/comment", "fs/read"]
tags: ["files"]
---
fn:fs/comment takes a comment's `id` (from fs/comments) and gives the comment with its replies and the file's lines
it is on, read now, with a few lines around them. Give `uri`, the file's `file://` uri, when you have it: it says
which machine the comment is on.

- `quote` is what the lines said when the comment was written (or the text that was selected, when `selected`).
  When it differs from the lines now, the file changed since: say so rather than guessing what the comment meant.
- `commit` is the commit the file was at, when it is in git.
- A comment on a picture has an `area` (in the picture's pixels) or hand-drawn `strokes`; its marked-up picture and
  photos are shown to people on the Files tab, not to the model. When they matter, look at the picture itself with
  hub/resource_send, or ask the person what they marked.

Read more of the file with fn:fs/read when the lines around it are not enough.
