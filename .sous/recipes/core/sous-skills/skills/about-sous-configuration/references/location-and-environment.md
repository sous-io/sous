# Where Sous Finds the Config, and the Environment It Reads

Every sous command first finds exactly one project, then reads that project's env files, then
builds its config. This file says how each step can be steered. The full rules, with every error
message, are in `config-discovery.md` in the installed sous package's `docs/markdown/` folder (the
skill gives its path).

## Finding the Project

Sous takes the first of these that is set, highest first. An empty or whitespace-only value counts
as unset, and a leading `~` means the home directory.

1. `--config <path>` (short `-c`), or its longer spelling `--sous-config <path>`.
2. The `SOUS_CONFIG` environment variable.
3. `--sous-dir <path>`.
4. The `SOUS_DIR` environment variable.
5. Otherwise, walking up from the working directory to the filesystem root, the first `.sous/`
   directory that holds a primary config. A `.sous/` without one (such as the machine-wide sous
   home, `~/.sous`) does not stop the walk.

Each of these four flags and variables accepts the same three things: a config file, a directory holding a
primary config (a `.sous/` directory), or a directory whose `.sous/` child holds one, so
`sous --config . build` works from a project root. A path that does not exist, or a directory
holding no config, stops sous with an error naming the flag or variable that was set.

The primary config is the one file in the `.sous/` directory named `sous.config.` plus one of
these endings, tried in this order: `ts`, `mts`, `js`, `mjs`, `jsonc`, `json`, `yaml`, `yml`. Two
of them in one directory is a ConfigError naming both.

The project root (the auto-variable `${projectRoot}`) is the directory holding the `.sous/`
directory. When one of them names a config file, the directory holding that file counts as the
`.sous/` directory, and the root is its parent.

The `conf.d/` directory is `<sousDir>/conf.d` unless `--sous-confd <path>` or, below it,
`SOUS_CONFD` names another.

Point sous at a config this way when an agent runs sous from outside the project (a script in another checkout, a
test that builds a scratch project) or when one checkout holds a second config to try out:

```bash
sous --sous-dir ../other-checkout/.sous config validate
SOUS_CONFIG=/tmp/trial/.sous/sous.config.jsonc sous build --dry-run
```

## The Env Files

Once the project is found, sous fills in the environment from two optional files in its `.sous/`
directory, and from the env override files that apply to it (below). No file overwrites a value
already set, so the order of precedence is:

1. The environment sous was started with.
2. `.sous/.env.local`: gitignored; values for this machine, every secret among them.
3. The env override files, a later entry winning over an earlier one.
4. `.sous/.env`: committed; values the whole team shares, never secrets.

Each line is `KEY=value`; `#` starts a comment, an `export ` prefix is allowed, and values may be
quoted. Every plugin, `_env` and config expressions (`env.<NAME>`) see the combined result.

The location variables (`SOUS_CONFIG`, `SOUS_DIR`, `SOUS_CONFD`) are read before the env files, so
setting them in an env file has no effect. `SOUS_HOME` and the variables below are read later, so
an env file may set them.

## Overrides

`$SOUS_HOME/global.config.jsonc` lists overrides: config files (`configOverrides`) and env files
(`envOverrides`) outside the project, each applied to the projects its `applyTo` matches. An
`applyTo` target is `{ "type": "path", "target": "<glob>" }`, tested against the project folder
and, unless `includeWorktrees` is `false`, the same place in the main checkout of a git worktree;
or `{ "type": "name", "target": "<glob>" }`, tested against the project's `name`. Config overrides
apply after every project layer, so they win; `sous config get <key> --layers` names the override
file. Env overrides match a name only when the project's files write it as plain text, else name
entries are skipped with a warning.

Every sous on the machine reads the same `global.config.jsonc`, so a key this sous does not know is
ignored with a warning, and an override entry it cannot read (a target `type` a newer sous added,
say) is left out alone with a warning while the other entries still apply.

An override cannot set `SOUS_HOME`, `SOUS_CONFIG`, `SOUS_DIR`, `SOUS_CONFD`, `name` or `overrides`,
or turn the overrides plugin off: sous ignores the value and warns. Use `sous override list`
(`--all` for every entry) to see which overrides apply and why. The full reference is
`docs/markdown/config-overrides.md` in the installed package.

### Writing Overrides

The commands that change config or answers write an override for you when given one of four
flags, which say who the change is for (at most one per command):

| Flag | Writes to |
| --- | --- |
| `--for-everyone` | the project's committed files |
| `--for-me` | `$SOUS_HOME/overrides/projects/<name>/`: this project, every checkout and worktree |
| `--for-me-everywhere` | `$SOUS_HOME/overrides/everywhere/`: every project on this machine |
| `--for-this-checkout` | `$SOUS_HOME/overrides/paths/<project folder>/`: this checkout alone |

Each folder holds a `conf.d/` with the project's managed file names, and a `.env`; the first
write lists it in `global.config.jsonc` with `"managedBy": "sous"`. `sous tool` commands default
to `--for-me`; `sous vars ask` stores shared answers `--for-everyone` and local answers and secrets
`--for-me`; every other command that takes them (`config set`, `set`, `unset`, `plugin
enable|disable`, `repo add|remove|trust`, `subscription add|remove|enable|disable`) defaults to
`--for-everyone`. A project with no `name` gets `--for-me` for its main checkout and its
worktrees, and the command says so. `sous doctor` finds entries a renamed project left behind and
removes them with `--yes`.

## The SOUS_* Environment Variables

- `SOUS_CONFIG`, `SOUS_DIR`, `SOUS_CONFD`: where the config and `conf.d/` are, as above.
- `SOUS_HOME`: the machine-wide sous directory (the recipe store, cached repository indexes,
  machine-wide repository checkouts and links, and `global.config.jsonc` with the overrides).
  Default `~/.sous`. An env override file cannot set it. Point it at a temporary
  directory to keep a test or a trial run away from the real store.
- `SOUS_VAR_<NAME>`, `SOUS_VAR_<NAMESPACE>_<NAME>` and `SOUS_VAR_<NAMESPACE>_<RECIPE>_<NAME>`: answers
  to recipe variables, most specific winning. `sous vars ask` writes them into the env files; see
  `commands.md` in this folder.
- `SOUS_PLUGINS`: a comma-separated list of extra plugins to load for this run, added to
  `plugins.load`.
- `SOUS_BUDGETS`: an "off" spelling (`0`, `false`, `no`, `off` and the like) turns off every
  slow-step report for this run.
- `SOUS_DEBUG`: any value other than an "off" spelling prints stack traces on errors, and says
  when the `sous` command hands the run to the copy of sous installed in the project.
- `SOUS_NO_DELEGATE`: any value other than an "off" spelling keeps the run in the copy of sous
  that was invoked, instead of handing it to the copy installed in the project.
- `SOUS_SKIP_SOUS_VERSION_CHECKS` and `SOUS_SKIP_PLUGIN_CHECKS`: any value other than an "off"
  spelling does what `--skip-sous-version-checks` and `--skip-plugin-checks` do, with the same
  warning. Set one only when the user asks; the fix is `sous upgrade` or `sous plugin install`.
- `CI`: set to anything but an "off" spelling, sous never prompts, and a build moves no pinned
  version because of always-pull.
