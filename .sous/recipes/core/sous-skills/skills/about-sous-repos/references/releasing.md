# Releasing

`sous repo release` publishes new versions of a repository's recipes. It runs from anywhere inside
the repository, finding the root by walking up to the first directory holding a repo manifest.

## What a Run Does

It refuses to run while anything it publishes or writes has uncommitted changes (every recipe
folder it publishes, the repository manifest, the index file when the published data is one, and
any `sous.namespace.yaml` it is about to write, and every file a recipe's `copies` take from
elsewhere in the repository, listed as `docs/install.md (copied into core/example)`; files the same
run wrote earlier do not count), or while git cannot say who is committing. Uncommitted changes to other files (a project file a sous
migration rewrote, for example) do not stop it, and its commit leaves them out. A directory that
is not inside a git repository is refused: run `git init` and commit first. In one run it:

1. validates every manifest, warning about each recipe that uses `recommends` (subscribers need
   sous 1.2.0 or later to read it), about each key the running sous does not know (`the key
   "exlude" in contents[0] is not known to this version of Sous (1.8.3). It is a typo, or a key a
   newer Sous reads.`), and about an exact `requires.sous` (`"1.9.0"` shuts out every later sous;
   write `">=1.9.0"`);
2. finds the recipes whose files changed since the tag that last published them, counting a change
   to a file a recipe's `copies` take as a change to every recipe that copies it (a recipe never
   tagged is released at the version its manifest declares, or at `1.0.0`, written into the
   manifest, when it declares none);
3. raises the version of each changed recipe whose version still equals that tag (a patch step by
   default; `--bump minor`, `--bump major` or `--bump prerelease` for another step);
4. writes a `sous.namespace.yaml` (`name: <namespace>`) in the folder holding each recipe it
   publishes whose namespace came from the config's `name`, a `package.json`, the git `origin` or
   the project folder, so the published key never changes; if that would change another recipe's
   key, it takes the file back and stops, asking for `namespace:` in the manifests;
5. writes the published data, with each new version's `copies` (their patterns and the hash of the
   copied files) for a recipe that has them;
6. commits what changed;
7. cuts one annotated tag per new version, dependencies first; a recipe with copies gets a
   `Sous-Copies-Hash:` line in its tag message beside `Sous-Hash:`.

A run with no new version still rewrites and commits the published data when it differs (a retired
or moved recipe, a namespace description, data an older sous wrote), as
`Update the published data of <name>`, asking first unless `--yes` or `--ci`.

## The Flags

It prints the plan and asks once.

- `--yes` (also `--force`, `-y`) accepts the plan without asking.
- `--dry-run` prints the plan and stops, changing nothing.
- `--push` pushes the branch, and every release tag the published data names that the remote
  lacks.
- `--namespace <name>` and `--recipe <namespace>/<name>` narrow the scope to one namespace or one
  recipe.
- `--include-unchanged` releases every recipe in scope, whether its files changed or not.
- `--bump <patch|minor|major|prerelease>` says how far to raise a changed recipe's version.
- `--no-bump` raises no versions; a changed recipe whose version was never raised past its last tag
  is an error. It cannot be combined with `--bump`.
- `--tag` cuts the tags on a branch other than the default one. Without it, a run on another branch
  raises and commits but cuts no tags, because tags are cut after the merge.

With no `sous.repo.yaml` anywhere above, it lists the project's recipe paths and offers to create
one at the project root (`--create-manifest` answers yes). When a recipe it publishes depends, with
no location, on a project recipe `sous.repo.yaml` does not list, it asks whether to publish that one
too (`--publish-dependencies` answers yes; declining stops the release). `--yes` answers neither;
without a terminal and without the switch, each fails naming the switch. With `index: tags`, `--ci`
changes no file and makes no commit, so anything that needs a file written is an error there.

Two presets matter most:

- `--check` only reads. It validates every manifest, reports how a merge would rewrite the
  published data (as information, never as a failure), lists the versions that publish on merge,
  and fails on a key the running sous does not know, on a copy it refuses (a path leaving the
  repository, a symbolic link, a `modifyPath` result that is empty or climbs), on a published
  version whose copied files changed since its tag, and on a change to a recipe whose
  `submissions` block refuses proposals. For each recipe with `copies` it also lists, on stdout
  and as `copies` in `--json`, the files each copy ships, paths where two files land, copied files
  no `contents` group publishes, and a note when `requires.sous` admits a Sous before 1.8.0; how
  to read that output is in `copies.md` of the `about-sous-recipes` skill (YOU MUST read it before
  releasing a recipe with copies). A version an older sous released, whose manifest already has
  `copies`, is reported as a rewrite of the published data (`... copies files from elsewhere in
  this repository, and the index does not record them yet`), which the next release makes. It cannot be combined
  with `--ci`, `--bump`, `--tag` or `--push`.
- `--ci` is for automation after a merge. It raises no versions (it implies `--no-bump`), accepts
  the plan without asking, and fails on any changed recipe whose version still equals its last tag.
  It does NOT push; pass `--push` for that.

## The Release Pipeline

A repository made by `sous repo init` carries `.github/workflows/sous-release.yml` on GitHub, or
`.gitlab-ci.yml` on GitLab (whose release job pushes with a masked CI/CD variable named
`SOUS_RELEASE_TOKEN`, and fails naming it when it is not set). Either one runs:

- on every pull or merge request, `sous repo release --check`;
- on every push to the default branch, `sous repo release --ci --push --yes`, which tags every
  version that has no tag yet, commits the published data when it changed, and pushes both.

A project with its own release pipeline adds that one step, `sous repo release --ci --push --yes`.

Example: a contributor fixes a typo in `review/checklist`, which is at `1.2.0`, its last tag. The
pull request changes the skill file and sets `version: 1.2.1`; `--check` passes and lists
`review/checklist@1.2.1` as publishing on merge; after the merge, `--ci` writes the published data,
commits it and cuts the tag `review/checklist@1.2.1`.

A maintainer releasing by hand from the default branch runs, for example:

```bash
sous repo release --dry-run                             # read the plan
sous repo release --recipe review/checklist --bump minor --yes --push
```
