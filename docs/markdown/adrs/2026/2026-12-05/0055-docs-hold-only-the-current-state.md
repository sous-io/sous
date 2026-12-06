---
summary: Docs outside the ADRs hold only the current state, the laws load in every session, and four audit skills check both.
related: ["0054", "0056"]
laws: ["L9"]
---

# ADR 0055: Docs hold only the current state, the laws load in every session, and audits check both

## Context

Law L9 asks the core recipes and `docs/markdown/` to describe every feature sous has, in step with
every release. Several documents outside `docs/markdown/adrs/` also kept history: a "Changes"
section in `laws.md`, `goals.md` and every specification, and `test-changes.md`, a log of the tests
the refactor changed. Agents read the laws only when they chose to open `laws.md`.

Luke ruled:

> "our other docs should NEVER track histories of our decisions, changes, etc. They should ONLY
> track the current state of the things they describe."
>
>   -- **Luke Chavers** in an agent session (2026-12-05)

> "I want to find a way to embed our laws.md doc into agents auto-loaded context"
>
>   -- **Luke Chavers** in an agent session (2026-12-05)

> "I dont see the point of keeping `test-changes.md`"
>
>   -- **Luke Chavers** in an agent session (2026-12-05)

## Decision

1. Every document outside `docs/markdown/adrs/` describes only the current state. History goes in
   an ADR. A line naming the source of a current rule is not history. Agents read the ADRs only to
   research the history of a decision.
2. `laws.md` is included in the memory every session loads, through `.sous/MEMORIES.tpl.md`. Its
   history moved to ADR 0054, and each later change to a law gets an ADR.
3. Exceptions to a law are listed in `docs/markdown/architecture/law-exceptions.md`, never in
   `laws.md`, so the laws stay short. Only Luke grants one.
4. `test-changes.md` is deleted. A change to an existing test is explained in its pull request.
5. The rules for keeping each store current live in the `about-sous-documentation` skill and its
   reference files, so agents follow them while working. Four skills that only the user starts
   check for what slipped through: `/audit-docs`, `/audit-core`, `/audit-adrs` and `/audit-laws`.
   They check against `pnpm features:list`, which prints every command, flag and config key.
   `/audit-laws` reports first and acts on Luke's direction; the other three fix what has one
   clear fix and report the rest.

## Consequences

- The "Changes" sections still in `goals.md` and the specifications are moved into ADRs by the
  first run of `/audit-adrs`.
- The laws cost every session about 1,300 tokens of memory.
- The core recipes and `docs/markdown/` stay two hand-written stores that describe the same
  features; each audit checks one of them.
