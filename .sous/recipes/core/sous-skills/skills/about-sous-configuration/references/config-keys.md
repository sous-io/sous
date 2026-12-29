# The Top-Level Config Keys

Every setting lives at the top level of one flat config object. This file says what each top-level
key is for and when to touch it. Plugins declare their own keys, so a plugin a project loads may
add more: run `sous config show` for the values in effect, and `sous config validate` to check a
key that is not listed here. The full shape of each key (every field, type and default) is in
`configuration.md` in the installed sous package's `docs/markdown/` folder (the skill gives its
path), and in the JSON Schema the package ships as `sous.config.schema.json`.

A top-level key no loaded plugin defines (a typo, a switched-off plugin's key, a key a newer sous
reads) is left out with a warning naming the key and the file; `sous config validate` fails on it.

Some keys are written by sous commands into the reserved `conf.d/500-*` to `conf.d/599-*` files;
change those through the command named, never by hand.

A path in any key (and in an env file, a flag, or the answer to a `path` recipe variable) may start
with `~`: a lone `~` or a leading `~/` is the home directory. `~user/...` is left as written.

## File Bookkeeping

- `$schema` (`string`): a JSON Schema the file points at, for an editor's completion. Sous ignores
  it. Point it at `sous.config.schema.json` in the installed package. A plugin's key the schema
  does not know may be flagged by the editor and still be valid; `sous config validate` decides.
- `version` (`1`): the config format version. A higher one stops every command with a message
  naming `sous upgrade`.
- `requires` (unset by default): what the project needs. `sous` is a range of Sous versions
  (plain npm meaning: `">=1.9.0"`, while a bare `"1.9.0"` is exactly that version); when the
  running sous is outside it, every command stops except `sous upgrade`, `sous doctor`,
  `sous --help` and `sous --version`. `plugins` maps npm Sous plugin names to ranges, checked by
  `sous build` and `sous update`. `--skip-sous-version-checks` and `--skip-plugin-checks` get past
  them for one run, with a warning.
- `name` (`string`): a display name for the project. Overrides with a `name` target match it, so
  an override file cannot set it.
- `overrides`: the overrides `$SOUS_HOME/global.config.jsonc` lists (`source`, `config`, `env`),
  added by sous on every build. Read it with `sous config get overrides` or `sous override list`;
  change the overrides in that file, never here.

## Variables

- `_vars` (`Record<string, string>`): config variables, used elsewhere as `${name}`. Values may
  refer to each other in any order. `compilation`, each target and each output may hold a `_vars`
  of their own, which see the ones above them and win over them.
- `_env` (`Record<string, string>`): config variables read from the environment, each name mapped
  to an environment variable: `"_env": { "apiToken": "API_TOKEN" }` makes `${apiToken}` hold
  `$API_TOKEN`. The value may come from the shell, `.sous/.env.local` or `.sous/.env`. An unset
  variable is a ConfigError naming the env files it can be set in. `_vars` win over `_env`.
- `_aliases` (`Record<string, string | string[]>`): names for directories that `@name/path`
  includes in templates resolve against; a list is tried in order. An alias may not start with
  `~` or `#`.
- `varMappings` (`Record<string, string>`): environment variable names bound to recipe variables.
  Written by `sous vars map` into `conf.d/520-var-mappings.jsonc`; see `commands.md` in this folder.

## Recipes and Repositories

- `repos`: the recipe repositories the project trusts, by short name, each with a `url` (and
  `provider` when the URL does not show the host). Two are built in and need no entry: `sous`
  (https://github.com/sous-io/sous, which publishes `core`) and `the-pantry`
  (https://github.com/sous-io/the-pantry, the official recipe repository).
  `repos: { "the-pantry": { enabled: false } }` switches the official one off; an entry holding
  only `enabled: false` needs no `url`. The `sous` repository cannot be switched off
  (`repos.sous.enabled: false` is an error); to stop using `core`, write
  `subscriptions: { core: { enabled: false } }`. The name `project` is reserved for the project's
  own recipes, so `repos.project` is an error. Change it with `sous repo add`, `sous repo trust` and
  `sous repo remove`, which write `conf.d/500-repos.jsonc`.
- `subscriptions`: what the project subscribes to, keyed by namespace or `namespace/recipe`. Each
  entry may hold `enabled`, `range`, `prerelease` and `alwaysPull`. Change it with
  `sous subscription add|remove|enable|disable`, which write `conf.d/510-subscriptions.jsonc`.
- `versions`: version settings (`alwaysPull`, `range`, `prerelease`) for a namespace or recipe the
  project does not subscribe to directly, such as one a subscribed recipe brings in. A subscription
  entry for the same key wins.
- `declinedRecommendations` (`string[]`): recipes and namespaces the project declined when a
  recipe recommended them, so sous does not offer them again. Sous adds one on a decline and
  removes it on a subscribe.
- `projectRecipes`: the project's own recipes, used live from its working tree.
  `projectRecipes.paths` (`string[] = [".sous/recipes/*"]`, folders or globs relative to the
  project root) says where they are; `[]` turns them off. `projectRecipes.exclude`
  (`string[] = []`) leaves some out by namespace, `namespace/recipe` key, glob or `/regex/`. See
  `project-recipes.md` in the docs folder.
- `recipes.skills`: where recipe skills go. Skills go to every skills directory an agent plugin
  adds (the built-in Claude Code plugin adds `.claude/skills`) and to every directory listed in
  `recipes.skills.outputs` (`${var}` allowed); with neither, the build skips the skills and says
  why. `recipes.skills.include` lists directories of the project's own skills, compiled the way a
  recipe's are.
- `recipes.memories`: `recipes.memories.first` and `recipes.memories.exclude` (globs over
  `namespace/recipe`, or `/regex/` strings) order and filter the recipe memories that memory
  targets take.
- `recipes.contents`, `recipes.handlers`, `recipes.namespaces`, `recipes.repository`,
  `recipes.requirements` (what each active recipe `requires`), `recipes.copies` (one entry per
  `copies` entry of every active recipe: the recipe, its folder, where its copied files are
  (`repository: { root, recipePath }`, absent with `unavailable` saying why when they are not on
  this machine) and the copy itself): filled in by sous from the active
  recipes' manifests and the project's own repository files. Read them with `sous config get`; do
  not write them.
- `store`: the machine-wide recipe store under the sous home. `maxBytes` (`1073741824`) is the size
  past which old entries are collected (`sous repo gc` collects on demand); `freshnessSeconds`
  (`300`) is how long a fetched repository index counts as fresh; `watchPollSeconds` (`300`) is how
  often watch mode checks upstream; `strategyMemorySeconds` (`604800`) is how long a way of reading
  a repository that worked (a token, or git) stays the one tried first.

### Version Settings

`alwaysPull` and `range` live on a repository entry, a subscription entry, or a `versions` entry;
`prerelease` on a subscription or `versions` entry only. Change and read them with
`sous set <setting> <ref...> <value>`, `sous unset <setting> <ref...>` and `sous get`, which say
where each value comes from, rather than by editing the config (see `commands.md` in this folder).
The most specific setting decides, and always-pull carries down to every recipe an always-pull
recipe brings in. In CI (`CI` set and not an "off" spelling) a build moves no pin because of
always-pull; only `sous update` or `sous build --update` moves pins there. `sous build --latest`
reads every index upstream before building; `sous build --update` runs the update (with its
`--yes`, `--answer` and recommendation flags) and then builds, and `sous update` always builds
afterwards unless `--no-build`. See "Version settings" in `repositories-consuming.md` in the docs
folder.

## What a Build Writes

- `compilation`: what to compile. `targets` lists the files to compile, each with exactly one of
  `entryPoint`, `entryGlob` or `content`, and its `outputs`; a target's `verbatim` (`false`) set to
  `true` writes each source byte for byte (never rendered, never read for include lines, `.tpl.`
  kept in the output name), which sous sets itself for a recipe's `verbatim: true` copied files;
  `varOverrides` sets variables for
  every output whose path matches a glob or `/regex/`, outputs a plugin or recipe added included;
  `includeSourceComments` (`false`) marks outputs with their source; `overwriteUntracked` (`true`)
  lets a build take over an output file sous did not write, after copying it to
  `<sousDir>/backups/`; `stateFile` (`"${sousDir}/sous.state.json"`) records what sous wrote.
  `files` and `listing` are filled in by sous. A target in `compilation.targets` wins over a
  plugin's or a recipe's target that would write the same file. A project that compiles its own
  memories file replaces the one the Claude Code plugin builds (`.claude/rules/SOUS-MEMORIES.md`,
  from `.sous/MEMORIES.tpl.md`; the config `sous init` writes compiles none), and a project skill
  compiled from `.sous/skills/` replaces a recipe skill of the same name (the build warns about the
  recipe's copy). See "Outputs and the files a build writes" in `configuration.md`.
- `editor`: edits to files sous does not own, such as a tool's settings file. `editor.edits` lists
  each file with its operations, assertions or silences; sous applies them after compiling, records
  them in `editor.historyFile` (default `<sousDir>/sous.edits.json`, gitignored) and undoes the ones
  no longer listed. Read `file-edits.md` in this folder before declaring an edit.
- `runtimeContext`: the runtime context file a target with `generateRuntimeContext: true` includes:
  the current git branch and, on a branch matching `branchPattern`, the task file named after it.
  Fields: `gitRoot`, `outputPath`, `taskFileRoot` (all required), `branchPattern`.
- `watch`: settings for `sous build --watch`. `paths` (`string[] = []`) adds files, directories or
  globs whose change triggers a full rebuild; `debounceMs` (`200`) is how long to wait for more
  changes before building; `pollSeconds` is how often to check upstream for newer recipes (`0`
  never; default `store.watchPollSeconds`).

## Agents and Front Ends

- `tools`: the coding agents sous builds for and starts, by id: `enabled` (whether it is on; unset,
  the tool's plugin decides: Claude Code on, Codex and Oh My Pi (`ohmypi`) off, a tool no plugin knows on), `command`,
  `args` (passed before the user's), `promptFile` (its text passed as the last argument) and
  `headless` (`command` and `args` for a run with no terminal; the prompt goes to standard input).
  A tool that is off gets no files. Change it with `sous tool` (`enable`, `disable`, `add-arg`,
  `remove-arg`, `set`), which writes `conf.d/540-tools.jsonc`.
- `launch`: the names `sous launch <name>` takes: `tool` (a key under `tools`), `args` (after the
  tool's), `command` and `promptFile` (replacing the tool's). Each tool that is on has one named
  after it. Change them with `sous launch-config`.
- `mcp`: which tools `sous mcp` serves. `mcp.include` keeps only the tools whose names match its
  globs; `mcp.exclude` (`[]`) leaves out the ones that match.
- `cli`: `cli.pick."<command words>": "<plugin>"` chooses which plugin's command runs when two
  plugins claim the same command words.

## Plugins and the Engine

- `plugins`: which Sous plugins (packages that extend sous itself) load, beyond the built-ins.
  `discover` (`"dependencies"`, the default, loads the plugins in the project's `package.json`
  dependencies; `"scan"` also looks through the package managers), `load` (more to load),
  `"<name>".enabled` (`false` never loads it, built-ins included; `sous plugin enable|disable
  <name>` writes it) and `options` (each plugin's own options, keyed by plugin name). Run
  `sous plugin show` to see which plugins loaded and what each added; `sous plugin install`
  installs one through the project's package manager.
- `services`: `services.replace."<name>": "<plugin>"` picks the winner when two plugins replace the
  same service (a named piece of sous's work, such as `git.runner`). Without a pick, sous stops with
  an error that names both plugins and the line to write; with one, it warns on every run that the
  other plugin may not work as expected.
- `intents`: `intents.replace."<intent>": "<plugin>"` does the same when two plugins add a command
  (an intent) of the same name.
- `budgets`: how long a step may take, in milliseconds, before sous reports it as slow. Keys are a
  timing category (`"intent"`, `"contributor"`) or `"<category>:<name>"` for one call
  (`"contributor:confd/530-team.js"`); `false` turns the report off. Slow steps are reported only at
  the debug level (`--debug`). `sous timings show` (with `--over-budget` and `--category`) and
  `--timings` on any command list the categories and each step's time and budget; the environment
  variable `SOUS_BUDGETS=off` turns every report off for one run.
- `limits`: when sous decides plugins are stuck in a loop and stops with an error naming what
  repeated. Whole numbers, each defaulting as shown: `configPasses` (`10`), `rebuildsChanging`
  (`10`), `rebuildsRepeating` (`5`), `runDepth` (`32`), `sameIntentDepth` (`2`), `eventDepth`
  (`5`). Raise one only when a plugin is known to need it.
