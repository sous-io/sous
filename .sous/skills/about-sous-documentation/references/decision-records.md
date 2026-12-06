# Decision Records (ADRs)

An ADR answers "what did we decide, and why?". The records are in `docs/markdown/adrs/`. How a
thing works belongs in the docs, not in an ADR.

The pantry recipe `workflow/sources-of-truth` (its `/decide` skill) also writes ADRs and follows
the existing records; this file is the format those records use. The `/audit-adrs` skill checks it.

## Format

- **File name:** `NNNN-short-title.md`, numbered in sequence (four digits, the next unused number).
- **Title line:** `# ADR NNNN: Title`.
- **Status line:** `**Status:** Accepted, YYYY-MM-DD.` The values in use are `Proposed, <date>.` for
  a draft and `Accepted, <date>.` once decided. Optional additions follow on the same line:
  `Built <date>.`, `Supersedes <what>.`, `Superseded by [ADR NNNN](file.md).`
- **Opening pointers:** one or two lines naming the issue the work was tracked in (with its title and
  link) or the architecture file holding the details.
- **Sections:** `## Context`, `## Decision`, `## Consequences`. Add `## Rejected Alternatives` when
  an alternative is worth recording, with why it lost.
- **Rulings are quoted** with an attribution line, as the "Quote Sources" memory sets out.
- **Length:** short. The user ruled (2026-10-30): "ADRs are not source documentation ... they
  should not be books". Link the docs for how it works.

Read `0020-config-expressions.md` (short) and `0053-build-latest-and-update.md` (with several
quoted rulings) as models.

## Rules

1. **An accepted record is never amended.** A later record supersedes it. The old record gets a
   `!>` note naming the new one and the points it supersedes, and the new record's Status line
   names the old one.
2. **A draft (`Proposed`) may be edited in place.**
3. **History removed from other docs goes into an ADR.** A "Changes" section or a "previously"
   paragraph found in a page is moved into the matching draft record or a new one.
4. **Every change to a law gets an ADR.**
5. **Agents read `adrs/` only to research history.** To learn how sous works now, read the docs.
