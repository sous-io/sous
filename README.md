<p align="center">
  <a href="https://sous.io">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/sous-io/sous/main/docs/img/logo-on-dark-sm.png">
      <img src="https://raw.githubusercontent.com/sous-io/sous/main/docs/img/logo-on-white-sm.png" alt="Sous" height="180">
    </picture>
  </a>
</p>

# sous

sous compiles AI coding agent configuration from templates. You write skills, memories, and
instructions once as LiquidJS templates in layered sources, then sous renders them into the
formats agents actually read: `.claude/` for Claude Code (the skills, and the memories in
`.claude/rules/SOUS-MEMORIES.md`, beside any `CLAUDE.md` of your own), `AGENTS.override.md` and
`.agents/skills/` for Codex once a project turns it on, and other tools' formats through plugins.
The CLI binary is named `sous`.

**New to sous? Watch the animated introduction at [sous.io](https://sous.io).**

## Why

- Share one set of agent configs across every project you work in, and with teammates.
- Write a rule once as a template with variables; each project gets its own rendered copy.
- Compile the same source to more than one agent's format.
- Keep machine-specific values (absolute paths, tokens) in an untracked env file, out of git,
  with shared team defaults in a committed one.

## Quickstart

Install the CLI globally, or add it to a project, or both:

```bash
npm install -g @sous-io/sous     # one sous for every project on the machine
npm install -D @sous-io/sous     # the version this project's templates were written against
```

A project install pins the sous version a project builds with, and it always does the
building: a global `sous` run anywhere inside a project that holds `node_modules/@sous-io/sous`
hands the command to that copy, so `sous`, `npx sous` and a package script all produce the same
output. When the two versions differ, one line on standard error names the version handed off
to; `--verbose` announces every hand-off and adds where both installs are. Set
`SOUS_NO_DELEGATE=1` to run the copy you invoked instead.

To upgrade sous, run `sous upgrade`. It upgrades the global install, the project's own install, or both
(whichever this directory has), through the package manager that installed each one (npm, pnpm or
Yarn), and asks before each one. By default each install moves to the newest version in its current
major; `--major` goes past it and `--version <version|range|tag>` picks one (a downgrade included).
`sous upgrade --help` lists the rest. After a project upgrade, the new copy runs the migrations its
version brings, then builds the project, so its lockfile moves to the new version too. To move the
project's recipes to newer versions, run `sous update`.

```bash
sous upgrade --dry-run    # show what would be installed where, and install nothing
```

Or run it from a clone (useful when developing sous itself):

```bash
git clone git@github.com:sous-io/sous.git
cd sous
pnpm install
./bin/sous --version      # builds the bundle on first use; link bin/sous onto your PATH to use it anywhere
```

Then set up a project:

```bash
cd /path/to/your/project
sous init
```

`sous init` imports the project's existing agent files into a new `.sous/` directory, offers
the git hooks, and runs the first build. From then on sous owns the project's agent
configuration: the memories file (`.claude/rules/SOUS-MEMORIES.md` for Claude Code) and
`.claude/skills/` are build output, gitignored, and compiled from the sources under `.sous/`.
Edit the sources; with the git hooks installed, a new worktree or a fresh clone's first install
builds them by itself.

What init imports, backing up everything it moves to `.sous/backups/<date>/<time>/`:

- A root `CLAUDE.md` or `AGENTS.md` is copied, as plain markdown, to `.sous/memories/imported/`,
  then moved out of the root, since no build writes it any more. One that is only a link to the
  other, a pointer to it, or the same text is not imported, and moves out too.
- The files those instructions include (a line holding only `@path.md`) are moved to
  `.sous/includes/`, copied there, or left where they are. Init asks once, and
  `--move-includes` (the default), `--copy-includes`, `--leave-includes` or `--yes` answer
  ahead of time.
- The skills in `.claude/skills/` move to `.sous/skills/`, where the project's own skills live from
  then on, and the config compiles them into `.claude/skills/`.
  A project skill wins over a recipe skill of the same name.

It also writes a commented `sous.config.jsonc`, the memories source `.sous/MEMORIES.tpl.md`, the
two env files described below, a `.sous/.gitignore` covering the files sous keeps local to one
machine, and, once, a sous block in the project's `.gitignore` for what the builds write outside
`.sous/`. When there was nothing to import, it writes a starter memory at
`.sous/memories/project.tpl.md`. A project with a `package.json` also gains `@sous-io/sous` as a
devDependency at the running version, so the project pins the sous it builds with. The first
build compiles the memories and the `core` skills every project gets, and pins them in
`.sous/sous.lock.json`. A project that already holds a config is left untouched.

The memories source includes the project's own memories first, every markdown file under
`.sous/memories/`, and then every memory the subscribed recipes publish. Remove a line to leave
that part out:

```markdown
@memories/**/*.md
@#memories/**/*.md
```

In a git repository, init asks whether to install the git hooks (`sous init hooks`), so a new
checkout, which starts without the git-ignored output, gets it built: hooks in `.githooks/` run
`scripts/init-new-worktree.mjs` after a new worktree, a checkout, a pull and a rebase, and it
copies the gitignored files a worktree needs, installs and builds as needed. The package script
that runs after an install calls it too, so a fresh clone needs only its first install, and a
Claude Code `SessionStart` hook builds whatever the hooks missed. `--yes` installs them;
`--no-hooks` skips them.

`${sousDir}` is the `.sous/` directory sous found, and `${projectRoot}` is the directory that
holds it, so a config can name paths without hardcoding anything machine-specific. Sous sets
both; setting `projectRoot` yourself in `_vars` is an error. Recipe skills land in
`.claude/skills` through the built-in Claude Code plugin, and `recipes.skills.outputs` adds
destinations of your own. One config describes one project. A `.sous/` may hold one config
file, named `sous.config.js`, `sous.config.mjs`, `sous.config.ts`, `sous.config.json`,
`sous.config.jsonc` or `sous.config.yaml`. After editing, build:

```bash
sous build
```

`sous build` compiles every configured target and prunes outputs that are no longer in the
config. Config discovery walks up from the current directory until it finds a `.sous/`
directory holding a config, so you can run it from anywhere inside the project. Pass
`--config <path>` to point at one explicitly instead.

Values reach the config through its top-level `_env` block, which maps a config variable
to an environment variable. Both env files use `KEY=value` lines and are loaded before
anything resolves. There are two layers:

- `.sous/.env` is committed. Put shared team defaults here, never secrets.
- `.sous/.env.local` is gitignored. Put machine-specific values and secrets here.

Precedence, highest first: your shell environment, then `.env.local`, then `.env`. So
`FOO=bar sous build` beats both files, and `.env.local` beats `.env` per key. This repo
ships `.sous/.env.local.example` documenting the layer.

Useful commands:

| Command | What it does |
|---|---|
| `sous init` | Set a project up: import its agent files into a new `.sous/`, offer the git hooks, then run the first build |
| `sous init hooks` | Install the git hooks, the worktree script and the Claude Code settings that set up each new checkout |
| `sous build` | Compile, then prune stale outputs |
| `sous build --watch` | Rebuild on source changes |
| `sous compile` | Compile only |
| `sous prune` | Remove outputs no longer in the config |
| `sous clear` | Delete every file sous wrote for the project |
| `sous launch claude-code` | Build, then start Claude Code (`sous launch codex` for Codex) |
| `sous config show` | Print the built config as JSON, with every value evaluated |
| `sous config get <path>` | Read one value by dot-path; `--layers` shows which file or plugin changed it, in order |
| `sous config validate` | Validate the built config: schema, then variable resolution |
| `sous plugins show` | List every plugin and what it registered |
| `sous mcp` | Serve every sous command as an MCP tool, for agents |

`sous <command> --help` lists a command's flags, and the [command reference](docs/markdown/commands.md)
describes every command.

## How it works

Sources are markdown files. A file with `.tpl.` in its name is rendered through LiquidJS and
the `.tpl.` is dropped from the output name (`skill.tpl.md` becomes `skill.md`). Files without
`.tpl.` are copied verbatim. Any line of the form `@path/to/file.md` pulls in another file, so
one instruction block can be composed into several outputs.

Config lists targets. Each target names an entry point or a glob, plus one or more outputs, and
each level can define variables:

```js
// One entry point to one file.
{
  entryPoint: "${sousDir}/memory/MEMORY.root.tpl.md",
  outputs: [{ destinationFile: "${projectRoot}/CLAUDE.md" }],
}

// One glob to a directory, mirroring the source tree under it.
{
  entryGlob: "${sousDir}/skills/**/*",
  outputs: [{ destinationDir: "${projectRoot}/.claude/skills" }],
}
```

Variables resolve later-wins across scopes: auto-injected, env, config, compilation,
target, output. Templates read them as `{{ varName }}`; config files reference them as `${varName}`.
The auto-injected ones include `${projectRoot}`, `${sousDir}` and `${sousConfigPath}` for the
discovered config, and `${sousTemplatePath}` for the template being rendered.

Sources come in three tiers, each able to build on the one above it:

1. **Published recipes**, fetched from a recipe repository and pinned in your project's
   lockfile. The `sous` repository publishes the `core` namespace, which teaches an agent
   about sous itself and which every project gets without asking; the official recipe
   repository, `the-pantry`, adds recipes for skill authoring, task tracking and more.
2. **Team-shared**, a recipe repository your team owns, holding the recipes everyone should
   get.
3. **Per-project**, the project's own `.sous/` directory, for anything specific to it.

A recipe's files are reachable without knowing where anything is installed. An `@include`
path may name a recipe by its namespace, so
`@~workflow/task-files/_partials/resume-task.md` composes a block published by the recipe
`workflow/task-files`, at the version your project has pinned, into your own instruction
file. `@#project/...` names your project's root, `@~/...` names your home directory, and you
can define your own aliases with an `_aliases` block. A path may be a glob, and
`@#memories/**/*.md` includes the memories of every recipe your project subscribes to. Either spelling of a file finds it:
`@shared.md` also finds `shared.tpl.md`, and the other way round.

Sous records every file and directory it writes in a state file, `.sous/sous.state.json` by
default, which is what lets `prune` and `clear` clean up precisely instead of guessing.

## Composing config from several files

One config can grow large, so sous lets you split it. Alongside the primary `sous.config.*`,
every file in `.sous/conf.d/` (`.js`, `.mjs`, `.ts`, `.json`, `.jsonc`, `.yaml` or `.yml`) adds to
it. Sous applies the primary first, then the `conf.d/` files sorted bytewise (identical order on
every machine): objects merge key by key, scalars are later-wins, and arrays are joined. Values
pass through JSON, so functions, `RegExp`, `Date` and `undefined` do not survive.

```
.sous/
  sous.config.jsonc       # base config
  conf.d/
    100-tools.json        # adds or overrides tools
    200-skills.yaml       # adds compilation targets
```

Recipes and plugins can change the config too, and your own files are always applied again after
them, so a value you set wins.
`sous config get <path> --layers` lists every change to a value, in order, with what made it.

A JSON, JSONC or YAML file can decide a value when sous loads it, with a config expression:

```jsonc
// .sous/conf.d/610-mac.jsonc: switch one subscription off on macOS only
{
    "subscriptions": {
        "tool-usage/automated-browser-tasks": {
            "enabled": {
                "$if": {
                    "expr": "host.platform == 'darwin'",
                    "then": false
                }
            }
        }
    }
}
```

For anything a data file cannot express, a `.js` or `.ts` file may export a `configure`
function. Sous calls it with a builder, and every change it makes through the builder is recorded:

```js
export function configure(config) {
  config.atPath("compilation.targets").appendValue({
    entryPoint: "${sousDir}/memories/TEAM.tpl.md",
    outputs: [{ destinationFile: "${projectRoot}/TEAM.md" }],
  });
}
```

A file named `*.patch.json` or `*.patch.jsonl` holds raw patch operations instead, for people who
know how the config build works. The full rules are in
[Layers and merging](docs/markdown/config-layers.md) and
[Config expressions](docs/markdown/configuration.md#config-expressions).

## Plugins

Almost everything sous does is a plugin: the CLI, config files, recipes, the compiler, the
repository hosts, the package managers and Claude Code all ship built in. Plugins come from npm,
or from recipes in repositories you trust. The `plugins` config key decides which load:

```jsonc
// .sous/sous.config.jsonc
{
    "plugins": {
        "load": [
            "sous-plugin-bun"
        ],
        "disabled": [
            "sous-plugin-old-thing"
        ],
        "options": {
            "sous-plugin-claude-code": {
                "model": "opus"
            }
        }
    }
}
```

- `load` names plugins to load though `package.json` does not list them.
- `disabled` names plugins never to load, built-ins included.
- `options` holds each plugin's own options; each plugin gets only its own.
- `discover` is `"dependencies"` (the default: built-ins, the project's `package.json`
  dependencies and `load`) or `"scan"`, which also looks for installed plugins.

`sous plugins show` lists every plugin and what it adds. How plugins work is in
[the engine's design](docs/markdown/architecture/specifications/S1-engine.md).

## Locating the config

By default sous walks up from the current directory to find the `.sous/` holding a config.
You can point it elsewhere with an environment variable or a flag; every command accepts these:

| Flag | Env var | What it overrides |
|---|---|---|
| `--config` / `-c` / `--sous-config` | `SOUS_CONFIG` | The exact primary config file |
| `--sous-dir` | `SOUS_DIR` | The `.sous/` directory to use |
| `--sous-confd` | `SOUS_CONFD` | The `conf.d/` directory (defaults to `<sousDir>/conf.d`) |

Precedence, highest first: flag, then env var, then walk-up discovery. These location inputs
are read from the real environment only, never from `.env` or `.env.local` (those files are
found by discovery, so they cannot decide where discovery looks).

## Validating and inspecting config

`sous config validate` builds the config, checks it against the schema, then resolves
variables, reporting the first failure with a readable message. `sous config show` prints the
built config as JSON, and `sous config get <dot.path>` reads a single value; add `--layers` to
see each change to it, in order, and which file or plugin made it.

Config is validated against a JSON Schema on every load. A config may declare a `version`
field; omit it or set it to `1`. JSON layers can point an editor at the shipped schema with a
`"$schema"` key for autocompletion and inline validation:

```json
{
  "$schema": "./sous.config.schema.json",
  "version": 1
}
```

## Platform support

- **Ubuntu** is where sous is developed and tested.
- **macOS** should work for the core CLI, but is not tested yet. Reports welcome.
- **Windows** is not supported.
- The browser-automation skill bundle is **Linux only**. It depends on Linux Chrome paths and
  the GNOME keyring.

Node 22 is required; the version is pinned in `.nvmrc`.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Note the licensing terms for contributions.

## License

Apache License 2.0. See [LICENSE](LICENSE).
