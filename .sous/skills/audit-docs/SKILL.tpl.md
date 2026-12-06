---
name: audit-docs
description: Audit docs/markdown/ so it documents the current state of sous completely, with nothing stale and no history; fix what has one clear fix, then report the rest.
disable-model-invocation: true
---

# Audit the Documentation

Goal: `docs/markdown/` (the sous.io website pages and the architecture documents) describes the
current state of sous. Every topic, command, flag, config key and feature users meet is covered;
nothing is stale; nothing is history.

The rules live in `about-sous-documentation`, so agents know them while writing. This skill adds
only the procedure. The agent performing this work, and every sub-agent, MUST load
`about-sous-documentation` and read every file in its `references/` folder before starting.

The user created this and the other audits so:

> "Let's create few new user-invocable skills, only available in this project, not shared"
>
>   -- **Luke Chavers** in an agent session (2026-12-05)

@${sousDir}/prompts/skills/audit-delegation.md

## Outcome: Fix, Then Report

The user was asked how audits should end, and chose option 1:

> "Fix, then report (recommended). The audit fixes what has one clear correct fix. It brings to you only what needs a judgment"
>
>   -- option 1 of a question put to the user; the user answered "1" (**Luke Chavers**, agent session, 2026-12-05)

Fix what has one clear correct fix. Report only what needs the user's judgment:

- Code and docs disagree and it is unclear which is wrong.
- A feature has no obvious page to live on.
- Text that may be history or may be a line naming a rule's source.

Never move history out of a page when unsure; `/audit-adrs` owns history moves. Point the user
there for them.

## Procedure

1. In the main session, run `pnpm features:list` (every command with its flags and arguments, and
   every config key), list the pages in `docs/markdown/` and `docs/markdown/architecture/`, and
   read `_sidebar.md`.
2. Split the pages and the features among the sub-agents without overlap. Each checks its share for:
   - A feature, command, flag or key with no mention in the docs, or a mention that disagrees with the code.
   - Stale text: a removed feature, a renamed flag, an old default.
   - History: change logs, "Changes" sections, "previously" and "used to" (see `references/keeping-docs-current.md`).
   - Broken links and anchors; sidebar entries that match no page, and pages missing from the sidebar.
   - Examples and mock output that do not match the real flags and output.
   - Copy rules: em-dashes, overconfident predictions about other tools, meaning carried only by images.
   - For architecture documents, the "Standing alone" rule in `docs/markdown/architecture/laws.md`.
3. The main session merges the results, applies the clear fixes (or has the agent that owns the file apply them), and keeps a list of judgment items.
4. Report.

## Report

Open with the outcome, then what was fixed, then the judgment items, numbered, each with its file
and line and the quoted text:

```text
The audit fixed 9 things and has 2 questions for you.

Fixed:
1. `sous build --latest` was undocumented; added to the build page.
2. The sidebar listed a page that no longer exists; removed the line.

Needs your judgment:
1. The config page says the default is 300 seconds; the code says 600.
   - /path/to/docs/markdown/config.md:41
   Which one is right?
```

## Source for this Skill

This skill belongs to this project and was compiled by sous from a template, so edit the source,
never this output file.

- Source Path: {{ sousTemplatePath }}
