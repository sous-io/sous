# Creating a Repository

## A New Recipe Repository

`sous repo init [dir]` (or `--directory <dir>`) writes a new recipe repository into the directory,
the current one by default:

- the repo manifest, naming the repository (`--name`, default: the directory's own name) and
  declaring one namespace (`--namespace`, default: the repository's name), with no index: the
  first release records the published data in it;
- one example recipe, `recipes/<namespace>/example`, with its manifest and a placeholder skill;
- a README, and a `CONTRIBUTING.md` for agents;
- the host's release workflow (see `releasing.md`). `--host <id>` (`github`, `gitlab`, or a host a
  plugin adds) chooses it; by default it is the host of the directory's git `origin` remote, else
  GitHub;
- a block in `.gitignore` and in `.gitattributes` (`* text=auto eol=lf`: sous hashes recipe files
  byte for byte, so a CRLF checkout would change every hash).

Both names are lowercase kebab-case; a directory name that does not fit needs `--name`. It NEVER
replaces a file that exists: an existing file is left as it is and named in a note, and
`.gitignore` and `.gitattributes` gain a block between sous's marker comments. `--overwrite`
replaces existing files; `--force` is `--yes`, not overwrite. When a repo manifest already exists
and is kept, no example recipe is written, since the manifest would not list it. `--dry-run` prints
the files that would be written without writing them. `sous-io/the-pantry` is the model a scaffold
follows: a new repository is as complete as it, minus its recipes.

It does not run `git init`: run it, commit, and add a remote before the first release, because
`sous repo release` reads and writes tags. Every new recipe folder is then covered by `recipes` in
`sous.repo.yaml`, by its own path or by a glob pattern.

After the scaffold it runs `sous init` in the same directory, so the repository is also a sous
project. Init imports any `CLAUDE.md`, `AGENTS.md` or `.claude/skills/` already there; with nothing
to import, it writes `.sous/memories/project.tpl.md`, a memory saying this is a sous recipe
repository and naming the core skills an agent loads before changing anything. Its first build
compiles the memories file (`.claude/rules/SOUS-MEMORIES.md` for Claude Code) and installs the core
skills. These flags pass through to init:

- `--yes` accepts the default answer to every question;
- `--move-includes` (the default), `--copy-includes` or `--leave-includes` say what happens to the
  files an existing `CLAUDE.md` or `AGENTS.md` includes;
- `--hooks` installs the git hooks, the worktree script and the Claude Code settings that set up
  each new checkout (`--no-hooks`: not); left out, init asks when the directory has a `.git`
  folder, and `--yes` installs them;
- `--pull-hooks` (the default) also installs the hooks that run after a pull and a rebase, not only
  after a checkout; `--no-pull-hooks` leaves those out;
- `--no-build` sets the repository up without its first build;
- `--dry-run`.

A directory that already holds a sous config keeps it, and init is skipped with a note.

```bash
mkdir team-recipes && cd team-recipes && git init
sous repo init --namespace review --yes
git add -A && git commit -m "Create the recipe repository"
```

## A Project That Publishes Its Own Recipes

`sous repo init --for-project` makes an existing project publish its own recipes: it writes only
`sous.repo.yaml` at the project root (listing `.sous/recipes/*`), runs no init, and asks one at a
time about the CI workflow, an example recipe (in `.sous/recipes/example`) and a `README.md`
section. `--workflow`, `--example` and `--readme` (each with a `--no-` form) answer ahead, and
without a terminal, or under `--yes`, none is added unless its switch says so. These three switches
are refused without `--for-project`. `--in-sous-directory` writes the manifest into `.sous/`, where
sous also looks for it.
