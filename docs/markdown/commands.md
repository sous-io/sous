# Command Reference

What each `sous` command is for, the flags you will reach for most, and an example. This page does not list
every flag: the full, current list for any command is in your terminal, with `sous <command> --help` or
`sous help <command>`.

Plugins can add commands of their own. They appear in `sous --help` beside the built-in ones, and every command
is also a tool that `sous mcp` offers an agent.

## Which commands download recipe files

A command that reads the files of the recipes a project subscribes to downloads the ones this machine
does not have yet. Every other command works from the recipe files already stored on the machine and
says nothing about the rest, so a fresh clone without credentials can still run it.

These commands download missing recipe files:

- `build`, `compile`, `prune`, `clear`, `launch` and `mcp`
- `subscription add` and `update`
- `vars ask`, `vars list`, `vars show` and `vars map`
- `set` and `unset`
- `config show`, `config get` and `config validate`
- `plugin show`, `doctor`, `namespace list` and `namespace show`
- a command a plugin adds, when the plugin says it reads recipe files, or when sous cannot tell
  which command the line runs before the config is built (as with a command a recipe's plugin adds)

The rest, such as `repo list`, `subscription list` and `help`, never download. When one of them goes
on to do work that reads recipe files (`subscription disable` runs a build), sous downloads what is
missing first.

## Flags that locate the configuration

Every command that works on a project takes `-c, --config <path>` (also `--sous-config`), `--sous-dir <path>`
and `--sous-confd <path>`. They point sous at a config file, a `.sous/` directory or a `conf.d/` directory
instead of the one walk-up discovery would find. The environment variables `SOUS_CONFIG`, `SOUS_DIR` and
`SOUS_CONFD` do the same; a flag beats its variable. See [Discovery and location flags](config-discovery.md).

?> `repo init`, `repo release` and `repo submit` take none of these. They work on a recipe repository, which
they find by its `sous.repo.yaml`, not through a project's config. (A recipe repository is also a sous project,
with a `.sous/` of its own, but these commands do not locate the repository through it.) `repo submit` may also be run from a project, which it
finds by walking up from the working directory.

## Override flags

The commands that change config or answers take four flags that say who the change is for; pass at most
one. Each command's help names its default. See [Overrides](config-overrides.md#writing-overrides-from-the-command-line).

- `--for-everyone`: the project's committed config (`.sous/conf.d/`, `.sous/.env`).
- `--for-me`: an override on this machine for this project, in every checkout and worktree
  (`$SOUS_HOME/overrides/projects/<name>/`).
- `--for-me-everywhere`: an override on this machine for every project (`$SOUS_HOME/overrides/everywhere/`).
- `--for-this-checkout`: an override on this machine for this checkout alone
  (`$SOUS_HOME/overrides/paths/<project folder>/`).

`tool` commands default to `--for-me`; `plugin enable|disable`, `config set`, `set`, `unset`, `repo add|remove|trust`
and `subscription add|remove|enable|disable` default to `--for-everyone`; `vars ask` stores a shared variable's
answer `--for-everyone` and a local one's or a secret's `--for-me`. `launch-config` commands take none.

## Flags that answer questions

- `-y, --yes` answers yes to every confirmation the command would ask, and runs any
  [waiting migrations](#sous-migrate) without asking, taking each question's default. Every command takes it, except that `sous build` takes it only with `--update`
  and refuses it otherwise.
  `-f`, `--force` and, on the commands that trust a repository, `--trust` are the same flag. It does not accept a
  recipe's [recommendations](repositories-consuming.md#recommended-recipes); `--accept-recommendations` does.
- `--accept-recommendations` and `--decline-recommendations`, on `subscription add` and `update`, subscribe to
  or decline every recipe a subscribed recipe recommends, without asking. Without a terminal and without
  either, a recommendation stays pending and the output lists it; the command does not fail.
- `--skip-failed-migrations` skips a waiting migration that fails, or asks a question nothing answers, and runs
  the command anyway. The skipped migration is not recorded as run: the next command tries it again. Every
  command takes it.
- `--non-interactive` never asks anything. A run that would have asked fails instead, naming the question and
  the flag that would have answered it.
- `--dry-run` prints what the command would do, and writes nothing: no cache, lockfile, config, store or
  output file. It reads upstream exactly when the real run would, so it shows what the real run would find.
  What it has to download to read (a recipe's dependencies or questions, when its repository's index does
  not record them) goes to a temporary directory that is removed when the command ends, even when it fails.
  A repository the project does not trust yet is never read, and the output says which one was not read. A
  dry run asks nothing either, except `sous vars ask --dry-run`, which asks its questions in a terminal to
  show what each answer would write.

Sous asks a question only when it can. Piping output, redirecting it to a file and running in CI therefore do
what `--non-interactive` does; see [When sous cannot ask](repositories-consuming.md#when-sous-cannot-ask).

?> `sous repo init --force` used to overwrite a repository that already existed. It is now the same flag as
`--yes`, as on every other command, and `sous repo init` never replaces a file unless `--overwrite` is given.

## Flags that control output

- `--log-level <level>` shows messages at that level and above (`debug` through `emergency`); `--debug`, or its
  second name `--verbose`, is the same as `--log-level debug`.
- `--timings` prints how long each step of the run took.
- `--json`, on the commands that print a listing or a report, prints it as JSON instead.

A table fits the terminal's width, and steps aside its least important columns when the window is too narrow.
Sent to a pipe or a file, a table keeps every column and follows the `COLUMNS` environment variable when it is
set; when it is not, the table is laid out 2,000 characters wide, so each row stays on one line for `grep`:

```bash
sous recipe list | grep workflow
COLUMNS=120 sous vars list > vars.txt
```

Sous reports, at the `debug` level, when a step takes longer than its time budget, so the report shows only
with `--debug` or `--log-level debug`. It goes to standard error, so it never mixes with `--json` output. Time
spent waiting for you to answer a question does not count. The `budgets` config key changes a budget, and
`false` turns its report off.

`sous --version` prints the version (`v1.2.3`); add `--verbose` for where it is installed, the platform and
the Node build. `sous --help` and `sous --version` run even when the project's config cannot be built (a
broken file, or a project that needs a newer sous); they print the problem first, then what they would
print anyway.

## Flags that skip requirement checks

A project and its recipes can state the Sous version and the Sous plugins they need (`requires`; see
[The config file](configuration.md#requires-what-the-project-needs) and
[Repository File Formats](repositories-file-formats.md#sousrecipeyaml-the-recipe-manifest)). A requirement
that is not met stops the command, and its message lists the ways past it. Two flags get past them for one
run; every command takes them:

- `--skip-sous-version-checks`, or the environment variable `SOUS_SKIP_SOUS_VERSION_CHECKS`, skips every
  check of the Sous version: the project config's `requires.sous` and every recipe's.
- `--skip-plugin-checks`, or the environment variable `SOUS_SKIP_PLUGIN_CHECKS`, skips every check of
  `requires.plugins`.

The environment variable is on when it is set to anything but an empty value or one of the "no" spellings of
a [yes-or-no value](#yes-or-no-values). Whenever a switch is on, the command prints one fixed warning, whether or not anything
was unmet:

```text
Warning: --skip-sous-version-checks is on. Sous is not checking whether this version of Sous meets the project's or its recipes' requirements, which can produce wrong output or damage the project's Sous files.
Warning: --skip-plugin-checks is on. Sous is not checking whether the Sous plugins that recipes require are installed, so parts of those recipes may fail or be left out.
```

No flag gets past a file in a newer format version, or a recipe version whose manifest this sous cannot
read: sous cannot read those safely at all (see
[Content sous does not know](repositories-file-formats.md#content-sous-does-not-know)).

## Flags that browse

The commands that show published versions (`recipe list` and `show`, `namespace list` and `show`, `repo list`,
`search` and `subscription list`) read each repository's index the way a build does: the cached copy while it
is younger than the freshness window (`store.freshnessSeconds`, five minutes by default), and otherwise a fresh
read from upstream, written to the cache before they answer. A recipe released a few minutes ago therefore
shows up without any flag. A repository that cannot be reached is shown from the cache and named as not
checked. Two flags change that, and they combine:

- `--latest` (also `--remote`) reads each repository's index from upstream now, however recently it was read,
  and writes it to the cache.
- `--installed` shows only what this project has installed, at the version its lockfile pins. On its own it
  never goes upstream, so it works offline.

`sous recipe list --installed --latest` shows each installed recipe beside upstream's newest version: the
out-of-date view.

## Yes-or-no values

Everywhere sous reads a yes-or-no value from text, it accepts the same spellings, in any case and with spaces
around them ignored:

| Means yes | Means no |
|---|---|
| `true`, `t` | `false`, `f` |
| `yes`, `y` | `no`, `n` |
| `on` | `off` |
| `1` | `0` |
| `enable`, `enabled` | `disable`, `disabled` |

That covers:

- a yes-or-no flag given a value: `--dry-run=yes` is `--dry-run`, and `--yes=off` is the same as leaving `--yes`
  out. A value that is none of the spellings is an error naming the flag and the spellings.
- the answer to a `[Y/n]` question, and to a recipe variable of type `boolean`;
- `--answer <name>=<value>` for a yes-or-no question of [`sous migrate`](#sous-migrate);
- the environment variables `CI`, `SOUS_DEBUG`, `SOUS_NO_DELEGATE` and `FORCE_COLOR`, when set and not empty. A
  value that is none of the spellings means yes, so `CI=github` is a CI run and `CI=off` is not. `FORCE_COLOR`
  also takes the color levels `2` and `3`, which mean yes; when it is unset, `NO_COLOR` set to anything turns
  color off, and otherwise a terminal gets color and a pipe or a file does not.

## Spellings

Every topic answers to both spellings of its name (`repo` and `repos`, `subscription` and `subscriptions`, and
so on), and `sous search`, `sous subscribe` and `sous unsubscribe` are one-word forms of `repo search`,
`subscription add` and `subscription remove`.

Some topics and commands also have a short form. A topic's short form reaches every command under it, and the
short forms combine: `sous ns ls` is `sous namespace list`.

| Short form | Stands for | Example |
|---|---|---|
| `ns` | `namespace` | `sous ns show core` |
| `sub` | `subscription` | `sous sub add workflow/task-files` |
| `rc` | `recipe` | `sous rc show omakase/house` |
| `cfg` | `config` | `sous cfg get compilation` |
| `ls` | `list`, in `namespace`, `recipe`, `repo`, `subscription` and `vars` | `sous repo ls` |
| `rm` | `remove`, in `repo` and `subscription` | `sous sub rm workflow/task-files` |

Every command's `--help` lists the other spellings it answers to, under ALIASES.

## Top-level commands

### `sous init [DIRECTORY]`

Sets a project up for sous: it imports the project's existing agent files into a new `.sous/` directory, offers
the git hooks, then runs the first build. Sous owns all of a project's agent configuration from then on. What a
build writes (the memories file, such as `.claude/rules/SOUS-MEMORIES.md` for Claude Code, and `.claude/skills/`)
is build output, so edit the sources under `.sous/` and run `sous build` after cloning.

It writes:

- `.sous/sous.config.jsonc`, the primary config: JSON with comments that explain each block, and a `$schema`
  pointing at the config schema published with the running version, so an editor completes and checks it. Its
  one target compiles the project's own skills; it compiles no `AGENTS.md` or `CLAUDE.md`. A project may still
  write a `sous.config.js` by hand instead.
- `.sous/MEMORIES.tpl.md`, the source of the memories file each coding-tool plugin compiles. It holds the two
  default lines under a comment saying what each includes:

  ```markdown
  @memories/**/*.md
  @#memories/**/*.md
  ```

  The first includes the project's own memories, every markdown file under `.sous/memories/`; the second, every
  memory the subscribed recipes publish. Removing a line removes that part, and moving a line changes the order.
- `.sous/memories/project.tpl.md`, a starter memory with generic text to replace ("Describe the project here: what
  it is, how it is built, and how it is tested."), when there was nothing to import. In a recipe repository (one
  with a `sous.repo.yaml`) it says instead that the repository is a Sous Repo, and names the core skills.
- `.sous/.env`, `.sous/.env.local.example`, and the sous block in `.sous/.gitignore` (which ignores, among
  others, `backups/`).
- `.sous/sous.lock.json` with `migratedVersion` set to the running version, so a new project has no migrations
  pending.
- Once, a sous block in the project's own `.gitignore`, listing what the builds write outside `.sous/`:

  ```text
  # >>> sous managed (do not edit between these markers)
  /.claude/rules/SOUS-MEMORIES.md
  /.claude/skills/
  /.claude/agents/
  /AGENTS.override.md
  # <<< sous managed
  ```

  No build keeps this block current. A project that commits its own skills or agents removes that line.

A project with a `package.json` also gains `@sous-io/sous` as a devDependency at the running version.

What init imports, before the first build:

- **The instructions.** A root `CLAUDE.md` or `AGENTS.md` is copied to `.sous/memories/imported/` as plain `.md`,
  so Liquid never touches it. A file that is a symlink to the other, holds the same text, or only points at the
  other (at most 3 non-blank lines and 400 characters, naming the other file) is skipped. No build writes the
  root files any more, so both are then backed up and removed, imported or skipped: a coding tool that read
  them beside the memories file would read the same instructions twice.
- **The files they include.** A line holding only `@path.md` includes that file, and init follows those lines
  through every included file. Each file is moved (the default), copied, or left where it is. A moved or copied
  file goes to `.sous/includes/<its path from the project root>`, outside `memories/`, so it appears only where
  its include line is. A README, and a file outside the project, always stay where they are; a file included by
  a file that stays is copied rather than moved. Every `@` reference in a copied file is rewritten to work from
  its new place, and an include that names a missing file becomes an HTML comment, with a warning.
- **The skills.** Every folder in `.claude/skills/` moves to `.sous/skills/`. The config always has a target
  that compiles `.sous/skills/` into `.claude/skills/`, and init writes `SKILLS_ROOT=.sous/skills` into
  `.sous/.env`, so a skill the `create-skill` skill writes later is compiled too. Until the folder exists the
  target compiles nothing, without a warning. A project skill with the same name as a recipe skill wins, and
  the build warns that the recipe's copy was not written.

Everything init moves is backed up first, to `.sous/backups/<YYYY-MM-DD>/<HHMM-SS>/<path>`, which git ignores.
Git stops tracking the root `CLAUDE.md`, `AGENTS.md` and each moved skill folder (`git rm -r --cached`).
`.claude/agents/`, `.claude/commands/` and `.claude/settings.json` are left alone.

What happens to the included files is one question, asked once after init lists them: move them, copy them,
leave them, or choose for each file. `--move-includes`, `--copy-includes` and `--leave-includes` answer it ahead
of time, one at a time, and `--yes` accepts the default, move. A run with no terminal and none of these flags
fails, naming them. `--dry-run` plans with the default and asks nothing.

In a project with a `.git` folder, init asks whether to install the git hooks, the worktree script and the
Claude Code settings that set up each new checkout, which [`sous init hooks`](#sous-init-hooks-directory)
describes. `--hooks` and `--no-hooks` answer, and `--yes` installs them. `--worktree-script` writes only
`scripts/init-new-worktree.mjs`, without hooks. `--no-pull-hooks` leaves out the hooks that run after a pull and a
rebase. A run with no terminal and none of `--hooks`, `--no-hooks` and `--yes` fails, naming them.

A project whose `.sous/` already holds a config is left untouched: plain `sous init` refuses there, naming
`--hooks` and `--worktree-script`. With either flag, init writes only those files and leaves `.sous/` alone (apart
from the `conf.d` layer `--hooks` adds). A file that already exists is kept and reported; `--overwrite` replaces
it, asking before each file, and `--overwrite --yes` replaces them all without asking. `--overwrite` with no
terminal and without `--yes` fails, naming `--yes`. `--no-build` skips the first build.

```bash
sous init
sous init --name "My Project"
sous init --copy-includes
sous init --no-hooks
sous init --hooks
sous init --worktree-script --overwrite
sous init --dry-run
```

### `sous init hooks [DIRECTORY]`

Sets a project up so that every new checkout of it gets its dependencies and Sous's output, with nothing to
remember. Sous's output is git-ignored, so a new worktree or a fresh clone starts without it. `sous init hooks`
writes these files once; after that they belong to the project, and sous never changes them again:

- **`scripts/init-new-worktree.mjs`**, which does the work and decides what is needed. It copies the gitignored
  files listed at its top (by default `.sous/.env.local`) from the main checkout into a linked worktree (a copy,
  never a link, and never over a file the worktree has; the main checkout is never copied into), runs the
  package manager's install when the dependencies changed or `node_modules` is missing, and builds when the
  build's sources (`.sous/`, the package files) changed or the agent files are missing. It is generated for the
  project's package manager (npm, pnpm, Yarn or Bun, falling back to `corepack` when pnpm or Yarn is not on the
  PATH) and builds through a package script that runs `sous build` when the project has one, else through the
  package manager, else with `sous build` from the PATH. Run it by hand with `node scripts/init-new-worktree.mjs`.
- **A hook per event** in the tracked `.githooks/` folder: `post-checkout` (a branch checkout, a new worktree, a
  clone's first checkout), `post-merge` (a merge, which includes a pull) and `post-rewrite` (a rebase).
  `--no-pull-hooks` leaves out the last two. Each hook only finds Node (on the PATH, where Volta, asdf and mise
  put their shims, else through nvm's `nvm.sh`) and runs the script; when Node cannot be found, it prints one
  line and exits 0. A hook never stops git.
- **`core.hooksPath`**, set to `.githooks` in this clone, so git runs those hooks. When the project already points
  git at a folder of its own (its own Husky, lefthook), the hooks go into that folder instead and the setting is
  left as it is. A setting that names a folder outside the project (a machine-wide hooks folder) is replaced in
  this clone.
- **The package script** the manager runs after an install (`prepare` for npm, pnpm and Bun, `postinstall` for
  Yarn) gains `node scripts/init-new-worktree.mjs after-install`, after what it already runs. A clone's settings
  do not travel with it, so this is how a fresh clone gets the hooks: its first install points git at
  `.githooks/` and builds. With `CI` set, and while a package is packed or published, the call only points git at
  the hooks.
- **`.sous/conf.d/300-worktree-setup.jsonc`**, which declares two [edits](editing-files.md) to Claude Code's
  `.claude/settings.json` that every build applies: a `SessionStart` hook that runs the script when a session
  starts in a checkout whose agent files are missing, and `~/worktrees` in `permissions.additionalDirectories`.
  Claude Code waits for a `SessionStart` hook before the session begins, so the script builds in the background
  and tells the agent where its log is; the session itself starts without the project's instructions.

```text
git worktree add / checkout / pull / rebase  -> .githooks/<hook>       -> node scripts/init-new-worktree.mjs <hook> ...
pnpm install in a fresh clone                -> the "prepare" script   -> node scripts/init-new-worktree.mjs after-install
a Claude Code session starts                 -> the SessionStart hook  -> node .../init-new-worktree.mjs session-start
```

The hook `.githooks/post-checkout`:

```sh
#!/bin/sh
[ -f scripts/init-new-worktree.mjs ] || exit 0

# Find Node: on the PATH (Volta, asdf and mise put their shims there), else through nvm.
if ! command -v node >/dev/null 2>&1 && [ -s "${NVM_DIR:-$HOME/.nvm}/nvm.sh" ]; then
  . "${NVM_DIR:-$HOME/.nvm}/nvm.sh" >/dev/null 2>&1
fi

if command -v node >/dev/null 2>&1; then
  node scripts/init-new-worktree.mjs post-checkout "$@" || true
else
  echo "Node was not found, so this checkout was not set up. Run 'node scripts/init-new-worktree.mjs' once Node is on the PATH." >&2
fi

exit 0
```

A file that already exists is kept and reported, and nothing in it changes. `--overwrite` replaces it, asking
before each file; `--overwrite --yes` replaces every one without asking, and `--overwrite` with no terminal and
without `--yes` fails, naming `--yes`. A project set up by an older sous, whose hooks run through Husky, keeps
working as it is; `--overwrite` replaces its `.husky/` hooks with ones that run the script. `--dry-run` shows the
files and changes nothing. `--install` and `--no-install` are still accepted, and do nothing: the hooks are on as
soon as they are written.

Only a project whose `.sous/` is at the top of its git repository is supported, since the hooks, the install and
the build all run there. Anywhere else (a project in a folder of a monorepo, say) the command stops and says why.

Where the hooks do not reach:

- **A cloud session**, or any environment that clones the repository and installs with `CI` set: the clone's
  first install points git at the hooks but does not build. Build in the environment's own setup
  (`sous build`), or rely on the Claude Code `SessionStart` hook where the session reads `.claude/settings.json`.
- **A tool that creates a worktree without checking files out** (`git worktree add --no-checkout`): git runs no
  `post-checkout`. The Claude Code `SessionStart` hook still builds when a session starts there.
- **A fresh clone before its first install**: git's settings are not cloned, so the hooks are off until
  `npm install` (or the project's own manager) runs, or `git config core.hooksPath .githooks` is set by hand.
  Without a `package.json` there is no install, so that setting is the one manual step; `sous doctor` reports it.
- **A developer using Sous privately in a project that does not**: the hooks, the script and the package script
  are committed changes.

```bash
sous init hooks
sous init hooks --no-pull-hooks
sous init hooks --overwrite
sous init hooks --overwrite --yes
sous init hooks --dry-run
```

### `sous build`

Compiles the project's outputs, then removes the ones the config no longer produces. It is the command you want
almost always. `-w, --watch` rebuilds on every change to a source file, a config file, a linked checkout or
anything under the project's own recipe paths, and reloads the config when a file is added to or removed from a glob target's folder;
`--rebuild` ignores cached hashes and reprocesses everything; `--strict` makes compile warnings fail the build.

Before it compiles, a build prepares the project's recipes: it pins any new subscription, restores whatever this
machine's recipe store is missing, and lists each recipe that has a newer version within its range (it moves no
pin; see [Moving to newer versions](repositories-consuming.md#moving-to-newer-versions)). When it pins a version,
it takes the newest one in range that this sous can use, and warns about each newer one it held back; a pinned
version this sous cannot use stops the build before it writes anything (see
[When a recipe needs a newer sous](repositories-consuming.md#when-a-recipe-needs-a-newer-sous)). It warns about each
recipe it builds that its repository retired, naming the replacements; in a terminal it offers to subscribe to
each replacement of a recipe the project subscribes to by name, then to remove the old subscription (see
[Retired recipes](repositories-consuming.md#retired-recipes)). The other commands
that build (`init`, `launch`, `prune`, `subscription add` and the like) run this same build.

A build also uses the project's own recipes, read from the working tree as they are now (see
[Your project's own recipes](project-recipes.md)), and pins what they need from other repositories. When
one has the same key as a subscribed recipe, the subscribed one is not built, and every build says so
(unless the subscribed one is `core`):

```text
Skipped the subscribed the-pantry:tooling/linting: this project's own recipe project:tooling/linting is used instead.
```

A build compiles only the recipes whose subscriptions are switched on on this machine. Each one it skips gets a
line saying why:

```text
$ sous build
Skipped tool-usage/automated-browser-tasks: its subscription is switched off (conf.d/610-mac.jsonc).
Pruned 4 outputs it had written.
```

A build opens with its Command Variables (the project, its config file and the flags that change the run) and
then prints a block for each file it wrote, removed or could not write. A file that was already up to date gets
no block unless you pass `--debug`, which shows every unchanged file too, with its size in tokens. Every build
ends with one line counting the files, before `Done.`:

```text
$ sous build
$ Command Variables:
    Project: my-project
    Config : /home/me/my-project/.sous/sous.config.jsonc

  ▷ SKILL.tpl.md
    Entry Point: /home/me/my-project/.sous/skills/review/SKILL.tpl.md
    ✓ /home/me/my-project/.claude/skills/review/SKILL.md (~2,905 tokens)

  Files: 1 written (1 updated), 14 unchanged.

Done.
```

With `--debug`, an unchanged file reads `⊘ /home/me/my-project/.claude/skills/plan/SKILL.md (unchanged, ~1,240
tokens)`. The count adds "removed" and "not written" only when there are some, and a dry run says what it
would do: `Files: 2 would be written (1 new, 1 updated), 13 unchanged.` `init` and `launch` print the same
blocks and the same line, since they run this build. All of it goes to standard error; with `--json`, standard
output holds the build's result as data.

A compile error (a missing or circular include, a template that fails to render, a file sous cannot read) fails
the build, but only after every target is compiled and every error listed. An output whose target had an error is
not written, so the copy from the last good build stays in place. A build also warns about every recipe memory
that no output includes; see [Recipe memories](repositories-consuming.md#recipe-memories).

After preparing the recipes, one build runs these steps, in this order:

1. The `check` handlers of the recipes and plugins (see [Handlers](handlers.md)). An error from one stops the
   build here, before anything in the project is written, and the build ends with exit code 1. A warning is
   printed and the build goes on.
2. The `beforeBuild` handlers.
3. The compiler, then the prune of outputs the config no longer produces.
4. The declared edits to files sous does not own, and their assertions (see
   [Editing files Sous does not own](editing-files.md)). An assertion at level error that fails leaves that one
   file unwritten; every other file is written, and the build ends with exit code 1.
5. The `afterBuild` handlers.

A compile error skips steps 4 and 5. Three flags let a build finish in spite of failures. Each failure is still
printed, as a warning, and the build ends as successful. There is no setting that makes this permanent: it is a
choice made on each run.

| Flag | What it lets through |
| --- | --- |
| `--ignore-failed-checks` | An error a `check` handler reports |
| `--ignore-failed-assertions` | A failed assertion at level error; the file is then written |
| `--keep-going` | Both |

`--dry-run` checks upstream as a real build does, so it lists the pins always-pull would move and the newer
versions published; it runs the `check` handlers (they only report), works out every edit and checks every assertion, and
writes nothing; it runs no `beforeBuild` or `afterBuild` handler, since those act. Watch mode runs every step on
each rebuild, with the flags it was started with. `sous prune` runs none of the handlers and no edits. The other
commands that build (`init`, `launch`, `subscription add` and the like) run the same steps without these flags,
so a failed check stops them too; run `sous build --ignore-failed-checks` first when that is what you want.

Two flags decide how current the recipes are before the build:

- `--latest` reads every trusted repository's index from upstream first, however recently it was read, and
  caches it, so the newer versions the build lists and the pins always-pull moves are current. Without it, a
  build reads upstream only once the cached index is older than `store.freshnessSeconds` (five minutes).
- `--update` runs `sous update` first, then builds: the same update (which moves a pinned version this sous
  cannot use up to a newer one it can, when one is published), with the same questions, so it takes
  `--yes`, `--answer`, `--answers-file`, `--accept-recommendations`, `--decline-recommendations` and
  `--accept-first`. It implies `--latest`. Those flags without `--update` are an error.

`--dry-run` applies to both: the update prints its plan, the build shows what it would write, and nothing is
written.

In continuous integration (the `CI` environment variable set, as described under
[Yes-or-no values](#yes-or-no-values)), always-pull moves nothing: the build uses exactly the pins the
committed lockfile holds, and lists the versions always-pull would have moved, under "Not moved, because this
build runs in continuous integration". Only `sous update` and `sous build --update` move pins in CI.

```bash
sous build
sous build --watch
sous build --keep-going
sous build --latest
sous build --update --rebuild --yes
```

### `sous compile`, `sous prune`, `sous clear`

The pieces of a build, run on their own:

- `sous compile` compiles and prunes nothing. It does not prepare the recipes first.
- `sous prune` removes the outputs no longer in the config.
- `sous clear` deletes every file and directory sous has written for the project, after asking.

```bash
sous prune --dry-run
sous clear --force
```

### Backups before overwriting or removing

Sous never destroys content it did not produce. Before `build`, `compile`, `prune` or `clear` overwrites or
removes a file, it copies the file to a backup when sous did not write the file, or when sous wrote it but the
file was edited by hand since (its content no longer matches the hash the state file recorded). A file whose
content already matches what is about to be written needs no backup, and neither does an output that is still
exactly as sous wrote it.

Backups go to `.sous/backups/<YYYY-MM-DD>/<HHMM-SS>/`, followed by the file's path relative to the project root,
in local time. Every backup of one run shares one timestamp folder. A file outside the project goes under
`outside-project/` in that folder, followed by its absolute path without the leading slash, so
`/home/me/.claude/CLAUDE.md` is backed up to `.sous/backups/2026-11-15/0912-04/outside-project/home/me/.claude/CLAUDE.md`.
A backup is never overwritten: if one is already there, the new one gets `.1`, `.2` and so on after its name.

Each backup is listed in the command's output, just before the line that says the file was written or removed.
A dry run lists the backups it would make and writes nothing:

```text
  ↪ /work/app/CLAUDE.md (backed up to /work/app/.sous/backups/2026-11-15/0912-04/CLAUDE.md)
  ✓ /work/app/CLAUDE.md
  ↪ /work/app/notes.md (would back up to /work/app/.sous/backups/2026-11-15/0913-20/notes.md)
  − /work/app/notes.md (would remove)
```

The first two lines come from a build, the last two from `sous prune --dry-run`.

A build also puts an output edited by hand back to its compiled content, even when its source did not change,
so the edit is backed up rather than silently kept as if sous had written it. With
`compilation.overwriteUntracked: false`, a file sous did not write is left alone instead, so it needs no backup.
Sous never deletes backups; remove old ones from `.sous/backups/` yourself.

### `sous launch NAME...`

Builds the project, then starts a coding agent by the name of a launch config. A failed build starts nothing.
Every tool that is on has a launch config named after it, so `sous launch claude-code` starts Claude Code; a
project adds more with [`sous launch-config`](#launch-config). Claude Code is on by default; Codex and Oh My Pi are
off until the project turns them on ([Codex](codex.md), [Oh My Pi](ohmypi.md)); a tool written under `tools` in the config with a `command` is on
unless it says `enabled: false`. Before version 1.1.0 Claude Code's name was `claude`; `sous launch claude` is
not kept as an alias, and when nothing has that name the error suggests `sous launch claude-code`.
`--continuous` restarts the agent whenever it exits, and `--no-build` skips the build.

The agent gets its arguments in this order: the tool's `tools.<id>.args` (a plugin's defaults first, then
the project's), the launch config's `args`, the arguments on the command line, and last the content of the
prompt file. A launch config's `command` and `promptFile` replace the tool's.

Arguments `launch` does not recognize are passed to the agent. Put one that clashes with a sous flag after a
bare `--`:

```bash
sous launch claude-code --resume
sous launch claude-code -- -c
```

Launching a tool that is turned off is an error, with the command that turns it on:

```text
Error: Codex is turned off for this project, so it cannot be launched.
  Turn it on with: sous tool enable codex
```

### `sous search TEXT`

Searches the recipes every trusted repository publishes, by name or description. A result lists the recipes
it recommends. Also spelled `sous repo search`.

```bash
sous search task
```

### `sous update [REF]`

Moves the lockfile's pins to the newest versions their ranges allow that this sous can use, then rebuilds: every
subscription, or only the repository, namespace or recipe `REF` names. It never moves a pin down: a pinned
version this sous cannot use, with no newer one it can, stops the update and leaves the lockfile as it was. It reads every trusted repository's index from upstream first,
however recently it was read. It builds every time, also when no pin moved, unless `--no-build` is given, so
`sous update` and `sous build --update` do the same thing. Under each pin it moves, the plan says what the update changes:
the skills, memories and other files it adds, updates and removes, and its question and dependency changes, read
from the repository's index. `--dry-run` prints the plan and changes nothing. It asks before
it changes anything and before trusting a repository a newer version needs; `--yes` answers yes, and
`--answer <name>=<value>` or `--answers-file <path>` answer a new version's questions ahead of time. Every
recommendation the project has not answered yet is offered, whether a newer version brings it or an earlier run left
it pending, and the plan lists them; `--accept-recommendations` or `--decline-recommendations` answers them ahead of
time, and `--yes` does not.
`sous subscription update` and `sous recipe update` are other spellings of it. See
[Moving to newer versions](repositories-consuming.md#moving-to-newer-versions).

```bash
sous update --dry-run
sous update workflow/task-files --yes
sous update --no-build
```

### `sous set SETTING REFS...`, `sous unset SETTING [REFS...]`, `sous get WORDS...`

Change, clear and show a setting of a repository, a namespace or a recipe. The settings sous provides are
`always-pull`, `range` (also `max-version` and `version`), `prerelease` and `enabled`; a plugin may add more.
See [Version settings](repositories-consuming.md#version-settings) for what each does and which one decides.

- `set` takes the setting, the refs, then the value; several refs may come before the value, `--all` changes
  every subscription, and `range` also takes `<ref>@<range>`. A boolean accepts `true`/`false`, `yes`/`no`,
  `on`/`off`, `1`/`0`, `enable`/`disable` and their other common spellings; the words `default`, `inherit`,
  `null` and `unset` clear a setting. It writes the subscription or repository entry when one exists, and the
  `versions` entry otherwise, then resolves the lockfile again and builds. `--dry-run` shows what would change
  and writes nothing, `--no-build` skips the build, and `--yes` answers the question a range no published
  version satisfies asks. The [override flags](#override-flags) choose where it writes, `--for-everyone` by
  default: `sous set always-pull workflow on --for-me` writes the override for this project instead.
- `unset` clears a setting on the refs named, or on every subscription with `--all`; it takes the same flags.
- `get` shows the value in effect and where it comes from: `sous get <setting> <ref...>` for the refs named,
  `sous get <ref>` every setting of one ref, and `sous get <setting>` one setting for every recipe the lockfile
  pins.

```bash
sous set always-pull workflow on
sous set range communication/agent-conduct@^1.2.0
sous unset range communication/agent-conduct
sous get always-pull workflow/task-files
```

### `sous upgrade`

Upgrades sous itself: the global install, the project's own install, or both, each through the package manager
that installed it. It prints every plan and asks before each install. By default each install moves to the
newest version in its current major; `--major` goes past it and `--version <version|range|tag>` picks one, a
downgrade included. After the project's install moves to a newer version, the new copy runs the
[migrations](#sous-doctor) that version brings, then builds the project; `--answer <name>=<value>` answers a
migration's question ahead of time. See [Upgrading](README.md#upgrading).

`sous upgrade` and `sous doctor` still run when the project requires a newer sous (`requires.sous`), so the
way out of that state always works. `sous migrate` does not: a migration from an older sous, run on a project
built for a newer one, could undo a newer migration's change.

```bash
sous upgrade --dry-run
sous upgrade --version next
```

### `sous doctor`

Checks the project's health, runs the migrations a newer version of sous brought, and offers to fix each
problem it finds, asking before each fix. Its checks, in order:

1. The config loads.
2. The lockfile agrees with the subscriptions (fix: write the lockfile the subscriptions make, keeping every pin
   their ranges still allow). To know what each recipe depends on, sous reads its files, downloading into this
   machine's recipe store any it lacks, and says which it downloaded. A recipe it still cannot read is a
   problem with no fix, naming it: a lockfile written then would drop the pins of what it depends on.
3. Required recipe variables have answers (fix: ask them).
4. Every migration for this version of sous has run (fix: run them). This check runs even when the config does
   not load, since a migration may be what makes it load again (an option a newer sous removed). When it does,
   the config is read again in the same run: the first check shows as fixed, and the checks it had skipped run.
5. The project's git hooks are on in this clone (fix: point git at them, `git config core.hooksPath .githooks`).
   It reports only a project with hooks committed in `.githooks/` whose clone has `core.hooksPath` unset or
   pointing elsewhere: a clone does not copy git's settings, and the worktree script sets it on its first run.
   The fix never writes a hook file. A project without `.githooks/` gets no message.
6. The `check` handlers of the recipes and plugins report no errors. Their errors are a problem and their
   warnings a warning, one line each. No fix: what they report is yours to put right.
7. Every assertion on the files sous edits holds, checked without writing anything. A failed assertion at level
   error is a problem; one at level warn is a warning. No fix.
8. The files sous wrote are present and unchanged (fix: build).

Between checks 5 and 6, a check that every override entry sous wrote into `$SOUS_HOME/global.config.jsonc`
still applies to a project sous has written overrides for (fix: remove the entries that do not). A project
renamed or moved after `--for-me` wrote for it leaves its entry behind; see
[Overrides](config-overrides.md#writing-overrides-from-the-command-line). It is a warning, not a problem.

Plugins add checks of their own. `--dry-run` reports and changes nothing (a recipe it has to download to
read goes to a temporary directory removed when it ends, and it says so); `--yes` applies every fix without asking and takes the
default answer to each migration's question; `--answer <name>=<value>` answers one question, a migration's or a
recipe variable's; `--only <check>` runs one check. It ends with exit code 1 when a problem remains. Migrations
waiting for an answer nobody could give (no terminal, no `--yes`, no `--answer`) are listed by name, each with
its questions and the `--answer` that gives each one; a migration that asks nothing waits too, because
migrations run in order and none runs until every question is answered. They do not change the exit code, and
the last line says they wait: "Nothing failed, but 3 migrations are waiting for an answer."

A migration brings a project's files in line with a newer version of sous. Each runs once for the project: the
lockfile records the version of sous whose migrations the project last ran. Every other command runs the
waiting ones first; see [`sous migrate`](#sous-migrate).

```bash
sous doctor --dry-run
sous doctor --yes
```

### `sous migrate`

Runs the migrations a newer version of sous brought that this project has not run yet. Each migration's
questions are asked before any of them runs; `--answer <name>=<value>` answers one ahead of time, `--yes` takes
each question's default, and `--dry-run` lists what would run, with which answers, and changes nothing. A
yes-or-no question takes any [yes-or-no spelling](#yes-or-no-values) through `--answer`. Without
a terminal, a question nothing answers leaves every migration waiting: the command lists each question and the
`--answer` for it, and does not fail. `--skip-failed-migrations` stops without failing at a migration that fails
or cannot be answered: the migrations before it are recorded as run, and it and every one after it stay waiting,
so the next command tries them again. `sous migrations run`, its earlier name, still works.

Every other command runs the waiting migrations first, except `sous doctor` and `sous upgrade` (which run them
themselves), and `sous help`, `sous --version`, `sous completion`, `sous mcp` and `sous timings show`:

- With a terminal, it lists them and asks whether to run them, even when they ask nothing; their own questions
  follow. Answering no stops the command.
- Without a terminal, they run when nothing is left to ask. When a question is left, the command stops with
  "Sous was upgraded without running migrations, please run 'sous migrate' or 'sous doctor', first", with each
  question and its `--answer` under it.
- With `--yes`, they run without asking, each question taking its default. A question with no default stops the
  command, as above.
- A migration that fails stops the command. With `--skip-failed-migrations`, it and the migrations after it are
  left waiting, with a warning, and the command runs; the next command tries them again, by these same rules.

What ran, and what was skipped, goes to standard error, so `--json` output stays clean. A tool call through
`sous mcp` has no terminal, so it follows the rules for no terminal.

```bash
sous migrate --dry-run
sous migrate --answer claude-code.memories=keep
sous build --update --yes
sous build --skip-failed-migrations
```

### `sous mcp`

Starts an MCP server for the project, for any agent tool that speaks MCP. Its tools are the same commands the
CLI runs, so an agent can do through it anything you can at a terminal, and a question a command would ask is
asked through the agent tool instead. The server keeps serving the project it started in, even when the agent
changes directories. In an agent tool's MCP settings:

```json
{
    "mcpServers": {
        "sous": {
            "command": "npx",
            "args": ["sous", "mcp"]
        }
    }
}
```

### `sous plugin show`

Lists every plugin loaded for the project and what each one adds or replaces. Use it to find out which plugin
provides a command, a config key or an agent's targets.

```bash
sous plugin show
```

### `sous plugin enable NAME`, `sous plugin disable NAME`

Lets a plugin load in this project, or stops it from loading, by writing `plugins."<name>".enabled` to
`.sous/conf.d/540-tools.jsonc`, then builds. The [override flags](#override-flags) choose another place, with
`--for-everyone` the default: `--for-me` writes `540-tools.jsonc` in the override for this project instead. `NAME` is the plugin's package name, or its short name when one
loaded plugin has it (`codex` for `@sous-io/sous-plugin-codex`); the setting is stored under the full name.
`--no-build` skips the build and `--dry-run` shows the change and writes nothing. A file applied after
`540-tools.jsonc` that sets the same value still decides it, and the command warns naming that file.

```bash
sous plugin disable codex
sous plugin enable sous-plugin-diagrams --no-build
```

### `sous help [COMMAND]`

Prints the help for sous, or for one command or topic. It works from any directory, including one with no
config above it.

```bash
sous help repo add
```

## tool

Turns coding agents on or off and changes how `sous launch` starts them. Each command writes a
`540-tools.jsonc` key by key, so comments there survive, and `--dry-run` shows the change and writes nothing.
Where it writes is chosen by the [override flags](#override-flags), with `--for-me` the default: the override for
this project on this machine, so turning a tool on for yourself changes nothing the project commits.
`--for-everyone` writes the project's `.sous/conf.d/540-tools.jsonc`.

- `sous tool list` lists every tool sous knows (those a plugin knows, and those written under `tools`), whether
  it is on, and which file set that ("its default" when nothing did).
- `sous tool enable TOOL` and `sous tool disable TOOL` write `tools.<id>.enabled`, then build, so the tool's
  files appear or go; `--no-build` skips the build.
- `sous tool add-arg TOOL -- ARGS...` adds arguments the tool always starts with (`tools.<id>.args`), and
  `sous tool remove-arg TOOL -- ARGS...` removes them again: the first place they appear together, in order,
  among the arguments the command wrote.
- `sous tool set TOOL` sets `--command` and `--prompt-file`. A tool no plugin knows may be set up this way:
  `sous tool set aider --command aider` makes `sous launch aider` work.

```bash
sous tool enable codex
sous tool add-arg claude-code -- --model opus
sous tool disable claude-code --no-build
sous tool enable codex --for-everyone
```

## launch-config

Manages the launch configs under `launch` in the config: names `sous launch` takes, each starting a tool with
arguments, a command or a prompt file of its own. They write the project's config only, in
`.sous/conf.d/540-tools.jsonc`, and `--dry-run` shows the change and writes nothing.

- `sous launch-config list` lists every launch config, its tool (marked when the tool is off), its arguments and
  which file or plugin set it.
- `sous launch-config set NAME` creates one or changes it: `--tool` (needed for a new one), `--command` and
  `--prompt-file`.
- `sous launch-config add-arg NAME -- ARGS...` and `sous launch-config remove-arg NAME -- ARGS...` change its
  arguments.
- `sous launch-config remove NAME` removes one the project wrote. A tool's own launch config, which its plugin
  adds while the tool is on, stays until the tool is turned off.

```bash
sous launch-config set review --tool claude-code --prompt-file .sous/review.md
sous launch-config add-arg review -- --model opus
sous launch review
```

## config

Inspects the built configuration; see [Inspecting and validating](config-inspection.md).

- `sous config show` prints the built config as JSON, with config expressions evaluated: what sous will do on
  this machine. `--layers` shows each change in order and what made it.
- `sous config get PATH` prints one value by dot-path. `--layers` shows every file, recipe or plugin that
  changed it, each named in full, and each value as pretty-printed JSON, never cut short.
- `sous config validate` fails on every top-level key no plugin defines (which every other command only warns
  about), checks the config against its schema, then resolves every variable, which is what finds circular
  and undefined `${var}` references.
- `sous config set PATH [VALUE]` writes one value, key by key, so comments and formatting stay; the value is
  read as JSON when it is valid JSON, else as text, and `--unset` removes the key. It writes `sous.config.*`,
  or the file `--file` names (a `conf.d/` file name, or a path from the project root). The
  [override flags](#override-flags) choose another place, with `--for-everyone` the default: with one of the
  others it writes `conf.d/100-config.jsonc` in that override, or the file name `--file` gives there.
  `--dry-run` shows the change and writes nothing.

```bash
sous config show | jq .compilation
sous config get repos.the-pantry.url --layers
sous config set compilation.includeSourceComments false
sous config set compilation.includeSourceComments true --for-me
```

## override

Inspects the overrides `$SOUS_HOME/global.config.jsonc` lists: config and env files outside the project that
change its config; see [Overrides](config-overrides.md).

- `sous override list` lists the overrides that apply to the project, why each one matched (its folder, its main
  checkout or its name) and the files it loads. `--all` also lists those that do not apply, and why.

```bash
sous override list --all
```

## repo

Manages the recipe repositories the project trusts; see [Repositories](repositories.md) and
[Consuming recipes](repositories-consuming.md).

### `sous repo add URL`, `sous repo remove REPO`, `sous repo list`

- `repo add` trusts a repository and fetches its index, so its recipes are listable. `URL` is its address or a
  path on this machine; `--name` sets the short name refs use, and `--provider` names the host when the URL does
  not give it away (see the [provider reference](repositories-providers.md)).
- `repo remove` stops trusting a repository and removes everything it brought in, after listing what goes.
- `repo list` lists the trusted repositories, with each one's always-pull setting and range; `--verbose` adds
  the namespaces each publishes.
- `repo add`, `repo remove` and `repo trust` take the [override flags](#override-flags), `--for-everyone` by
  default; `--for-me` trusts a repository for yourself, in the override for this project.

```bash
sous repo add https://github.com/sous-io/the-pantry --name recipes
sous repo remove recipes --dry-run
```

### `sous repo gc`

Shrinks this machine's recipe store down to its size limit. It also removes the download folders
(`.sous-restore-*`) an interrupted build left in the store more than an hour ago. A version's copied files
(its `<version>+copies` entry) are kept whenever the version is.

```bash
sous repo gc --dry-run
```

### `sous repo link REPO [PATH]`, `sous repo unlink REPO`

`repo link` makes the project read a repository from a working copy instead of a published version, so you can
edit recipes in place; see [Edit a repository in place](repositories-authoring.md#edit-a-repository-in-place). A
name or URL alone clones the repository into `.sous/repos`; with a `PATH`, or a path alone, it links that
checkout. `--global` links it for every project on this machine, and `--branch`, `--create-branch` or
`--generate-branch` choose the branch to work on.

`repo unlink` goes back to the versions the lockfile pins and rebuilds. `--update` also moves the pins to the
newest versions their ranges allow that this sous can use, and `--remove` deletes a checkout sous cloned.

```bash
sous repo link the-pantry ~/Projects/the-pantry
sous repo link the-pantry --generate-branch --latest
sous repo unlink the-pantry --update
```

### `sous repo contribute REF`

Starts a change to a recipe repository, and finishes it with `--finish`, by running `repo link`, `repo submit`
and `repo unlink` for you. `REF` names a repository, or a namespace or recipe in it. Also spelled
`sous repo contrib`. See [Contributing a change](repositories-contributing.md).

```bash
sous repo contribute workflow/task-files
sous repo contribute workflow/task-files --finish --title "Clarify the resume steps" --body "The resume steps skipped the task file."
```

### `sous repo init [DIRECTORY]`

Creates a new recipe repository, then runs [`sous init`](#sous-init-directory) in the same directory, so the
repository is also a sous project whose memories file and `.claude/skills/` are build output. It
passes `--yes`, `--move-includes`, `--copy-includes`, `--leave-includes`, `--no-build` and `--dry-run` through to
init. A directory that already holds a sous config keeps it, and init is skipped with a note. `--host github`
writes `.github/workflows/sous-release.yml` and `--host gitlab` writes `.gitlab-ci.yml` (default: the host of
the `origin` remote, else `github`); on GitLab it warns that the release job needs the masked CI/CD variable
`SOUS_RELEASE_TOKEN`. See [Authoring a repository](repositories-authoring.md).

It never replaces a file that exists. A file such as `README.md`, `CONTRIBUTING.md`, `sous.repo.yaml` or the
workflow is left as it is and named in a note; `.gitignore` gains a block between sous's marker comments, and
its other lines stay. `--overwrite` replaces the existing files with the scaffold's. `--force` is the same flag
as `--yes`.

`--for-project` lets a project publish its own recipes: it writes only `sous.repo.yaml`, listing
`.sous/recipes/*`, and does not run init. Then it asks, one at a time, whether to add the CI workflow, an
example recipe in `.sous/recipes/example`, and a section about the project's recipes at the end of `README.md`.
`--workflow`, `--example` and `--readme` answer yes ahead of time, and `--no-workflow`, `--no-example` and
`--no-readme` answer no. Without a terminal, or with `--yes`, a question no switch answers adds nothing. Its
directory defaults to the project's root. `--in-sous-directory` writes `sous.repo.yaml` into `.sous/` instead of
the root, with either form.

```bash
sous repo init ./my-recipes --name team-recipes --namespace workflow
sous repo init --for-project --workflow --no-example --readme
```

### `sous repo release`

Publishes new versions of the repository's recipes: raises their versions, writes the published data where
`sous.repo.yaml` keeps it (embedded under `published:`, in an index file, or nowhere for `index: tags`), commits
what changed and tags each version. It plans first and asks once, and it needs a git commit identity
(`user.name` and `user.email`) in the repository. `--check` only validates, and `--ci` is the setting for a
merge job. A recipe the repository no longer lists keeps its published versions, marked retired, with any
replacements `sous.repo.yaml` names (see
[Retire or move a recipe](repositories-authoring.md#retire-or-move-a-recipe)). It warns about every recipe that
uses `recommends`, which needs sous 1.2.0 or later in every subscribing project (see
[Recommend other recipes](repositories-authoring.md#recommend-other-recipes)), and about every recipe that gives
a variable a `priority`, which only sous 1.4.0 or later reads, or `allowEmpty`, which only sous 1.5.0 or later
reads (see [Declare the variables a recipe needs](repositories-authoring.md#declare-the-variables-a-recipe-needs)).

A recipe whose manifest has [`copies`](repositories-authoring.md#copy-files-from-elsewhere-in-the-repository)
counts as changed when a file it copies changed, so an edit to a copied file needs a version raise; the release
records the copies in the published data and writes a `Sous-Copies-Hash:` line into the tag, and refuses to run
while a copied file has uncommitted changes. `--check` lists, on stdout, for each recipe with copies: the files
each copy ships (with their count, their total size and where each lands), every path where two files land,
every copied file no `contents` entry publishes, and a note when its `requires.sous` admits a Sous older than
1.8.0:

```text
The copy copies[0] of core/example ships 1 file (8 bytes) into skills/example/references:
- docs/guides/usage.md, landing at skills/example/references/guides/usage.md

core/example uses 'copies', and its requires.sous does not limit it to Sous 1.8.0 or later. Sous versions before 1.8.0 drop 'copies' and build this recipe without the copied files. If the recipe needs them, require Sous 1.8.0 in its manifest with requires: { sous: ">=1.8.0" }.
```

With `--json`, the same report is the result's `copies` field, left out when no recipe has copies: one entry per
recipe with `recipe`, `copies` (each with `index`, `destination`, `files` of `{ repoPath, path, size }`, `size`,
`unpublished` and `unpublishedFiles`), `collisions` and `requiresCopiesSupport`.

```json
"copies": [
  { "recipe": "core/example",
    "copies": [ { "index": 0, "destination": "skills/example/references",
      "files": [ { "repoPath": "docs/guides/usage.md", "path": "skills/example/references/guides/usage.md", "size": 8 },
                 { "repoPath": "docs/install.md", "path": "skills/example/references/install.md", "size": 10 } ],
      "size": 18, "unpublished": false, "unpublishedFiles": [] } ],
    "collisions": [], "requiresCopiesSupport": false } ]
```

`--create-manifest` creates `sous.repo.yaml` at the project root, listing the project's recipe paths, when there
is none, without asking. `--publish-dependencies` also publishes the project's own recipes that a published
recipe depends on, without asking. `--yes` answers neither question; see
[What a release writes for you](repositories-authoring.md#what-a-release-writes-for-you).

```bash
sous repo release --recipe workflow/task-files --bump minor --push
sous repo release --ci --push
sous repo release --create-manifest --publish-dependencies --yes
```

### `sous repo submit [REPO]`

Proposes a repository's changes to its maintainers and follows the proposal through: it opens one, updates it
when there is more to send, and reports where it stands. Run in a project, `REPO` names a linked repository.
`--status` only reports.

```bash
sous repo submit --title "Add a linting recipe" --body "Adds lint rules for shell scripts." --draft
```

## subscription

Manages which recipes the project subscribes to. `REF` is `namespace` or `namespace/recipe`, optionally with an
`@<range>` and a `repo:` prefix; see [Refs](repositories-file-formats.md#refs-how-anything-is-named).

- `subscription add` (or `sous subscribe`) subscribes, then builds so the recipe's files are on disk. Answer a
  recipe's questions ahead of time with `--answer <name>=<value>` or `--answers-file <path>`, and let it install
  the sous plugins it requires with `--install-plugins`. It checks everything before it writes anything: a
  repository it has to trust is trusted in memory only, every recipe it installs is downloaded, and the recipes'
  questions are asked (a question a default answers is not asked unless the variable's priority is `high`;
  without a terminal, a required question nothing answers fails it). Only then are the
  trust, the subscription, the lockfile and the answers written, so a failed subscription, a declined question
  or Ctrl-C leaves the project as it was. Without `@<range>` the subscription accepts any version,
  so an update may move it to a new major version; the plan shown before the question, and the result, name
  the range recorded. A recipe it installs may recommend others; each is offered, with its reason, and
  `--accept-recommendations` or `--decline-recommendations` answers every one ahead of time (see
  [Recommended recipes](repositories-consuming.md#recommended-recipes)). A declined one is recorded under
  `declinedRecommendations`, and adding it later with `subscription add` removes it from there.
  `--always-pull` makes builds install the newest version in range of the recipe and of everything it brings
  in; `sous set always-pull` changes it later.
- `subscription remove` (or `sous unsubscribe`) removes a subscription and everything only it brought in. The
  built-in `core` subscription is switched off instead, keeping its pin.
- `subscription update [REF]` is [`sous update`](#sous-update-ref).
- `subscription disable REF` and `subscription enable REF` switch a subscription off or back on in
  `conf.d/510-subscriptions.jsonc`, leaving the rest of that file as it is.
- `subscription list` lists the subscriptions, switched-off ones included, with the range and always-pull setting
  in effect, their pins and latest versions.
- `add`, `remove`, `enable` and `disable` take the [override flags](#override-flags), `--for-everyone` by
  default. With another one they write `510-subscriptions.jsonc` in that override, and a subscription only an
  override holds is pinned in the override lockfile, never in `.sous/sous.lock.json`.

```bash
sous subscribe workflow/task-files@^1.2.0 --answer apiUrl=https://api.example.com
sous subscription disable tool-usage/automated-browser-tasks
sous subscription add workflow/task-files --for-me
sous sub ls
```

## namespace and recipe

Browse what the trusted repositories publish (read as [Flags that browse](#flags-that-browse) says), and the project's own recipes, which are listed
under the reserved repository name `project` (see [Your project's own recipes](project-recipes.md)). For
those, `Latest` reads `working copy` and `Subscribed` reads `yes, its own`; a "Namespace from" column (in
`recipe show`, a field) says where each namespace was worked out from, and `recipe list` adds a note
explaining the repository `project`.

- `namespace list` lists every namespace and how much of it the project subscribes to.
- `namespace show REF` lists one namespace's recipes, with their latest and pinned versions.
- `recipe list` lists every recipe, across every namespace. A description takes at most three lines, the
  third ending in `...` when more is left out; `recipe show` prints it whole.
- `recipe show REF` describes one recipe completely: its versions, dependencies, recommendations, the questions it
  asks and where its files go, even before anything installs it.

```bash
sous namespace show sous:core
sous recipe show omakase/house
```

## lock

Inspects and repairs the project's lockfile, `.sous/sous.lock.json`, together with the override lockfile
that pins what only override files subscribe to (see [The lockfile](repositories.md#the-lockfile)).

- `lock show` prints what the lockfile pins, and why each recipe is there.
- `lock rebuild` recomputes the lockfile from scratch from the subscriptions, the project's own recipes and the
  cached indexes: the repair for a lockfile damaged by a hand edit or a bad merge. A recipe whose index does not record what it depends on
  is downloaded to read its manifest; when one cannot be, nothing is written and the command fails, naming it.
  `--dry-run` reads and downloads the same, into a temporary directory, and writes nothing.

```bash
sous lock rebuild --dry-run
```

## vars

Inspects the questions the project's recipes ask, and the answers they hold; see
[Recipe variables](repositories-variables.md). `sous vars` alone is `vars list`.

- `vars list` lists every variable, with where its value came from. A variable of one of the project's own
  recipes names it as "this project's own recipe (its working copy)" instead of a version and a repository.
- `vars show NAME` shows everything about one variable. `NAME` may also be an environment variable name that
  answers it.
- `vars ask [NAME]` asks the questions and stores the answers: a shared variable's in `.sous/.env`
  (`--for-everyone`), a local variable's or a secret's in the env override for this project on this machine
  (`--for-me`). One of the [override flags](#override-flags) sends every answer of the run to one place:
  `--for-everyone`, `--for-me`, `--for-me-everywhere`, or `--for-this-checkout` (`.sous/.env.local`). The older
  `--save-shared` and `--save-locally` still mean `--for-everyone` and `--for-this-checkout`. A secret or
  machine-specific variable headed for the committed `.env` is warned about and needs a yes (`--yes`).

```bash
sous vars show workflow/task-files.apiUrl
sous vars ask --namespace workflow
```

## Exit codes and errors

A command that succeeds exits `0`, a command line sous could not parse exits `2`, and every other failure exits
`1`. A broken config stops sous rather than producing output built on a guess.

A failure prints one error block that names the cause and the fix:

```term
$ sous subscription add workflow --non-interactive
  Error: Sous has to ask which 'workflow' you meant, and it is not running where it can ask.
    Why: the '--non-interactive' flag was passed.
    'workflow' matched 2 things:
      the-pantry:workflow (the whole namespace 'workflow' in the repository 'the-pantry')
      qa:workflow (the whole namespace 'workflow' in the repository 'qa')
    Answer it ahead of time: write the full reference (for example 'the-pantry:workflow'), or
      pass '--accept-first' to take the first candidate listed above.
```

Two environment variables change how any command runs:

- `SOUS_DEBUG=1` prints the stack trace under every failure, and announces every hand-off to a project's own
  install of sous.
- `SOUS_NO_DELEGATE=1` runs the copy of sous you invoked, even inside a project that installs its own; see
  [Installing](README.md#installing).

Either one set to `0`, `false`, `no`, `off` or another "no" spelling is off; see
[Yes-or-no values](#yes-or-no-values).

For what a repository error is telling you, see [Repositories troubleshooting](repositories-troubleshooting.md).
