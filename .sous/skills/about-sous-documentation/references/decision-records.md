# Decision Records (ADRs)

An ADR answers "what did we decide, and why?". How a thing works belongs in the docs, not in an
ADR. The pantry recipe `workflow/sources-of-truth` (its `/decide` skill) also writes ADRs and
follows this format. The `/audit-adrs` skill checks it.

## Where They Live

`docs/markdown/adrs/<year>/<acceptance date>/<number>-<slug>.md`, for example
`docs/markdown/adrs/2026/2026-12-05/0055-docs-hold-only-the-current-state.md`.

- Any ADR in that tree is accepted. The folder gives the acceptance date.
- A draft lives in `docs/markdown/adrs/drafts/<short-key>.md`, with no number, so nothing is
  reserved. Its heading is `# Draft: <title>`.
  Front matter and text name a draft by its key: `"draft:self-update"` in a list, "the draft
  self-update" in prose. When a draft is accepted, every such reference becomes its new number.
- On acceptance a draft takes the next free number (the highest existing number plus one) and
  moves into the folder of its acceptance date. A number is never reused; gaps are fine.
- ADRs and `architecture/` are NOT listed in `docs/markdown/_sidebar.md`.

> "I really just want to remove them from the sidebar, tbh. Same for the `architecture/` folder."
>
>   -- **Luke Chavers** in an agent session (2026-12-05)

## Format

- **File name slug:** says what was decided, in a few words, not only the topic, so a plain
  listing of a folder reads as a list of short summaries. Bad: `0051-indicates-enabled`. Good:
  `0051-one-function-reads-yes-or-no`.
- **Heading:** the first markdown heading is `# ADR <number>: <title>`, and the number matches the
  file name.
- **One decision per ADR**, or one set of tightly related decisions.
- **No `**Status:**` line.** The folder gives acceptance and date. Anything else a status line used
  to say (built on a date, designed by someone, accepted without review) goes in the body's first
  paragraph when it still matters. Relations to other ADRs go in front matter.
- **Sections:** `## Context`, `## Decision`, `## Consequences`; add `## Rejected Alternatives` when
  an alternative is worth recording, with why it lost.
- **Opening pointers:** name the issue the work was tracked in (with title and link) or the
  architecture page holding the details.
- **Rulings are quoted** with an attribution line, as the "Quote Sources" memory sets out.
- **Short.** The user ruled (2026-10-30): "ADRs are not source documentation ... they should not be
  books". Link the docs for how it works.
- **Links to an ADR, anywhere in the repository, are the bare number:** "ADR 0053", never a path.
  To open one: `find docs/markdown/adrs -name '0053-*'`.

## Front Matter

YAML at the very top of the file. ADR numbers are quoted strings. Every property except `summary`
is optional; omit empty ones.

```yaml
---
summary: One sentence saying what was decided.
supersedes: ["0030: points 3 and 4"]
extends: ["0040"]
related: ["0055"]
issues: [333]
packages: ["sous-plugin-recipes"]
laws: ["L10"]
---
```

- `summary` (required): one sentence saying what was decided.
- `supersedes`: ADRs whose decision no longer holds. A bare number (`"0012"`) means the whole ADR;
  a number with a part (`"0030: points 3 and 4"`) means only that part, and the rest still holds.
  There is no separate property for a partial supersede.
- `extends`: ADRs that still hold in full; this one adds to them or corrects a detail.
- `related`: other ADRs a reader should also read.
- `issues`: GitHub issue numbers the decision came from.
- `packages`: packages the decision shapes.
- `laws`: laws this ADR adds or changes.

Nothing is stored in reverse: there is no `supersededBy`, `extendedBy` or `amendedBy`.

## Two Searches

- An index of every decision: `grep -r '^summary:' docs/markdown/adrs`
- What replaced or extends ADR 0013:
  `grep -rlE '^(supersedes|extends):.*"0013' docs/markdown/adrs`

The agent MUST run the second search for an ADR before relying on it: a later ADR may have
replaced all or part of it.

## Rules

1. **Agents read ADRs only to research the history of a decision.** To learn how sous works now,
   read the docs.
2. **An accepted ADR is never edited by an agent.** The exceptions are front matter, when an audit
   corrects a relation, and the one-time format migration the user approved:

   > "sometimes we have to break rules. Most rules are meant to guide agents, not people, anyway."
   >
   >   -- **Luke Chavers** in an agent session (2026-12-05)

3. **A change of mind is a new ADR** that lists the old one under `supersedes` or `extends`.
4. **A draft may be edited in place.**
5. **History removed from other docs goes into an ADR.** A "Changes" section or a "previously"
   paragraph found in a page moves into the matching draft or a new ADR.
6. **Every change to a law gets an ADR.**
