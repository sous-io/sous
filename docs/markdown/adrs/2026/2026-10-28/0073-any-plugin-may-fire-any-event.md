---
summary: Any plugin may fire an event of any name and any listener may watch for it, and listeners run in a fixed order so the outcome is the same on every run.
related: ["0014"]
packages: ["sous-lib-core", "sous-plugin-api"]
---

# ADR 0073: Any plugin may fire any event

ADR 0014 names events as one of the five kinds of things a plugin uses. This record keeps Luke's ruling that
events are open to every plugin, and the rule that makes their order predictable. The event types are in
`packages/sous-plugin-api/src/events.ts`.

## Context

Each intent fires `<intent>.before`, `<intent>.after` and `<intent>.error`. The question was whether those were
the only events, or whether a plugin could announce something of its own (such as diagrams being rendered) for
other plugins to act on.

## Decision

1. **Any plugin may fire an event of any name, and listeners may watch for it** by exact name, wildcard or
   regular expression.

   > "we want to allow plugins to fire arbitrary events, and listeners to be able to monitor for them."
   >
   >   -- **Luke Chavers** in an agent session (2026-10-28)

2. **Listener order is fixed:** `priority` (higher first, `0` by default), then plugin order, then the order the
   listeners were added. (Agent suggestion; no ruling by the user is recorded for this point.)

## Consequences

- Plugins can coordinate through events without depending on each other's code.
- Two listeners on one event always run in the same order, so a run can be repeated.
