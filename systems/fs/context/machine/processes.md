---
key: machine.processes
title: Which programs are busy on a machine
description: How to find which programs use a machine's CPU and memory with fs/processes, which only admins can run.
summary: "fs/processes lists the 15 busiest processes by CPU and by memory, with their ids; admins only."
question: Which programs are making a machine busy or using its memory?
when: "When a machine is slow, its CPU is high or its memory is full, and the person wants to know which program is the cause."
askedBy: system
lastModified: 2026-11-28
parent: fs/machine
next: fs/machine.recording
fns: ["fs/processes"]
tags: ["machine"]
---
fn:fs/processes lists the 15 processes using the most CPU and the 15 using the most memory, each with its name and
process id. CPU is in percent of one core, so a process using several cores passes 100. The list is at most a few
seconds old (`at`), and works only while the machine records metrics.

Only admins can run it: process names and ids say what everyone on the machine runs. For someone else, say that an
admin can look, and use fs/machine_now for the totals.
