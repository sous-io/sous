---
summary: The history of docs/markdown/architecture/goals.md, which describes only the goals as they are now.
related: ["0054", "0055"]
laws: ["L8"]
---
# ADR 0067: Changes to the goals

This record holds the history of `docs/markdown/architecture/goals.md`, which describes only the
goals as they are now. Each later change to a goal gets its own ADR.

## Decision

The goals were accepted on 2026-10-29. Since then they changed as follows.

- **2026-11-16: G10 added**, by Luke's ruling. Reason: the build already works this way (plugins
  add compilation targets to the config, and the compiler makes the project match them), and Luke
  wants it written down and kept as an ideal:

  > "'Config as desired state' is something we should document and maintain as a goal and ideal"
  >
  >   -- **Luke Chavers** in an agent session (2026-11-16)

  Law L8 (declarations as config) is the rule that serves this goal.
- **2026-12-05: the goals load in every session**, after the laws, and their ranking no longer names
  the specifications, which were removed.
