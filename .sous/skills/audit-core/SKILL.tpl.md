---
name: audit-core
description: Audit the core recipe (.sous/recipes/core/) against every sous feature and law L9; fix what has one clear fix, then report the rest.
disable-model-invocation: true
---

# Audit the Core Recipe

Goal: the core recipe shipped to every sous user (`.sous/recipes/core/`) describes every sous
feature, stays in step with the code, and keeps to its size rules (law L9 in
`docs/markdown/architecture/laws.md`).

The rules live in `about-sous-documentation` (its `references/core-recipe.md`). The agent performing
this work, and every sub-agent, MUST load `about-sous-documentation` and read that reference
before starting.

> "Let's create few new user-invocable skills, only available in this project, not shared"
>
>   -- **Luke Chavers** in an agent session (2026-12-05)

@${sousDir}/prompts/skills/audit-delegation.md

## Outcome: Fix, Then Report

The user was asked how audits should end, and chose option 1:

> "Fix, then report (recommended). The audit fixes what has one clear correct fix. It brings to you only what needs a judgment"
>
>   -- option 1 of a question put to the user; the user answered "1" (**Luke Chavers**, agent session, 2026-12-05)

Fix what has one clear correct fix. Report what needs a judgment: code and the recipe disagree and
it is unclear which is wrong; a feature has no obvious skill to live in.

Two documentation stores describe sous, `docs/markdown/` and this recipe. Both are written by hand
and overlap. The user accepts that for now and plans to consolidate them later, so this audit
checks the recipe on its own and never tries to merge the two.

## Procedure

1. In the main session, run `pnpm features:list`, list the recipe's files with their line counts
   (`find` and `wc`), and read `sous.recipe.yaml`. Then run
   `node .sous/skills/audit-core/scripts/unnamed-features.mjs`, which prints every visible command,
   flag, global flag and config key that no recipe file names; give each sub-agent its share of
   that list.
2. Split the features and the recipe's skills among the sub-agents without overlap. Each checks its share for:
   - A feature, command, flag or config key with no description in the recipe, or one that disagrees with the code.
   - Size: memories very light, skills light, depth in `references/` files that the skill's text points at.
   - Each skill's trigger: the description opens with "YOU MUST load this skill when..." for a skill an agent loads on its own, and names the real situations.
   - The text is written for agents in other projects operating sous, not for people building sous.
3. In the main session, check that the recipe's `version` equals the package's version; `pnpm version:sync` puts them back in step.
4. Merge the results, apply the clear fixes, and report.

## Report

Open with the outcome, then what was fixed, then the judgment items, numbered, each with its file
and line and the quoted text:

```text
The audit fixed 4 things and has 1 question for you.

Fixed:
1. `sous set` had no description; added to the configuration skill's reference files.

Needs your judgment:
1. No skill covers `sous lock verify`. Add it to the recipes skill or a new skill?
```

## Source for this Skill

This skill belongs to this project and was compiled by sous from a template, so edit the source,
never this output file.

- Source Path: {{ sousTemplatePath }}
