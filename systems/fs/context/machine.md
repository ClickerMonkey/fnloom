---
key: machine
title: What a machine is doing
description: How to find out what an fs machine is doing (its CPU, memory, drives, network, disk, GPU and busiest programs) now and over time, with the metrics fns.
summary: The metrics fns read what an fs machine records (when an admin turned recording on), now and over time.
question: How do I find out what one of the person's machines is doing?
when: "When the person asks how busy, full, hot or slow a machine is, what it was doing at some time, or which program is using it."
askedBy: system
lastModified: 2026-11-28
fns: ["fs/metrics_list", "fs/metrics_read", "fs/machine_now", "fs/processes"]
imports: ["fs/machine.now", "fs/machine.history", "fs/machine.processes", "fs/machine.recording"]
tags: ["machine"]
---
Each fs instance is one machine, and each can record what the machine is doing. Call the fns on the machine the
person means. Each question has its own item, loaded with this one:

- [What is a machine doing right now?](context:fs/machine.now): fn:fs/machine_now.
- [How busy was a machine over a past stretch of time?](context:fs/machine.history): fn:fs/metrics_list, then
  fn:fs/metrics_read.
- [Which programs are making a machine busy or using its memory?](context:fs/machine.processes): fn:fs/processes,
  for admins.
- [How is recording a machine's metrics turned on?](context:fs/machine.recording)

The person sees the same numbers drawn on the Machines page (its Metrics tab).
