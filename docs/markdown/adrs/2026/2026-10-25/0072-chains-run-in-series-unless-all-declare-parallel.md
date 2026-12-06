---
summary: Everything after the config build is an intent, chains run in series unless every chain running together declares itself parallel, and a waiting series chain is never held back by parallel ones.
related: ["0016"]
packages: ["sous-lib-core"]
---

# ADR 0072: Chains run in series unless every one declares parallel

ADR 0016 decides that every operation is an intent and that chains run one at a time by default. This record keeps
Luke's rulings of 2026-10-25 on where intents begin and when chains may run together. The scheduler is
`packages/sous-lib-core/src/scheduler/scheduler.ts`.

## Context

A chain is one intent submitted to the engine, together with every intent it starts. The MCP server and watch
mode submit chains while others run, so the engine needed a rule for which chains may overlap.

## Decision

1. **Everything after the config is built is an intent,** `sous config show` included.

   > "processing of `config show` is an intent. It happens after the config build."
   >
   >   -- **Luke Chavers** in an agent session (2026-10-25)

2. **Whatever produces a chain decides what inside it runs in parallel, and chains run in series by default.**

   > "Anything that produces a chain will decide what can and cannot run in parallel. Sous itself
   > should always run pending chains in series, waiting for each to complete before running another.
   > We will trust that intent chains consider conflicts, etc, and specify parallelism accordingly."
   >
   >   -- **Luke Chavers** in an agent session (2026-10-25)

3. **Chains run together only when every one of them declares parallel.**

   > "A chain can declare if it can run in parallel and the Sous engine will only allow chains declared
   > as parallelizable (or whatever) to run at the same time. If two chains exist and one is declared
   > parallelizable and the other not, then Sous will treat them both as being series."
   >
   >   -- **Luke Chavers** in an agent session (2026-10-25)

4. **A parallel chain writes nothing that could affect other chains;** it may write something only it uses, such
   as its own cache.

   > "yes, parallel generally means "writes nothing that could affect other chains""
   >
   >   -- **Luke Chavers** in an agent session (2026-10-25)

5. **When a series chain is waiting, no new chain starts until it has run,** so a stream of parallel chains never
   holds it back forever. (Agent suggestion; no ruling by the user is recorded for this point.)

## Consequences

- A chain author who declares parallel takes on the duty of writing nothing other chains read; the engine
  trusts the declaration.
- `sous config show` and every other read-only command go through the same scheduler as `build`.
