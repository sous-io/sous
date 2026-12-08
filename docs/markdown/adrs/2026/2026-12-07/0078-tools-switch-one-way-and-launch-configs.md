---
summary: Every agent tool turns on and off through `tools.<id>.enabled`, every plugin through `plugins.<name>.enabled`; a tool that is on contributes its launch defaults as config, `launch.<name>` names launch configs, and Oh My Pi is a built-in tool writing its memories to `.agents/rules/`.
supersedes: ["0019: the Claude Code plugin is the only built-in tool, and a tool under `tools` launches without a plugin"]
related: ["0040", "0077"]
issues: [354, 352]
packages: ["sous-plugin-harnesses", "sous-plugin-claude-code", "sous-plugin-codex", "sous-plugin-ohmypi", "sous-plugin-memories", "sous-lib-core"]
laws: ["L2", "L8"]
---

# ADR 0078: Tools switch on one way, and launch configs have names

The issues are [gh-354](https://github.com/sous-io/sous/issues/354) ("Tools turn on and off one
way, and any tool that is on can be launched by name or by named launch configs") and
[gh-352](https://github.com/sous-io/sous/issues/352) ("Add support for the Oh My Pi (`omp`)
harness via `sous-plugin-ohmypi`").

## Context

Claude Code was turned off by listing its plugin in `plugins.disabled`; Codex turned on as soon as
any Codex config existed, so a launch setting also switched it on. Neither worked across config
layers. ADR 0019 also said every tool but Claude Code was installed separately; Codex had become
built in.

> "we definitely want the way that "tools" get enabled and disabled in the config and in the CLI to
> be consistent. [...] When a tool is enabled, it should be launchable, because the plugin that
> provides it should provide default launch params."
>
>   -- **Luke Chavers** in an agent session (2026-12-07)

## Decision

- `tools.<id>.enabled` turns a tool on or off; Claude Code is on by default, the others are off.
  `plugins.<name>.enabled` replaces `plugins.disabled`. Migrations rewrite existing configs.
- A tool that is on contributes its defaults as ordinary config: `tools.<id>` settings and a
  `launch.<id>` launch config, which cannot be removed while the tool is on.
- `launch.<name>` maps any name to a tool and its own arguments, merged like any other key.
  Arguments run in this order: plugin defaults, `tools.<id>.args`, `launch.<name>.args`, the
  command line's, then the prompt file's content. Launch-config commands write only the project's
  config.
- Oh My Pi (`sous-plugin-ohmypi`) is built in. Its memories go to `.agents/rules/SOUS-MEMORIES.md`
  with `alwaysApply: true`, which `omp` loads every session and passes to sub-agents without any
  project file being edited; its skills are written only when no other tool's skill folder is one
  `omp` reads; agents and headless runs are left out.

## Consequences

- Writing a tool's settings no longer turns it on.
- A launch config is saved once and started by name, for example `sous launch review`.

## Rejected Alternatives

- **Oh My Pi memories in `.omp/AGENTS.md`, `.omp/RULES.md` or `contextFiles.extra`.** Each misses
  sub-agents, hides the project's own instruction files, or stops working in a subfolder.
