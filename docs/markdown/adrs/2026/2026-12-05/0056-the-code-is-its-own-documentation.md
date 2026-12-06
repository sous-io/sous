---
summary: Law L10 is added: the code is its own documentation, and unclear code is fixed by making it clearer.
related: ["0055"]
laws: ["L10"]
---

# ADR 0056: Law L10, the code is its own documentation

## Context

The specifications described how sous works inside, beside the code that already does it, and went
stale as the code changed. Asked where that description should live once they are removed, Luke
ruled:

> "first and foremost, the code should be so beautifully written and readable that the code,
> itself, should be consumable by a small child. Secondly, doc-blocks help abbreviate the
> neccessity of reading every line. Third, we allow in-line comments for the (hopefully very rare)
> exception where something might need to be clarified, especially a "Why" question. Where the code
> fails to meet those ideals, we should be focusing on how we can improve it."
>
>   -- **Luke Chavers** in an agent session (2026-12-05)

He then approved making it a law.

## Decision

Law L10 is added to `docs/markdown/architecture/laws.md`: the code is its own documentation, no
document describes the internals again, and unclear code is fixed by making the code clearer.

## Consequences

- A built part of a specification that only explains the code is deleted when the specifications
  are removed; where the code does not say it clearly, the work is to improve the code.
- `/audit-laws` checks L10 like every other law, so its first run reports missing doc-blocks and
  comments that repeat the code.
