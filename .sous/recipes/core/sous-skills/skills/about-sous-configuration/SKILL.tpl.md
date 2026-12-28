---
name: about-sous-configuration
description: >
  YOU MUST load this skill when creating or editing a sous config file (sous.config.* or a
  conf.d layer), defining or debugging ${var} config variables, deciding where a setting
  belongs, running sous config, get, set, unset or vars commands, answering recipe variables,
  using SOUS_* env vars or --sous-* flags, declaring edits to parts of files sous does not own
  (editor.edits, such as .claude/settings.json), or when sous fails to load with a ConfigError.
user-invocable: false
license: Apache-2.0
compatibility:
  - claude
  - codex
metadata:
  version: 2.0.0
  tags: [sous, configuration]
---

# About Sous Configuration

Sous builds one configuration per project, from the project's `.sous/` directory: exactly ONE
primary config (`sous.config.` plus `ts`, `mts`, `js`, `mjs`, `jsonc`, `json`, `yaml` or `yml`;
two of them is an error), optionally extended by `conf.d/` drop-in files. One config describes one
project; every setting lives at the top level of a single flat object. There is no multi-project
map and no separate bootstrap config. Config and env files outside the project apply to it only as
overrides, listed in `$SOUS_HOME/global.config.jsonc` and applied after the project's own files;
`sous override list` shows which apply here and why.

Plugins and subscribed recipes may change the config too. The primary config, then the `conf.d/`
files in the order of the number each name starts with (`500-repos.jsonc` before
`610-mac.jsonc`), are always applied after them, so the project's own files win over any plugin or
recipe. Sous may apply a file more than once while it builds the config, so a JS config's
`configure()` MUST give the same result every time it runs for the same input (no counters, no
writes to disk).

Configs use `${var}` syntax, resolved until every value settles (declaration order never
matters). Sous sets these auto-variables itself: `projectRoot` (the directory holding `.sous/`),
`sousDir`, `sousConfigPath`, `sousConfDir`, `sousHome`, `sousRootPath` and `sousVersion`. Setting
one in `_vars` or `_env` is an error (an old `projectRoot` entry that gives the same directory is
ignored), and any other `_vars` name starting with `sous` draws a warning.

## Reference Files

Read the one that matches the work:

- [references/commands.md](references/commands.md): `sous config show|get|set|validate`, `sous get|set|unset` for version
  settings, and `sous vars list|show|ask|map` for recipe variables, with every flag.
- [references/config-keys.md](references/config-keys.md): every top-level config key, what it is for and which command
  changes it (repositories, subscriptions, version settings, recipe outputs, compilation, plugins,
  budgets, limits, `editor.edits` and the rest).
- [references/file-edits.md](references/file-edits.md): `editor.edits`, declared edits to parts of files sous does not own
  (a rule in `.claude/settings.json`, a key in a JSON, JSONC, YAML or Markdown frontmatter file, a
  line in `.gitignore`): every operation and assertion, when edits run and undo, and
  `sous build --ignore-failed-assertions`.
- [references/location-and-environment.md](references/location-and-environment.md): how sous finds the config (`--config`,
  `--sous-config`, `--sous-dir`, `--sous-confd`), the `.sous/.env` and `.sous/.env.local` files,
  overrides from `$SOUS_HOME/global.config.jsonc`, and every `SOUS_*` environment variable.

## This Project's Configuration

Resolved at compile time for the project this skill was compiled into:

- Primary config: `{{ sousConfigPath }}`
- Discovered `.sous/` directory: `{{ sousDir }}`
- Drop-in layer directory: `{{ sousConfDir }}`

## The Documentation Is the Reference

The full configuration reference ships inside the installed sous package as plain markdown.
Read these files for anything beyond this page; do not guess and do not search the web:

- `{{ sousRootPath }}/docs/markdown/configuration.md`: the config file, its shape, composition
- `{{ sousRootPath }}/docs/markdown/config-discovery.md`: how sous finds the config; flag/env
  precedence; env-file layering; discovery errors
- `{{ sousRootPath }}/docs/markdown/config-layers.md`: how the files combine; the JS
  `configure()` contract; the builder API; patch files; the 5xx band the sous CLI writes
- `{{ sousRootPath }}/docs/markdown/config-overrides.md`: overrides; `global.config.jsonc`,
  matching by folder, worktree or name, env override order, keys an override cannot set
- `{{ sousRootPath }}/docs/markdown/config-variables.md`: the scope chain; auto-vars; how values
  settle; error anatomy; `stateFilePath`/`pidFilePath`
- `{{ sousRootPath }}/docs/markdown/config-inspection.md`: the validation pipeline; the JSON
  Schema artifact; the `sous config` commands

These files match the INSTALLED sous version. The same content is published at
https://sous.io/markdown/#/configuration, which tracks the latest release;
prefer the on-disk copies.

## Rules

- After editing any config file, run `sous config validate`: it runs schema validation plus
  full variable resolution, surfacing cycles and undefined `${refs}`. Use
  `sous config get <path> --layers` to see which file or plugin changed a value, in order.
- Hand-written config belongs in the primary file or your own `conf.d/` layers. Never
  hand-edit `conf.d/500-*` through `conf.d/599-*`; that band is reserved for layers the sous
  CLI writes. Change repositories, subscriptions and version settings with their commands
  (`sous repo`, `sous subscription`, `sous set`), never by editing the config: the commands keep
  the lockfile in step. `sous config set` changes any other single value without disturbing the
  file's comments or formatting. A change meant only for you goes in an override: pass `--for-me`
  (or `--for-me-everywhere`, `--for-this-checkout`) to the command that makes it.
- Recipe variables are answered with `sous vars ask --answer <name>=<value>` (an agent cannot type
  into a prompt), and the answers land in `.sous/.env` or an env override outside the project,
  never in the config.
- A value in a JSON, JSONC or YAML config may be a config expression (`$if`, `$elseif`, `$else`,
  `$expr`, or `$file` to read the value from a file), worked out when sous builds the config, for
  example to switch a subscription off on one platform. See `configuration.md` above for the
  syntax.
- A `conf.d/*.patch.json` or `*.patch.jsonl` file holds raw edit operations (for example, remove
  an array item) instead of config data. Read the "Patch files" section of `config-layers.md`
  above before writing one: an array index in a patch file is NEVER recomputed, so it can hit the
  wrong item if anything else changes that array.
- A config problem halts sous with a ConfigError naming the offending file; fix the named file
  rather than working around it. A top-level key sous does not know is the exception: it is left
  out with a warning, and `sous config validate` fails on it.
- A project that needs a newer sous (its `requires.sous`, a recipe's, or a file in a newer format)
  stops with a message listing the choices; run `sous upgrade`, never a skip flag, unless the
  user asks. `requires` is in [references/config-keys.md](references/config-keys.md).
- Configs use `${var}`; template files use LiquidJS double-brace syntax. The two resolve at
  different stages and must not be mixed. YOU MUST load `about-liquid-templates` when writing
  or editing `.tpl.` files.
- YOU MUST load `about-sous` for which files in the project are compiled outputs that must
  never be edited directly.

## Source for this Skill

This skill comes from the `core/sous-skills` recipe, installed by sous from a recipe
repository. It was compiled from a template, so edit the source, never this output file. To
change it, run `sous repo contribute core/sous-skills`.

- Source Path: {{ sousTemplatePath }}
