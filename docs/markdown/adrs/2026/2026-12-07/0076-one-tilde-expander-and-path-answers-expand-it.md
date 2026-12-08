---
summary: One function, owned by sous-plugin-host, expands a leading `~` in every path sous reads, and a `path` recipe answer has its `~` expanded when it renders.
extends: ["0002"]
issues: [351, 352]
packages: ["sous-plugin-host", "sous-plugin-recipe-answers"]
laws: ["L1", "L2"]
---

# ADR 0076: One `~` expander, and `path` answers expand it

The issue is [gh-351](https://github.com/sous-io/sous/issues/351) ("suggestions from a recent
migration"), item 1; the work was done under [gh-352](https://github.com/sous-io/sous/issues/352).

## Context

ADR 0002 decided:

> "Answers are laid in as stored. No path is resolved and no number is coerced at this point; the
> value is the string the user stored, the same string an `_env` mapping delivers."
>
>   -- ADR 0002, "Recipe answers in the template scope"

gh-351 reports what that does to `~`:

> "an answer is laid into the built files exactly as typed, so `~` stays a literal `~`. Agent file
> tools (such as Claude Code's Read, Edit and Write) do not expand `~`."
>
>   -- gh-351, item 1

Separately, eight packages each carried a private `~` expander, and as many places that read a path
from config (skill folders, Codex's `configPath`, a tool's `promptFile`, handler file helpers,
`$file`, `--file` flags) expanded none.

## Decision

- `expandHome(value, home?)` and `homeDirectory(env)`, exported by sous-plugin-host and offered on
  its `host.sous-home` service, are the one way sous expands `~`: a lone `~`, `~/...` and `~\...`.
  `~user/...` is left alone. Every path read from config, an env file, a flag or a variable's
  answer goes through it; the private copies are gone.
- A `path` recipe answer, or default, has a leading `~` expanded when it renders. Nothing else
  about a path answer changes: a relative path stays relative.

## Consequences

- One shared `taskFileRoot=~/notes/tasks` in `.sous/.env` works on every machine.
- A recipe that wanted the literal text `~` in a `path` answer cannot have it; it would declare a
  `string` instead.
