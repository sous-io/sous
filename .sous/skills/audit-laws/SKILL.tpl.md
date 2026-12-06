---
name: audit-laws
description: Find every place sous breaks a law in docs/markdown/architecture/laws.md, and put each violation to the user to fix, file or record as an exception.
disable-model-invocation: true
---

# Audit the Laws

Goal: tell the user about every place where sous breaks a law in
`docs/markdown/architecture/laws.md` (the laws are also loaded into every session's memory). The
audit reports first and never fixes on its own.

The agent performing this work, and every sub-agent, MUST read `laws.md` in full first. Exceptions
the user has granted are in `docs/markdown/architecture/law-exceptions.md`; a finding covered by
an exception is not reported.

> "It should alert the user to every place where we break a law. ... In response to each law violation, or group of them, the user may direct the agent to take an action to bring us into compliance, create tickets for future actions, or may suggest that new exceptions be written down."
>
>   -- **Luke Chavers** in an agent session (2026-12-05)

@${sousDir}/prompts/skills/audit-delegation.md

## Procedure

1. In the main session, read `laws.md` and `law-exceptions.md`, then split the laws among the sub-agents without overlap (a law that needs a wide search gets its own agent).
2. Prefer mechanical checks that code can run, and use judgment only where a law cannot be checked mechanically. Examples:
   - Services never print, prompt or exit: search the plugins' service code for `console`, `process.exit`, writes to stdout or stderr, and prompts.
   - Every prompt has a flag that answers it.
   - Every core stage and every call into a plugin is timed and has a budget: find calls into plugins (contributors, intents, listeners, service methods) that do not go through the engine's timing.
3. Mark every finding as **proven** (give the evidence: file, line and the text) or **inferred** (say what the inference rests on).
4. The main session merges the findings, drops any covered by an exception, and groups them by law, then by place.

## Presenting the Findings

Follow the "Asking for a Decision" memory: present one group at a time when there are many, and
wait for the user's answer before the next. Number the findings. For each finding or group, the
user chooses:

1. Fix it now.
2. File an issue (load `create-issue`).
3. Record an exception in `law-exceptions.md`, worded with the user's quoted ruling and its attribution.

```text
Law L3 (services never print, prompt or exit): 2 findings, both proven.

1. The recipes service writes to the terminal.
   - /path/to/packages/sous-plugin-example/src/service.ts:88
   console.log("done")
2. The same service calls `process.exit(1)` on a failed fetch.
   - /path/to/packages/sous-plugin-example/src/service.ts:131

Choose for this group: fix it now, file an issue, or record an exception.
```

## Source for this Skill

This skill belongs to this project and was compiled by sous from a template, so edit the source,
never this output file.

- Source Path: {{ sousTemplatePath }}
