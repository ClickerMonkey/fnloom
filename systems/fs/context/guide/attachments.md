---
key: guide.attachments
title: Reading a file attached to a message
description: Why a file the person attached to a chat message is a hub resource and not an fs file, and how to read it.
summary: "An attached file is kept by the hub, not under the roots: read it with hub/resource_read or look at it with hub/resource_send."
question: How do I read a file the person attached to a chat message?
when: "When the person attached a file, a document or a picture to their message and the answer needs what is in it."
askedBy: system
lastModified: 2026-11-28
fns: ["hub/resource_read", "hub/resource_send"]
tags: ["files"]
---
A file the person attached to a message is kept by the hub as a resource; it is not one of the fs files and is not
under the roots, so fs/read and fs/list can't find it. Read its text with hub/resource_read, or look at a picture with
hub/resource_send, each by the resource's uri as the message gives it. To keep it among the person's files, read it
and write it with fs/write, then say where.
