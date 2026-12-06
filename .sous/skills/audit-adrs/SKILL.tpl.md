---
name: audit-adrs
description: Audit that every historical fact in docs/markdown/ lives in a decision record, and that every decision record is well formed; fix what has one clear fix, then report the rest.
disable-model-invocation: true
---

# Audit the Decision Records

Goal: every historical fact lives in a decision record (ADR) in `docs/markdown/adrs/` and nowhere
else in `docs/markdown/`; and every ADR is well formed.

The rules live in `about-sous-documentation` (its `references/decision-records.md` and
`references/keeping-docs-current.md`). The agent performing this work, and every sub-agent, MUST
load `about-sous-documentation` and read those references before starting.

> "Let's create few new user-invocable skills, only available in this project, not shared"
>
>   -- **Luke Chavers** in an agent session (2026-12-05)

@${sousDir}/prompts/skills/audit-delegation.md

## Outcome: Fix, Then Report

The user was asked how audits should end, and chose option 1:

> "Fix, then report (recommended). The audit fixes what has one clear correct fix. It brings to you only what needs a judgment"
>
>   -- option 1 of a question put to the user; the user answered "1" (**Luke Chavers**, agent session, 2026-12-05)

- History found outside an ADR is moved into an ADR (a new one, or the matching draft in `adrs/drafts/`) and removed from the page it was found in. Known today: the "## Changes" sections
  in `docs/markdown/architecture/goals.md` and in every file of
  `docs/markdown/architecture/specifications/`; search for others. A line that tells writers to
  record changes under "Changes" (the status lines of `goals.md`, `specifications/README.md` and
  each specification) is rewritten to say a change gets an ADR, as `laws.md` already says.
- An accepted ADR's content is never edited. Its front matter MAY be fixed when a relation is
  wrong (a `supersedes`, `extends` or `related` entry, a missing `summary`). Any other malformed
  accepted ADR is reported, not fixed.
- A path link to an ADR anywhere in the repository is rewritten as the bare number ("ADR 0053").
- ADRs or architecture pages listed in `docs/markdown/_sidebar.md` are removed from it.
- Report what needs judgment: text that may be history or may be a line naming a rule's source;
  a change that could belong to more than one record.

## Procedure

1. In the main session, run the mechanical checks with `grep` and `find`, against the rules in
   `references/decision-records.md`:
   - Layout: every ADR is at `adrs/<year>/<date>/<number>-<slug>.md`, and the folder's year and date agree.
   - The number in the file name matches the number in the `# ADR <number>: <title>` heading.
   - Duplicate numbers (gaps are fine).
   - A slug that only names a topic instead of saying what was decided.
   - Front matter is present, is valid YAML, and has a `summary`.
   - Every `supersedes`, `extends` and `related` entry names an ADR that exists.
   - Drafts are in `adrs/drafts/`, have no number, and use the `# Draft: <title>` heading; no numbered file is in `drafts/`.
   - No `**Status:**` line anywhere.
   - Section names and line counts.
   - Path links to ADRs anywhere in the repository (search for `adrs/` and `.md` links naming a numbered file).
   - ADRs or `architecture/` pages listed in `docs/markdown/_sidebar.md`.
2. Split the ADRs and the documentation pages among the sub-agents without overlap. Each checks its share for:
   - History in a page: change logs, "Changes" sections, "previously" and "used to".
   - An ADR that breaks `references/decision-records.md`: format, front matter, relations, length, source documentation inside it.
   - A law whose change has no ADR.
3. Merge the results, apply the clear fixes, and report.

## Report

Open with the outcome, then what moved, then the malformed records and the judgment items,
numbered, each with its file and line:

```text
The audit moved 3 pieces of history into ADRs and has 2 items for you.

Moved:
1. The "Changes" section of the config-building specification went into ADR 0056.

Accepted records that are malformed (I did not edit them):
1. ADR 0012 has no summary in its front matter.
   - /path/to/docs/markdown/adrs/2026/2026-12-05/0012-example.md:1
```

## Source for this Skill

This skill belongs to this project and was compiled by sous from a template, so edit the source,
never this output file.

- Source Path: {{ sousTemplatePath }}
