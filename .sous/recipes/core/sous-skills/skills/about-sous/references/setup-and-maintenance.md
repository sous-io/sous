# Setting Up, Checking and Upgrading

The commands that set a project up for sous, keep it healthy and move it to newer versions. The
full, current flag list of any command is `sous <command> --help`; the installed sous's
`docs/markdown/commands.md` holds every detail.

Every question these commands ask has a flag that answers it. Without a terminal, a command that
would ask fails and names that flag; pass it and run again.

## `sous init [DIRECTORY]`

Sets a project up for sous, once. It imports the existing agent files into a new `.sous/`
directory (a root `CLAUDE.md` or `AGENTS.md` into `.sous/memories/imported/`, the files they include
into `.sous/includes/`, the skills in `.claude/skills/` into `.sous/skills/`), writes the config, the
memories source and the answers files, adds `@sous-io/sous` to a `package.json` as a
devDependency, offers the git hooks (below), then runs the first build. Everything it moves is
backed up to `.sous/backups/` first.

The flags, each answering one of its questions:

- `--move-includes` (the default), `--copy-includes` or `--leave-includes`: what happens to the files
  the existing `CLAUDE.md` or `AGENTS.md` include.
- `--hooks` or `--no-hooks`: whether to install the git hooks; `--no-pull-hooks` leaves out the
  hooks that run after a pull and a rebase.
- `-y, --yes` (also `--force`): the default to every question, including setting a project up inside
  another one that already has a config.
- `--name <name>`: the project's display name (defaults to the folder's name).
- `--no-build`: write the setup without the first build. `--dry-run`: list the files it would write.

On a project already set up, plain `sous init` refuses. `--hooks` or `--worktree-script` (only
`scripts/init-new-worktree.mjs`) then write just those files; `--overwrite` replaces ones that exist,
asking before each unless `--yes`.

## `sous init hooks [DIRECTORY]`

Makes every new checkout of the project (a worktree, a clone, a branch checkout, a pull, a rebase)
get its dependencies and its agent files with nobody running sous. It writes, once, files the
project then owns:

- `scripts/init-new-worktree.mjs`, which copies the gitignored files listed at its top from the main
  checkout into a new worktree, installs dependencies when they changed, and builds when the agent
  files are missing or their sources changed. Run it by hand with
  `node scripts/init-new-worktree.mjs`.
- git hooks (`post-checkout`, `post-merge`, `post-rewrite`) in `.githooks/`, with `core.hooksPath`
  set in this clone; when the project already points git at a hooks folder of its own (Husky,
  lefthook), the hooks go there instead.
- The package script the package manager runs after an install (`prepare`, or `postinstall` for
  Yarn) gains a call to the script, so a fresh clone's first install turns the hooks on and builds.
  With `CI` set it only turns the hooks on.
- `.sous/conf.d/300-worktree-setup.jsonc`, which makes every build add a `SessionStart` hook to
  `.claude/settings.json`: a Claude Code session that starts without the agent files builds them in
  the background and says where its log is. Read the memories file once the log says the checkout
  is ready.

Not covered: a cloud session or CI, `git worktree add --no-checkout`, a fresh clone before its first
install, and a project without the hooks. When the agent files are missing and nothing is building
them, run `node scripts/init-new-worktree.mjs`, or `sous build` in a project without the script.

Flags: `--no-pull-hooks`, `--overwrite` (replace files that exist, asking each time unless `--yes`),
`-y, --yes`, `--dry-run`.

## `sous doctor`

Checks the project's health and offers a fix for each problem found: the config loads, the
lockfile agrees with the subscriptions, required recipe variables are answered, every migration has
run, the git hooks are on in this clone, the `check` handlers report no errors, the assertions on
edited files hold, and the files sous wrote are present and unchanged. Plugins add checks of their
own. It ends with exit code 1 when a problem remains. Run it when something about the project seems
broken, or after an upgrade.

- `--dry-run` reports and changes nothing.
- `-y, --yes` (also `--force`) applies every fix and takes the default answer to each migration's
  question.
- `--answer <name>=<value>` answers one question ahead of time, a migration's or a recipe
  variable's; repeatable.
- `--only <id>` runs one check, repeatable, such as `--only outputs`. `sous doctor --json` shows
  each check's `id`; an id that matches no check runs nothing.

## `sous migrate`

Runs the migrations a newer sous brought that this project has not run: steps that bring the
project's files in line with that version. Nearly every command runs the waiting ones first; the
`about-sous` skill says what to do when one stops a command.

- `--dry-run` lists what would run, with which answers, and changes nothing.
- `--answer <name>=<value>` answers a migration's question; repeatable.
- `-y, --yes` (also `--force`) takes each question's default. Use it only when the user agrees to
  the defaults.
- `--skip-failed-migrations` stops without failing at a migration that fails or cannot be
  answered: the ones before it are recorded as run, and it and the ones after it run again next
  time.

It stops when the project requires a newer sous (`requires.sous`): a migration from an older sous
could undo what a newer one's migration changed. Run `sous upgrade` instead.

## `sous upgrade`

Moves sous itself to a newer version, through the package manager that installed each copy: the
global install, the project's own install, or both. It prints every plan and asks before each
install; after the project's install moves, the new copy runs that version's migrations, then
builds.

- `--dry-run` shows every plan and installs nothing; run it first.
- `--global` or `--project` limits it to one install.
- `--major` goes past the current major version; `--version <version|range|dist-tag>` picks one,
  a downgrade included. The two cannot be combined.
- `--prerelease` (also `--pre`) counts prerelease versions; on by default when the installed
  version is a prerelease.
- `--answer <name>=<value>` answers a question of the new version's migrations.
- `--no-build` skips the build after the project's install moves.
- `-y, --yes` (also `--force`) answers yes to every question.

It runs even when the project requires a newer sous (`requires.sous`), as `sous doctor` does: it is
the way out of that state. When the running sous is newer than the range allows, the stop message
names `sous upgrade --version "<range>"`.

## Plugins

- `sous plugin show [NAME]` lists every plugin loaded for the project and what each one
  registered, wrapped or replaced; name one to show only it. Use it to find which plugin provides a
  command, a config key or an agent's targets.
- `sous plugin install PLUGIN...` installs npm plugins (each `name` or `name@range`, such as a
  plugin a recipe requires) through the project's package manager. It asks first; `-y, --yes`
  installs without asking, `--dry-run` shows the command without running it, and
  `--section dependencies` adds them there instead of `devDependencies`.

## The Lockfile

`.sous/sous.lock.json` pins the exact version of every recipe the project uses. A subscription or
repository that only an override file sets is pinned instead in the override lockfile,
`$SOUS_HOME/overrides/locks/<hash of the project root>.lock.json`, which is never committed; every
command reads the two as one, and the next build moves a pin when an override is added or removed.

- `sous lock show` prints every pinned version, and why each recipe is there.
- `sous lock rebuild` recomputes it from the subscriptions, the project's own recipes and the
  cached indexes: the repair for a lockfile damaged by a hand edit or a bad merge. `--dry-run` shows
  what would change and writes nothing.
