---
key: machine.recording
title: Turning metrics recording on
description: What it means when a machine records no metrics (recording false), and how an admin turns recording on in that fs instance's config.
summary: "recording: false means nothing new is recorded; an admin ticks metrics.record in that fs instance's config."
question: How is recording a machine's metrics turned on?
when: "When a metrics fn answers recording: false, a machine has no samples or gaps in its history, or the person asks to start keeping a machine's metrics."
askedBy: system
lastModified: 2026-11-28
parent: fs/machine
fns: ["fs/metrics_list"]
tags: ["machine"]
---
A machine records its metrics only when an admin ticked `metrics.record` in the config of the fs instance that runs
on it (each machine is its own fs instance, with its own config). While it is off, every metrics fn answers `recording: false`: fs/machine_now
and fs/processes have nothing to give, and fs/metrics_list and fs/metrics_read still give what was recorded before.

Say so plainly, and that an admin turns it on in that machine's fs config; it can't be turned on from the chat. Once
on, the machine takes a sample every few seconds and keeps two years of them.
