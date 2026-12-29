---
name: about-sous-repos
description: >
  YOU MUST load this skill when running any `sous repo` command (add, trust, list, search, remove,
  gc, link, unlink, contribute, submit, release, init), working inside a sous recipe repository
  (one with a sous.repo.yaml), adding a namespace or a recipe to one, or deciding what happens to a
  change when it is proposed, merged or released.
user-invocable: false
license: Apache-2.0
compatibility:
  - claude
  - codex
metadata:
  version: 1.0.0
  tags: [sous, recipes, repositories]
---

# About Sous Recipe Repositories

A **recipe** is a versioned bundle of agent instructions (skills, memories, prompts and config
layers) that sous installs into every project subscribed to it. A **recipe repository** is a git
repository that publishes recipes. A project **trusts** the repositories it reads recipes from;
trusting one authorizes its recipes to run code on this machine.

A recipe repository is also a sous project, with a `.sous/` directory of its own: its `CLAUDE.md`,
`AGENTS.md` and `.claude/skills/` are build output, compiled from the sources under `.sous/`, so
NEVER edit the compiled copies, and run `sous build` after cloning. `sous repo release` and
`sous repo submit` run from anywhere inside the repository, finding its root by walking up to the
first directory holding a repo manifest.

Everything here holds for every recipe repository, the official `sous-io/the-pantry` included.
For one recipe (its manifest, version, variables, contents and dependencies), YOU MUST load
`about-sous-recipes`.

## The Commands, by Task

Each command's `--help` lists its flags; the reference files say what each flag is for.

- **Use repositories in a project**: `sous repo add <url>` trusts a repository, `sous repo trust`
  trusts one by name, URL or identity (or switches a switched-off one back on), `sous repo list`
  and `sous repo search <text>` look, `sous repo remove <name>` stops trusting one, and
  `sous repo gc` shrinks the machine-wide recipe store. YOU MUST read
  [references/using-repositories.md](references/using-repositories.md) before running them.
- **Change a recipe a project uses**: `sous repo contribute <namespace>/<recipe>` starts,
  `... --finish` proposes and ends; `sous repo link` and `sous repo unlink` are its parts, and
  `sous repo submit` proposes. YOU MUST read
  [references/proposing-and-editing.md](references/proposing-and-editing.md) before running them.
- **Publish**: `sous repo release`. YOU MUST read [references/releasing.md](references/releasing.md)
  before running it, or before writing a pipeline that does.
- **Create a repository**, or let a project publish its own recipes: `sous repo init`. YOU MUST
  read [references/creating-a-repository.md](references/creating-a-repository.md) first.
- **The files** (`sous.repo.yaml`, `sous.namespace.yaml`, the published data, tags, retiring or
  moving a recipe): [references/repository-files.md](references/repository-files.md).

## The Files, in Brief

- `sous.repo.yaml`, the **repo manifest**, at the repository root or in `.sous/`, written by hand.
  Its `recipes` list (folders or glob patterns) decides what is published: a new recipe folder no
  entry covers MUST be added to it, or it is not published.
- `sous.recipe.yaml`, one per recipe folder (`about-sous-recipes`).
- The **published data**, the catalog projects read: a `published:` block in `sous.repo.yaml`, a
  `sous.index.json`, or the release tags alone. Only `sous repo release` writes it; NEVER edit it
  by hand.

A version is **published** once a git tag `namespace/recipe@version` exists for it. A published
version never changes, and its tags MUST never be deleted, even when the recipe is retired:
projects whose lockfile pins it need them.

## What Happens to a Change

A repository made by `sous repo init` runs `sous repo release --check` on every pull or merge
request, and `sous repo release --ci --push --yes` on every push to the default branch, which tags
each new version and commits the published data.

So a change to a recipe MUST raise that recipe's version in the pull request itself, by editing
`version` in its `sous.recipe.yaml`: after the merge, `--ci` refuses a recipe whose files changed
while its version stayed the same. A file a recipe's `copies` take from elsewhere in the repository (a docs
page shipped in a skill) counts as part of every recipe that copies it, so a change to it alone
raises each of those recipes' versions. A contributor NEVER runs `sous repo release` on a proposal
branch (`--check` and `--dry-run` excepted), because it commits the published data and
`sous repo submit` refuses a change that edits it.

Example: a contributor fixes a typo in `review/checklist`, which is at `1.2.0`, its last tag. The
pull request changes the skill file and sets `version: 1.2.1`; `--check` passes and lists
`review/checklist@1.2.1` as publishing on merge; after the merge, `--ci` writes the published data,
commits it and cuts the tag `review/checklist@1.2.1`.

## Source for this Skill

This skill comes from the `core/sous-skills` recipe, installed by sous from a recipe
repository. It was compiled from a template, so edit the source, never this output file. To
change it, run `sous repo contribute core/sous-skills`.

- Source Path: {{ sousTemplatePath }}
