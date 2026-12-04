---
key: machine.history
title: What a machine did over time
description: How to read a machine's recorded metrics over a timeframe with fs/metrics_list and fs/metrics_read, and how far back they go.
summary: "fs/metrics_list names the metrics and how far back each goes; fs/metrics_read reads some over last: 6h or from and to."
question: How busy was a machine over a past stretch of time?
when: "When the person asks how a machine's CPU, memory, disk space, network, disk or GPU went over hours, days or months, or what it was doing at a past time."
askedBy: system
lastModified: 2026-11-28
parent: fs/machine
next: fs/machine.processes
fns: ["fs/metrics_list", "fs/metrics_read"]
tags: ["machine"]
---
1. fn:fs/metrics_list names the metrics, each with its unit and how far back it goes (`from`, `to`): `cpu` (all
   cores) and `cpu.<n>` (each core), `memory`, `drive.<name>.free`, `net.<adapter>.rx` and `.tx`, `disk.read` and
   `disk.write`, `gpu.<n>.use`, `.memory`, `.temp` and `.power`, and `processes`. It also describes the machine (its
   name, system, CPU model, cores, memory, uptime).
2. fn:fs/metrics_read reads some of them over a timeframe: `last` (`30m`, `6h`, `7d`, `1y`) or `from` and `to`. A
   trailing `*` takes every metric that starts with what comes before it (`cpu.*` is every core, `gpu.0.*` all of the
   first GPU). Each point has an average and a maximum; `points` caps how many points each metric gets.

How finely it is kept: a point every 5 seconds for the last hour, a minute for 2 days, 10 minutes for 31 days, an
hour beyond, for two years. The step of a read follows the timeframe the same way. `null` in a series is a time
nothing was recorded (the machine was off, or recording was).
