# Building and Output

How sous writes the project's agent files, and the commands that write, remove or launch them, or turn the agents on and off. The
full, current flag list of any command is `sous <command> --help`; the installed sous's
`docs/markdown/commands.md` holds every detail (the `about-sous` skill says where the installed
docs are).

## `sous build`

The command to run almost always: after changing the config, a subscription, a memory, a skill or
any other source, and after a clone. One build:

1. Prepares the recipes: pins each new subscription in the lockfile, restores whatever this
   machine's recipe store is missing, and lists each recipe that has a newer version within its
   range (it moves no pin unless `--update` is given).
2. Runs the `check` handlers of the recipes and plugins. An error from one stops the build before
   anything is written.
3. Runs the `beforeBuild` handlers, compiles every target, then prunes the outputs the config no
   longer produces.
4. Applies the declared edits to files sous does not own (such as entries in
   `.claude/settings.json`) and checks their assertions. A failed assertion at level error leaves
   that one file unwritten and the build ends with exit code 1.
5. Runs the `afterBuild` handlers.

A compile error fails the build only after every target is compiled and every error listed; the
output of a failed target keeps its last good copy. The progress goes to standard error; with
`--json`, standard output holds the result as data.

The flags, by task:

- **See before writing.** `--dry-run` reads upstream as a real build would, runs the `check`
  handlers, works out every edit and assertion, and writes nothing.
- **Force a full rewrite.** `--rebuild` ignores the cached hashes and processes every output again;
  use it when an output looks stale although its source changed.
- **Run only half of it.** `--no-prune` skips removing outputs; `--no-compile` skips compiling, so
  the build only prunes.
- **Be strict.** `--strict` makes compile warnings fail the build.
- **Finish in spite of failures.** `--ignore-failed-checks` prints a `check` handler's error as a
  warning and builds anyway; `--ignore-failed-assertions` prints a failed assertion as a warning,
  writes the file, and ends the build as successful; `--keep-going` is both. Use them only when the
  user accepts the failure; each failure is still printed.
- **Read the newest recipe versions.** `--latest` reads every trusted repository's index upstream
  first, however recently it was read.
- **Move pins first.** `--update` runs `sous update` (each pin moves to the newest version its
  range allows), then builds; it implies `--latest`. Only with `--update`, these answer the
  update's questions: `--yes` (also `-y`, `--force`, `--trust`: yes to every confirmation, trusting
  new repositories, but recommendations stay pending), `--answer <name>=<value>` (a recipe
  question, repeatable), `--answers-file <file>` (answers in YAML, JSON, JSONC or `.env`),
  `--accept-recommendations` or `--decline-recommendations` (every recommended recipe), and
  `--accept-first` (take the first match when a ref matches several things). Any of them without
  `--update` is an error, so `sous build --yes` alone is refused; run waiting migrations with
  `sous migrate --yes` instead.
- **Rebuild on every change.** `-w, --watch` keeps running and rebuilds when a source, a config
  file, a linked checkout or a project recipe changes. An agent MUST NOT use it: an agent cannot
  stop a watcher. Build again instead.

In continuous integration (the `CI` environment variable set), a build moves no pin; only
`sous update` and `sous build --update` do.

```bash
sous build --dry-run
sous build --update --yes --decline-recommendations
sous build --rebuild --keep-going
```

## The Pieces of a Build

- `sous compile` compiles every target and does nothing else: no recipe preparation, no prune, no
  handlers, no declared edits. Takes `--dry-run`, `--rebuild`, `--strict` and `-w, --watch`.
- `sous prune` removes the outputs the config no longer produces, after preparing the recipes (so a
  recipe missing from the store is not pruned as if it were gone). It runs no handlers and no
  edits. Takes `--dry-run`.
- `sous clear` deletes every file and directory sous wrote for the project. It asks first;
  `-f, --force` (also `--yes`) answers ahead of time, and an agent MUST pass it, since it cannot
  answer. `--dry-run` lists what would be deleted. Run `sous build` to write everything again.

## Backups

Before `build`, `compile`, `prune` or `clear` overwrites or removes a file sous did not write, or one
edited by hand since sous wrote it, it copies the file to
`.sous/backups/<YYYY-MM-DD>/<HHMM-SS>/<path from the project root>` and lists the backup in its
output. A build also puts a hand-edited output back to its compiled content. Sous never deletes
backups. To recover a hand edit, copy it from the backup into the source the output names.

## `sous launch NAME...`

Builds the project, then starts a coding agent by the name of a launch config (`launch.<name>`). Every
tool that is on has one named after it: `claude-code` (on by default), `codex` and `ohmypi` (once the
project turns Codex or Oh My Pi on), and any tool under the `tools` config key with a `command`. A failed build starts
nothing. `--no-build` skips the build; `--continuous` restarts the agent whenever it exits.
Arguments `launch` does not know go to the agent; put one that clashes with a sous flag after a bare
`--`. The agent gets the tool's `args`, the launch config's `args`, the command line's, then the
prompt file's content; a launch config's `command` and `promptFile` replace the tool's. Launching a
tool that is off fails and names `sous tool enable <tool>`.

```bash
sous launch claude-code --continuous
sous launch claude-code -- -c
```

## `sous tool`, `sous launch-config`, `sous plugin enable|disable`

These write a `540-tools.jsonc`; each takes `--dry-run`. `tool` commands write the override for
this project on this machine by default (`--for-me`); `plugin enable|disable` write the project's
`.sous/conf.d/540-tools.jsonc` by default (`--for-everyone`). Both take `--for-everyone`, `--for-me`,
`--for-me-everywhere` and `--for-this-checkout`; `launch-config` commands write the project's file
only.

- `sous tool list`: every tool, whether it is on, and which file set that.
- `sous tool enable|disable <tool>`: turns a tool on or off (`tools.<id>.enabled`), then builds
  (`--no-build` skips it). A tool that is off gets no files and no launch config.
- `sous tool add-arg|remove-arg <tool> -- <args>`: the arguments it always starts with.
- `sous tool set <tool> --command <cmd> --prompt-file <path>`: also sets up a tool no plugin knows.
- `sous launch-config list | set <name> --tool <tool> | add-arg <name> -- <args> | remove-arg <name>
  -- <args> | remove <name>`: named launch configs, such as one tool with another model.
- `sous plugin enable|disable <name>`: whether a plugin loads (`plugins."<name>".enabled`), by its
  package name or short name (`codex`); then builds.

```bash
sous tool enable codex
sous launch-config set review --tool claude-code --prompt-file .sous/review.md
```
