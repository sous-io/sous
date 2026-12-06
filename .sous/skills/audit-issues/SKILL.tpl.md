---
name: audit-issues
description: Audit every open issue in sous-io/sous for work already done, out-of-date designs, duplicates, stale references, missing work and wrong filing; report first, then act on what the user approves.
disable-model-invocation: true
---

# Audit the Open Issues

Goal: every open issue in `sous-io/sous` asks for work that is still needed, describes it as it
would be built today, and is filed correctly.

The agent performing this work, and every sub-agent, MUST load `about-github-projects` and
`about-goals`. The agent that drafts an issue MUST load `create-issue`, and every agent MUST load
`about-speaking-plainly`.

@${sousDir}/prompts/skills/audit-delegation.md

## Outcome: Report First

The audit reports first and acts only on what the user approves. Closing an issue or rewriting its
body is an outward action that is not in the project's outward-action table, so it counts as
on-request (the always-loaded "Outward Actions" memory). Creating issues and commenting are allowed
without asking, but the audit still shows them in the same groups, so the user sees everything at
once.

## Checks

Each issue is checked for:

1. **Already done.** The code or the docs show it was built. Propose closing it, with the evidence (file and line, or the doc page).
2. **Out of date.** Later decisions, ADRs or laws changed the design. Apply the rule in the always-loaded "Out-of-Date Issues" memory (rewrite in place, close as superseded and open new issues, or refresh details). The agent decides which case applies and never asks the user which.
3. **Duplicate or overlapping.** Propose merging: keep one, close the other with a link to it.
4. **Stale references.** A file path, command, flag or config key that was renamed or removed. Check against `pnpm features:list` (every command, flag and config key, as JSON) and the repository tree.
5. **Missing work.** A gap no issue covers, for example a gap a recent audit reported or an unbuilt part of a design document. Draft an issue with `create-issue`.
6. **Filing.** Labels (`gh label list -R sous-io/sous`), status on the project board (`about-github-projects`), goal membership (link to a goal when one obviously covers it; never create a goal, per the always-loaded "Asking the User" memory), and a body that follows the format `create-issue` gives for its type.

## Procedure

1. In the main session (code, not agents), gather the issues once:
   `gh issue list -R sous-io/sous --state open --limit 500 --json number,title,labels,updatedAt,body`.
   Also run `pnpm features:list`, and list the open goals and the board.
2. Split the issues among up to 5 sub-agents without overlap (for example by number range or by label).
3. Each sub-agent reads only its issues, plus the code and docs needed to check them, and returns one line per finding: the issue number and title, the check, the evidence and the proposed action.
4. The main session merges the lines, finds duplicates across shares (check 3), finds missing work (check 5), and groups the findings by check, then by goal or area.

## Presenting the Findings

Follow the "Asking for a Decision" memory: present one group at a time and wait for the user's
answer before the next. Number the findings. Every issue ID carries its title and link. For each
group the user approves, changes or skips the proposed actions; then the agent carries out the
approved ones and reports what it did, with links.

```text
Already done: 2 findings.

1. #212 (Add a --json flag to `sous vars list`) was built.
   - /path/to/packages/sous-plugin-variables/src/list.ts:54
   Proposed: close it with a comment linking that line.
2. #187 (Document the update command) was built.
   - /path/to/docs/markdown/update.md
   Proposed: close it with a comment linking the page.

Choose for this group: approve, change or skip each proposed action.
```

## Source for this Skill

This skill belongs to this project and was compiled by sous from a template, so edit the source,
never this output file.

- Source Path: {{ sousTemplatePath }}
