# Oh My Pi

Sous can write its instructions and skills for [Oh My Pi](https://omp.sh)
([source](https://github.com/can1357/oh-my-pi)), the coding agent started with the `omp` command, and start it with `sous launch ohmypi`. The part of Sous that does this is the built-in
plugin `@sous-io/sous-plugin-ohmypi`.

!> **Untested against Oh My Pi itself.** The files Sous writes follow where Oh My Pi's source code
reads them, but Oh My Pi was not run against them. If you use Oh My Pi with Sous, please report what
you see.

## Turning it on

The plugin is built in but does nothing until your project turns it on, so a project that never uses
Oh My Pi gets no Oh My Pi files:

```bash
sous tool enable ohmypi
```

That writes `tools.ohmypi.enabled: true` to `.sous/conf.d/540-tools.jsonc` and builds. You can write
the same setting in any config file yourself:

```jsonc
// .sous/sous.config.jsonc
{
    "tools": {
        "ohmypi": {
            "enabled": true
        }
    }
}
```

`sous tool disable ohmypi` turns it off again; the next build removes the files it wrote.

## What Sous writes for Oh My Pi

Once it is on, every `sous build` writes:

| File | What it holds |
|---|---|
| `.agents/rules/SOUS-MEMORIES.md` | Sous's memories, as a rule Oh My Pi applies to every session |
| `.agents/skills/<skill>/` | The skills of the recipes you subscribe to, only when no other tool writes skills where Oh My Pi reads them (see [Skills](#skills)) |

### The memories file

Oh My Pi reads rule files from `.agents/rules/` in each folder from the one it works in up to the
repository root. A rule whose frontmatter says `alwaysApply: true` goes into every session's system
prompt, sub-agents included, so Sous starts the file with:

```yaml
---
alwaysApply: true
description: This project's standing instructions for agents, compiled by sous.
---
```

- The memories come from the same source as for Claude Code: `.sous/MEMORIES.tpl.md` when it exists,
  and otherwise your own files under `.sous/memories/` followed by the memories of the recipes you
  subscribe to.
- If your project already has an `.agents/rules/SOUS-MEMORIES.md` that Sous did not write, Sous copies
  it to `.sous/backups/`, warns you, and writes its own.
- The file is build output, so Sous keeps it out of git with the line `/.agents/rules/` in the
  project's `.gitignore`, declared as an [edit](editing-files.md). The line names the folder, not the
  file: Oh My Pi lists rule folders with `.gitignore` applied, and a line naming the file would hide it
  from Oh My Pi. New rules of your own in `.agents/rules/` are therefore ignored by git too: add
  each one with `git add -f`. Files git already tracks there stay tracked.

### Skills

Oh My Pi reads skills from `.claude/skills/`, `.agents/skills/`, `.agent/skills/` and `.omp/skills/`.
Sous writes them to `.agents/skills/` only when no other tool already writes skills to one of those
folders. Claude Code is on by default and writes `.claude/skills/`, and Codex writes `.agents/skills/`,
so with either on, Oh My Pi reads their skills and Sous writes no copy for it.

## Options

Under `plugins.options."@sous-io/sous-plugin-ohmypi"`:

| Option | Default | What it does |
|---|---|---|
| `memories` | `true` | `false` writes no memories file for Oh My Pi, and declares no `.gitignore` line. |

```jsonc
{
    "plugins": {
        "options": {
            "@sous-io/sous-plugin-ohmypi": {
                "memories": false
            }
        }
    }
}
```

## Starting Oh My Pi

`sous launch ohmypi` builds the project, then starts the `omp` command in the project root. Settings
under `tools.ohmypi` change the command and add arguments before yours
(`sous tool set ohmypi --command ...`, `sous tool add-arg ohmypi -- ...`), and a
[launch config](commands.md#launch-config) can start Oh My Pi with other arguments under a name of its
own:

```bash
sous launch ohmypi
```

Sous does not run Oh My Pi headless, and writes no agents or MCP settings for it (Oh My Pi reads the
project's `.mcp.json` itself).

## Conditions on Oh My Pi

Sous builds the config once more for Oh My Pi while it is on, so a config value can depend on it with
`harness.id == 'ohmypi'`. See [Conditions on the harness](configuration.md#conditions-on-the-harness).
