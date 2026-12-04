---
key: machine.now
title: What a machine is doing now
description: How to read a machine's latest sample of CPU, memory, drives, network, disk and GPU with fs/machine_now.
summary: "fs/machine_now gives the latest sample: CPU in total and per core, memory, drives, network, disk and each GPU."
question: What is a machine doing right now?
when: "When the person asks how busy a machine is at the moment, how much memory or disk space it has left, or how hot its GPU is."
askedBy: system
lastModified: 2026-11-28
parent: fs/machine
next: fs/machine.history
fns: ["fs/machine_now"]
tags: ["machine"]
---
fn:fs/machine_now gives the machine's latest sample, at most a few seconds old:

- CPU use in percent, in total and per core;
- memory used, out of the total, in bytes;
- each drive's free space;
- network per adapter and disk reads and writes, in bytes per second;
- each GPU's use, memory, temperature and power.

`since` also gives every sample taken since that time (the last few minutes). For how it went over a longer stretch
use fs/metrics_read ([over time](context:fs/machine.history)), and for which programs are busy fs/processes.
`recording: false` means the machine records no metrics, so there is no sample ([turning it on](context:fs/machine.recording)).
