# S14: What `sous init` Writes, and `sous init hooks`

**Status:** Accepted on 2026-11-18, from Luke's rulings that day. From now on, a change to this
specification is recorded under "Changes".

**Serves:** G3 (versatility, always), G4 (predictable and observable), G8 (every core feature works
without any particular agent tool), G10 (config as desired state).

**Related:** S2 (config building), S6 (concerns and owners: `sous-plugin-init` and the `package-manager`
entity), ADR 0047 (the worktree setup that replaced the Husky design).

## What This Specifies

What `sous init` writes into a new project, and the worktree setup it installs, through a new command,
`sous init hooks`, so every new checkout (a git worktree, a clone, a checked-out branch) gets Sous's
output. Every rule below is marked as ruled by
Luke (quoted), or as the agent's choice where he left it open.

## The Files `sous init` Writes

### The main config is a data file

`sous init` creates `.sous/sous.config.jsonc`, not `sous.config.js`. Luke: "This kinda makes me want
`sous init` to create a `.json` file, by default. ... our config syntax, as JSON, is getting pretty
powerful, and the need for large/complicated configs is rapidly reducing." He confirmed the decision
("yes").

- A data file is one Sous can edit (`sous config set`, and later migrations and declared edits); a code
  config can only be reported on. Expressions, `${name}` variables and `$file` cover what a code config
  was needed for.
- JSONC rather than JSON, because the scaffolded config leans on its comments to be legible, and the
  config editor already keeps comments in JSONC.
- The file sets `$schema` to the schema published on GitHub with the running version
  (`https://raw.githubusercontent.com/sous-io/sous/v<version>/sous.config.schema.json`), so an editor
  can complete and check it. Sous ignores the key. (Agent's choice: the schema's own `$id` names a
  site that does not serve the file, and the tag pins it to the version that wrote the config.)
- A project may still write a `sous.config.js` by hand. Only what `sous init` creates changes.

### The starter content: no compile target for the instructions, no root `AGENTS.md`

The memories file is now compiled by each coding tool's plugin from `.sous/MEMORIES.tpl.md` (for Claude
Code, into `.claude/rules/SOUS-MEMORIES.md`). Keeping today's starter would give Claude Code the same
text three times. Decision (Luke, option 1):

- The starter is a plain project file, `.sous/memories/project.tpl.md`, holding only the project's own
  text, with no include line. It is written when there was nothing to import. Luke: "and we provide
  some generic, default, text for `project.md`". The text:

  ```markdown
  # <the project's name>

  {% comment %}
  Sous compiles this file, and every other file under `.sous/memories/`, into the
  instructions your coding tool reads in every session. Edit it and run `sous build`.
  {% endcomment -%}

  ## Working in this project

  - Describe the project here: what it is, how it is built, and how it is tested.
  - Add more files under `.sous/memories/` for longer topics. Each one is included
    automatically, in name order.
  - The memories of the recipes this project subscribes to are added after these files.
    `.sous/MEMORIES.tpl.md` controls what is included and in what order.
  ```

  In a recipe repository (one with a `sous.repo.yaml`), the same file says the repository is a Sous
  Repo and names the core skills an agent loads first.
- The scaffolded config has no compile target for the instructions, and no root `AGENTS.md` is
  written. A project can still add a target for `AGENTS.md` by hand.
- The config keeps its one other target, which compiles the project's own skills from `.sous/skills/`
  into `.claude/skills/` (agent's choice, see "Departures" below).

Rejected: also keeping a target that writes the project's text to a root `AGENTS.md` (Claude Code
would get it twice); and leaving the starter as it was.

### The memories source

`sous init` creates `.sous/MEMORIES.tpl.md` with the two default lines, each on its own line, under a
comment saying what each includes and that removing a line removes that part. Luke: "making it
obvious to the user how to override it".

```markdown
{% comment %}
Sous compiles this file into the memories file your coding tool reads in every session
(`.claude/rules/SOUS-MEMORIES.md` for Claude Code). Each line below includes one part:

  @memories/**/*.md    this project's own memories: every markdown file under `.sous/memories/`
  @#memories/**/*.md   the memories of every recipe this project subscribes to

Removing a line removes that part, and moving a line changes the order. Run `sous build` after
a change.
{% endcomment -%}
@memories/**/*.md
@#memories/**/*.md
```

### The root instruction files move into `.sous/`

`sous init` imported a root `CLAUDE.md` or `AGENTS.md` into `.sous/memories/imported/` and left the
file for the first build to compile over. No build writes those files now, so a file left at the root
would be read by a coding tool beside the compiled memories file, and the instructions would arrive
twice. So both root files are backed up to `.sous/backups/<date>/<time>/` and removed, whether they
were imported or skipped as a link, a pointer or a copy of the other, and git stops tracking them.
(Agent's choice, following from the decision above.)

### Ignore entries, written once

Luke: "I was saying that `sous init` should gitignore the stuff that it knows about. I did not mean to
imply that Sous should dynamically generate a .gitignore as the list of compiler outputs change."

- `sous init` writes a marked block in the project's own `.gitignore`, once, through the
  `host.gitignore` service. No build keeps it current, and there is no setting for it:

  ```text
  # >>> sous managed (do not edit between these markers)
  /.claude/rules/SOUS-MEMORIES.md
  /.claude/skills/
  /.claude/agents/
  /AGENTS.override.md
  # <<< sous managed
  ```

- `.claude/skills/` and `.claude/agents/` are ignored whole: Sous writes one entry per recipe item
  there and cannot list them by name at init time. A project that commits its own removes the line.
- Backups go in `.sous/.gitignore`, not the project's. Luke: "why not put backups in the
  `.sous/.gitignore`?" The managed block there holds `backups/`.

### No pending migrations

`sous init` stores the running version as `migratedVersion` in `.sous/sous.lock.json`, so a new project
has no pending migrations.

- The lockfile format (`formats.lockfile`) accepts an optional `migratedVersion`, a semver version.
- `recipes.lock`, the lockfile's owner, keeps the value already on disk when it writes a lockfile built
  without one, which is every lockfile a resolution builds.
- When `sous init` runs, the project does not exist yet for `recipes.lock`, so `sous init` writes the
  key the way that owner writes the file: through `formats.lockfile`, in its one stable form, keeping
  whatever a lockfile already there pins.
- Reading the key, and running pending migrations, belong to the migrations plugin.

## `sous init hooks`

### Why

Sous's outputs are git-ignored, so a new git worktree starts without them, and the Claude Desktop app
and some editors create worktrees and start sessions without running Sous. Luke: "that would 'just
work' for every, single, harness, eh? (we'd prompt the user for all of this)". The goal, from #323:
whichever way a checkout is created, the first agent session in it finds the agent files already
built, with nothing to remember.

### The design: one script, called from everywhere

Luke's rulings of 2026-12-05 (see "Changes") replaced the Husky design. Every caller runs one
generated script, which does everything those moments need and decides what is needed:

```text
git worktree add / checkout / pull / rebase -> .githooks/<hook>      -> node scripts/init-new-worktree.mjs <hook> ...
the first install of a fresh clone          -> the "prepare" script  -> node scripts/init-new-worktree.mjs after-install
a Claude Code session starts                -> SessionStart hook     -> node .../init-new-worktree.mjs session-start
```

### The script, `scripts/init-new-worktree.mjs`

- **Generated once, then the project's.** Luke: "Otherwise sous never touches the file again; the
  project owns the file and the hooks." It is written so the most junior developer can read it, uses
  only Node's own modules, and keeps its settings at the top: the copy list, the package manager, the
  build command, the agent files, the hooks folder.
- **Everything from git.** No IDE variables: the checkout is `git rev-parse --show-toplevel`, and it is
  the main checkout when `--git-dir` equals `--git-common-dir`, whose parent is the main checkout.
- **Copy.** In a linked worktree, it copies each listed gitignored file from the main checkout (by
  default `.sous/.env.local`): a copy, never a link (Windows), and never over a file the worktree has.
  Nothing is copied in the main checkout.
- **Install.** With the generated package manager (npm, pnpm, Yarn, Bun, detected at init through the
  `package-manager` entities), falling back to `corepack` for pnpm and Yarn, when the package files
  changed or `node_modules` is missing.
- **Build.** With a package script that runs `sous build` when the project has one (this repository's
  `sous:build`), else sous through the package manager when the project depends on it, else `sous
  build` from the PATH; when the build's sources (`.sous/`, the package files) changed, after an
  install, or when the agent files are missing.
- **What changed** comes from git: a hook's previous and new commits, or `ORIG_HEAD` after a merge or
  a rebase. A new worktree or a clone (a previous commit of all zeros) gets every step. A checkout
  during a rebase is left to `post-rewrite`; an amend changes no files and does nothing.
- **Quick and safe to repeat.** With nothing to do it only asks git, and exits. A run by hand reports
  a failure through its exit code; every other caller always exits 0.
- **After an install** (`after-install`): points git at the hooks folder when `core.hooksPath` is not
  set, then copies and builds, without a second install. With `CI` set, or while a package is packed or
  published (`npm_command` is `pack` or `publish`), it only points git at the hooks.
- **At a Claude Code session start** (`session-start`): nothing when the agent files are there.
  Otherwise it starts itself in the background, detached, logging to `init-new-worktree.log` in the
  checkout's git folder, and prints one paragraph that Claude Code adds to the agent's context: the
  files are being built, where the log is, and to read the memories file once the log says the
  checkout is ready. A lock file there keeps two sessions from building at once.

### The hooks

- **Husky is dropped.** Hooks live in a tracked `.githooks/` folder, and `sous init hooks` points git at
  it with `git config core.hooksPath .githooks`. A clone does not copy that setting, so the script sets
  it on its first run, which the package script makes a fresh clone's first install.
- **A folder the project already uses wins.** When `core.hooksPath` names a folder inside the project
  (its own Husky, whose `.husky/_` means `.husky/`, or lefthook), the hooks go there and the setting
  is left alone. A setting naming a folder outside the project, or git's own `.git/hooks`, is not the
  project's, so it is replaced in this clone. (Agent's choice, from Luke's ruling that sous writes into
  the project's own folder.)
- **Which hooks.** `post-checkout`, `post-merge` and `post-rewrite`, by default: the script handles a
  new worktree, a branch checkout, a pull and a rebase. `--no-pull-hooks` leaves out the last two.
- **Each hook only finds Node and runs the script.** Luke's ruling: the hook carries only the few lines
  needed to find Node: on the PATH (Volta, asdf and mise put their shims there), else nvm's `nvm.sh`.
  When Node cannot be found it prints one plain line and exits 0; when the script is missing (an old
  branch) it exits 0. Hooks never stop git. They are POSIX sh, which Git for Windows runs with its
  bundled shell.

### The package script

The script the package manager runs after an install (`afterInstallScript` of the `package-manager`
entity: `prepare` for npm, pnpm and Bun, `postinstall` for Yarn) gains `node
scripts/init-new-worktree.mjs after-install`, after what it already runs. It is left as it is when it
already calls the script or runs `sous build` (a project set up through Husky). The script exits 0, so
no guard is needed. Luke accepted "clone then install is the user's only step".

### Claude Code: the safety net

The project config gains a `conf.d` layer, `.sous/conf.d/300-worktree-setup.jsonc`, declaring two
[editor edits](../../editing-files.md) to `.claude/settings.json`, so the edits are config values (law
L8) and every build applies them:

- `hooks.SessionStart` includes `{ "matcher": "startup", "hooks": [{ "type": "command", "command":
  "node \"$CLAUDE_PROJECT_DIR/scripts/init-new-worktree.mjs\" session-start", "timeout": 60 }] }`.
  Claude Code's default time limit for a command hook is 600 seconds, and it sends the first prompt only
  once the synchronous SessionStart hooks finish, so an install plus a build would hold the session up;
  hence the background build. The command avoids `${...}`, which sous's config would read as a variable.
- `permissions.additionalDirectories` includes `~/worktrees`, where agents create worktrees of their
  own. Claude Code expands `~/` there (verified with Claude Code 2.1.337: a file under a `~/` entry was
  readable without a prompt); a project file's entries apply once the folder is trusted.

The layer is outside the managed 5xx band, because the project owns it after it is written.

### The command

- `sous init hooks` writes all of the above; `sous init --hooks` does the same; `sous init
  --worktree-script` writes only the script. Names per the CLI conventions: they read like speech.
- **Every file is written once.** A file that exists is kept and reported. `--overwrite` replaces it,
  asking before each file so the user can choose; `--overwrite --yes` replaces every one without
  asking; `--overwrite` with no terminal and without `--yes` fails naming `--yes` (Luke's rulings).
  Every question is asked before anything is written.
- **On a project already set up**, `sous init --hooks` or `--worktree-script` leaves `.sous/` alone
  (apart from the settings layer) and writes only those files; plain `sous init` still refuses, and its
  message names both flags.
- **Projects set up with Husky** by an older sous keep working: their `.husky/` hooks are kept, and only
  `--overwrite` replaces them with hooks that run the script.
- **`--install` and `--no-install`** are still accepted, hidden, and only warn that they do nothing: the
  hooks are on as soon as `core.hooksPath` is set.
- **Only `.sous/` at the top of the repository** is supported (Luke chose option 2). Anywhere else the
  command stops and says why.

### What `sous init` does with it

- `sous init` asks whether to install the setup when the project has a `.git` folder, before writing
  anything. `--hooks` and `--no-hooks` answer, and `--yes` installs it. Without a terminal and with none
  of these, it fails naming them (law L4).
- Where the setup is not supported, `sous init` reports why and goes on.
- `sous init` always runs its own first build (unless `--no-build`), which also applies the settings
  layer's edits.

### Flags

| Command | Flag | Meaning |
| --- | --- | --- |
| `sous init` | `--hooks`, `--no-hooks` | Install the setup, or not |
| `sous init` | `--worktree-script` | Write only the script |
| `sous init`, `sous init hooks` | `--no-pull-hooks` | Leave out `post-merge` and `post-rewrite` |
| `sous init`, `sous init hooks` | `--overwrite` | Replace files that exist, asking before each one |
| `sous init`, `sous init hooks` | `--yes` | Every default; with `--overwrite`, replace every file without asking |
| `sous init hooks` | `--dry-run` | Show the files, and change nothing |

## Places It Does Not Reach

- A cloud session, or any environment that clones and installs with `CI` set: the first install points
  git at the hooks but does not build; the environment's setup builds, or the Claude Code SessionStart
  hook does where the session reads the project's settings.
- A tool that creates a worktree without checking files out: git runs no `post-checkout`. The
  SessionStart hook still builds when a session starts there.
- A fresh clone before its first install: the hooks are off until the install, or `git config
  core.hooksPath .githooks` by hand (the only step without a `package.json`); `sous doctor` reports it.
- A developer using Sous privately in a project that does not: the hooks, the script and the package
  script are committed changes. Designed later with the local-only mode.

## Departures

- **The project-skills target stays.** The ruling says the scaffolded config has no compile target; it
  was made about the target that compiled the instructions into a root `AGENTS.md`. The config's other
  target compiles the project's own skills, the ones `sous init` moves out of `.claude/skills/`; without
  it, those skills would never be compiled back. (Agent's choice.)
- **The root instruction files are removed** after being imported, with a backup, which the ruling did
  not say; see "The root instruction files move into `.sous/`".

## Changes

### 2026-11-18: How `sous doctor` tells that a project was set up with hooks

Nothing records the choice, so the `git-hooks` doctor check (order 500, in `sous-plugin-init`) reads what
`sous init hooks` committed: a file in `.husky/` holding Sous's marked block. The hooks are on in a
clone when git's hooks folder (`git rev-parse --git-path hooks`) is Husky's `.husky/_` and it exists,
which Husky's own command sets up when the package script runs it during an install. A fresh clone
whose install has not run has the files and not the folder: a problem, whose fix runs `init.hooks`
with `install: true`, keeping the pull hooks when `.husky/post-merge` or `post-rewrite` holds the
block. Without a `package.json` the hook is in git's own folder, never committed: found there it is
ok; missing, the check says it cannot tell and offers nothing. The agent's choice; not yet reviewed
by Luke.

### 2026-12-05: The worktree setup replaces Husky (#323)

Luke's rulings in an agent session, recorded in the task for #323 ("Address New Workspace Population
(once and for all)"): `sous init hooks` writes a generated `scripts/init-new-worktree.mjs` that every
caller runs; hooks live in a tracked `.githooks/` folder with `core.hooksPath`, and Husky is dropped:

> "Husky is dropped (`[O-1]`): hooks live in a tracked `.githooks/` folder and git is pointed at it
> with `core.hooksPath`; when a project already sets `core.hooksPath` (its own Husky, lefthook),
> sous writes into that folder instead. Projects already set up with Husky keep working; only
> `--overwrite` moves them, if asked."

and on the doctor check:

> "`sous doctor` hooks check (`[O-1]`): reports only "this project has hooks, but they're off in this
> clone"; its fix only sets `core.hooksPath`, never writes a hook file; no message for a project
> without hooks."

The sections "`sous init hooks`", "Places It Does Not Reach" and the flag table above describe the
result. Removed: Husky as a dev dependency, the marked block in an existing hook file, the install at
the end (`--install` now only warns), the question about the pull hooks (all three are installed by
default), and the lines to add by hand below the top of the repository. The 2026-11-18 entry on the
doctor check is superseded: the `git-hooks` check now reports only tracked hooks in `.githooks/` that
`core.hooksPath` does not point at, and its fix runs `git config core.hooksPath .githooks`. Agent's
choices: the hooks folder rule for a setting outside the project, the `after-install` skip under `CI`,
the background build and its log in the git folder, and `300-worktree-setup.jsonc` as the layer's name.
