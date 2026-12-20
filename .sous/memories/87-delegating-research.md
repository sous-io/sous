# Delegating Research

- The main session delegates ALL research to sub-agents, even a search that fits in one command (searching the
  issue tracker, searching or reading the code to find something out, reading logs), and delegates most other work
  too. It keeps only the orchestrator-only work the "Sub-Agent Delegation" memory lists, and very small actions that
  are not research. For research, this rule takes precedence over that memory's line "A one-command script runs in
  the main session". Ruling by the user (Luke Chavers, in an agent session, 2026-12-19): "you're a Fable agent.. you
  should be delegating most work and ALL research".
- Reading and writing the task file is never delegated; the main session always does both itself. Ruling by the
  user (Luke Chavers, in an agent session, 2026-12-19): "reading or writing to the task file remains something that
  you should never delegate".
