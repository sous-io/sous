---
name: about-sous-repos
description: >
  YOU MUST load this skill when working inside a sous recipe repository (one with a
  sous.repo.yaml at its root), adding a namespace or a recipe to one, running sous repo
  release, submit, link, contribute or init, or deciding what happens to a change when it is
  proposed, merged or released.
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
repository that publishes recipes. It is also a sous project, with a `.sous/` directory of its own:
its `CLAUDE.md`, `AGENTS.md` and `.claude/skills/` are build output, compiled from the sources under
`.sous/`, so NEVER edit the compiled copies, and run `sous build` after cloning. The commands that
work on the repository itself (`sous repo release`, `sous repo submit`) run from anywhere inside it,
and find its root by walking up to the first directory holding a repo manifest, not through that
config.

Everything here holds for every recipe repository, the official `sous-io/sous-recipes` included.
For one recipe (its manifest, version, variables, contents and dependencies), YOU MUST load
`about-sous-recipes`.

## The Files

A recipe repository holds three kinds of file that sous reads:

- `sous.repo.yaml`, the **repo manifest**, written by hand, at the repository root or in its
  `.sous/` directory (the root's wins when both exist): the repository's suggested short name, an
  optional description, its namespaces, and the list of recipe folders it publishes. A folder
  is a recipe because this list names it; a new recipe folder MUST be added to the list, or it is
  not published. Only `recipes` is required for the file to be valid, but `sous repo release`
  needs a `name`, a plain folder path per recipe (it refuses a glob pattern), and every recipe's
  namespace declared here.
- `sous.recipe.yaml`, one **recipe manifest** in each recipe folder; see `about-sous-recipes`.
- `sous.index.json`, the **index**: the catalog projects read, written only by `sous repo release`.
  NEVER edit it by hand.

A project reads `sous.repo.yaml` first (the root's, then `.sous/`'s) and follows its `index` setting:
a `published` block or `index: embedded` holds the index in the manifest; `index: <path>.json` names
an index file; `index: tags` has projects build the index from the release tags; with none of these,
the index is the `sous.index.json` beside the manifest, and without one nothing is published yet. A
root `sous.index.json` is read only when there is no manifest. `sous repo release` writes the
root `sous.index.json`. The full rules, and what a tags-only repository costs to read:
https://sous.io/markdown/#/repositories-file-formats?id=how-a-project-reads-a-repository

Manifests are YAML (`.yaml`, `.yml`) or JSON (`.json`, `.jsonc`, both allowing comments and
trailing commas), never JavaScript: sous reads them before anyone has trusted the repository, so
nothing in them may run. A key sous does not know is refused in the repo manifest and skipped with
a warning in a recipe manifest (a sous older than 1.2.0 refuses it there too); extension keys
starting with `x-` are carried through with no warning. A
recipe folder MUST NOT contain a symbolic link; the release refuses one.

```yaml
formatVersion: 1
name: team-recipes
description: >-
  Review and release recipes for the Harbor Labs engineering team.
namespaces:
  review:
    description: Recipes about reviewing code.
recipes:
  - recipes/review/checklist
contribute: https://github.com/harbor-labs/team-recipes/blob/main/CONTRIBUTING.md
```

`contribute` is optional: a URL or a sentence saying how changes are sent, printed by
`sous repo submit` when the repository's host cannot open a proposal for the contributor.

## Versions, Tags and the Index

A recipe's version lives in its manifest, which is the source of truth. A version is **published**
once a git tag shaped `namespace/recipe@version` exists for it (for example
`review/checklist@1.2.0`). The index records each published version with its content hash, its
tag, the range each of its dependencies may take (the declared range, or `^<version at release>`
for a sibling named with no range; each with the manifest entry that brought it in and whether it
is a co-subscription or a build dependency), its `recommends` list (settled the same way, each
`reason` included) and the variable definitions it publishes, which is how a project lists what a recipe installs and asks before
fetching it; for the length of one release commit it also records the version each manifest
declares, whose tag that release cuts next. A published version never changes: new files need a
new version, and a release refuses to publish different content under a version already tagged. A
lost index is rebuilt from the tags.

## Retiring or Moving a Recipe

A recipe is **retired** when its folder and its line under `recipes` are removed from
`sous.repo.yaml`. Its tags MUST stay: the next release keeps every version it published in the
index, under `retired`, so projects whose lockfile pins it keep building on a fresh clone. To offer
subscribers something else, name replacements in `sous.repo.yaml`:

```yaml
retired:
  review/checklist:
    replacements:
      - review/checklist-v2                       # a recipe this repository publishes
      - github://harbor-labs/shared/review/lint   # a recipe in another repository
```

Zero or more replacements, each a recipe ref as `depends` takes one. A recipe that **moved** to another
repository is retired here, naming its new home as a replacement. A `retired` entry for a recipe still
listed under `recipes` is a release error. Subscribers' builds warn about the retired recipe, name the
replacements and, in a terminal, offer to swap the subscription. The retirement reaches the index with
the next release that publishes a version.

## Releasing

`sous repo release` publishes. It refuses to run while a recipe folder, the repository manifest or
the index has uncommitted changes, or while git cannot say who is committing. Uncommitted changes
to other files (a project file a sous migration rewrote, for example) do not stop it, and its
commit leaves them out. In one run it:

1. validates every manifest, warning about each recipe that uses `recommends` (subscribers need
   sous 1.2.0 or later to read it);
2. finds the recipes whose files changed since the tag that last published them (a recipe never
   tagged is released at the version its manifest declares);
3. raises the version of each changed recipe whose version still equals that tag (a patch step by
   default; `--bump minor` or `--bump major` for more);
4. regenerates `sous.index.json`;
5. commits the manifests and the index together;
6. cuts one annotated tag per new version, dependencies first.

It prints that plan and asks once. `--yes` answers ahead, `--dry-run` stops after the plan, and
`--push` pushes the commit and the tags. `--namespace` and `--recipe` narrow the scope, and
`--include-unchanged` releases unchanged recipes too. On a branch other than the default one it
raises and commits but cuts no tags, because tags are cut after the merge; `--tag` overrides that.
Two presets matter most:

- `--check` only reads. It validates every manifest, reports how a merge would rewrite the index
  (as information, never as a failure), lists the versions that publish on merge, and fails a
  change to a recipe whose `submissions` block refuses proposals.
- `--ci` is for automation after a merge. It raises no versions, accepts the plan without asking,
  and fails on any changed recipe whose version still equals its last tag. It does NOT push; pass
  `--push` for that.

## What Happens to a Change

A repository made by `sous repo init` carries `.github/workflows/sous-release.yml` on GitHub, or
`.gitlab-ci.yml` on GitLab (whose release job pushes with a masked CI/CD variable named
`SOUS_RELEASE_TOKEN`, and fails naming it when it is not set). Either one runs:

- on every pull or merge request, `sous repo release --check`;
- on every push to the default branch, `sous repo release --ci --push --yes`, which tags every
  version that has no tag yet, commits the regenerated index when it changed, and pushes both.

So a change to a recipe MUST raise that recipe's version in the pull request itself, by editing
`version` in its `sous.recipe.yaml`: after the merge, `--ci` refuses a recipe whose files changed
while its version stayed the same. A contributor NEVER runs `sous repo release` on a proposal
branch (`--check` and `--dry-run` excepted), because it commits a regenerated index and
`sous repo submit` refuses a change that edits the index.

Example: a contributor fixes a typo in `review/checklist`, which is at `1.2.0`, its last tag. The
pull request changes the skill file and sets `version: 1.2.1`; `--check` passes and lists
`review/checklist@1.2.1` as publishing on merge; after the merge, `--ci` regenerates the index,
commits it and cuts the tag `review/checklist@1.2.1`.

## Proposing a Change

`sous repo submit` proposes a change to a repository's maintainers and follows the proposal through
its life: it opens one, pushes new commits to an open one (replacing its title or description when
new ones are given), reports on one (`--status` only reports), or moves to a new branch once one
was merged. It runs in the repository's checkout, or from a project that links it (`sous repo
submit <repo>`). Run on the default branch, it first creates a branch named
`sous/submit-<date>-<time>`; `--branch` names another.

Before sending anything it checks that everything is committed (`--commit` commits it, after
listing the changes and asking once), validates the repository, and confirms the change leaves
`sous.index.json` alone. It pushes through a fork on the contributor's own account when the
contributor cannot push to the repository, and NEVER forces a push. The title and the description
come from the user (`--title` and `--body`, or asked); sous never borrows a commit message, and
adds a changelog it builds by comparing the manifests with the default branch.

Either manifest can carry a `submissions` block, for recipes whose files are copied in from
somewhere else; a recipe's own block wins over the repository's:

```yaml
submissions:
  allowed: false
  instead: Propose changes in harbor-labs/tooling, under recipes/review/.
```

`submit` warns, prints the `instead` text and asks before going on; `release --check` fails such
a pull request. The release itself is never restricted.

## Editing From a Project

`sous repo link <repo>`, run in a project, points that project at a working copy of the
repository, cloning it into `.sous/repos/<owner>/<name>` when needed (`--global` uses the
machine-wide checkout under the user-level sous directory), so an edit shows in the project's next
build with no release. A path in place of `<repo>` links that checkout where it is. A link never
changes a checkout on its own: `--branch`, `--create-branch` and `--generate-branch` choose the
branch, `--from` sets the base of a new one, and `--latest` brings it up to upstream after listing
anything that would be discarded.

`sous repo unlink <repo>` drops the link and goes back to the pinned versions; `--update` also
moves the pins to the newest released versions their ranges allow, and `--remove` deletes a
checkout sous cloned. `sous repo contribute <ref>` chains the three commands: it links on a new
branch (`sous/edit-<date>-<time>`), and with `--finish` it submits whatever no proposal carries
yet, then unlinks with `--update`.

## Creating a Repository

`sous repo init [dir]` writes a new recipe repository into the directory (the current one by
default): the repo manifest (no index; the first release records the published data in it), one
example recipe with its manifest and a placeholder skill, a README, `CONTRIBUTING.md` for agents,
the release workflow and a block in `.gitignore`. It NEVER replaces a file that exists: an existing
file is left as it is and named in a note, and `.gitignore` gains a block between sous's marker
comments. `--overwrite` replaces existing files; `--force` is `--yes`, not overwrite.
`sous-io/sous-recipes` is the model a scaffold follows: a new repository is as complete as it, minus
its recipes. It does not run git: run `git init`, commit, and add a remote before the first release,
because `sous repo release` reads and writes tags. Every new recipe folder is then listed under
`recipes` in `sous.repo.yaml`.

After the scaffold it runs `sous init` in the same directory, so the repository is also a sous
project. Init imports any `CLAUDE.md`, `AGENTS.md` or `.claude/skills/` already there; with nothing
to import, it writes `.sous/memories/project.tpl.md`, a memory saying this is a sous recipe
repository and naming the core skills an agent loads before changing anything. Its first build
compiles the memories file (`.claude/rules/SOUS-MEMORIES.md` for Claude Code) and installs the
core skills. `--yes`, `--move-includes`, `--copy-includes`,
`--leave-includes`, `--no-build` and `--dry-run` pass through to init. A directory that already
holds a sous config keeps it, and init is skipped with a note.

`sous repo init --for-project` makes an existing project publish its own recipes: it writes only
`sous.repo.yaml` (listing `.sous/recipes/*`), runs no init, and asks one at a time about the CI
workflow, an example recipe and a `README.md` section; `--workflow`, `--example` and `--readme`
(each with a `--no-` form) answer ahead, and without a terminal none is added unless its switch
says so. `--in-sous-directory` writes the manifest into `.sous/`, where sous also looks for it.

## Source for this Skill

This skill comes from the `core/sous-skills` recipe, installed by sous from a recipe
repository. It was compiled from a template, so edit the source, never this output file. To
change it, propose the change to `sous-io/sous`, under `recipes/core/sous-skills/`.

- Source Path: {{ sousTemplatePath }}
