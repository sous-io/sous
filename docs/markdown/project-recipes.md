# Your Project's Own Recipes

A project can keep recipes of its own, inside its own repository, and use them without publishing
anything. Sous reads them from the working tree on every build, so an edit shows up on the next
`sous build`: no release, no version raise, no lockfile change.

Use one for agent configuration that belongs to this project alone (a review checklist, a deploy
skill, the hooks your team's tools need), or to try a recipe out before it goes to a shared
repository. A project recipe is an ordinary recipe: the same `sous.recipe.yaml`, the same
`contents`, variables, plugin and handlers as one you subscribe to (see
[Authoring a repository](repositories-authoring.md)). What differs is where it comes from.

## A first recipe

By default, sous looks for recipes under `.sous/recipes/`. Put a folder there holding a manifest
and the files it publishes:

```text
.sous/recipes/
  tooling/
    review-helpers/
      sous.recipe.yaml
      skills/
        review-helpers/
          SKILL.md
```

```yaml
# .sous/recipes/tooling/review-helpers/sous.recipe.yaml
formatVersion: 1
name: review-helpers
description: Our pre-merge review checklist.
contents:
  - kind: skills
    include: [skills/**]
```

Then build:

```bash
sous build
```

The skill is written to `.claude/skills/review-helpers/SKILL.md`, as a subscribed recipe's skill
would be. There was nothing to subscribe to: every recipe the project's recipe paths cover is in
use. The manifest needs no `namespace` and no `version`. The namespace, `tooling`, came from the
folder holding the recipe (see [Namespaces](#namespaces)), and a version matters only once it is
published (see [Publishing](#publishing)).

Sous lists project recipes under the reserved repository name `project`, so the full ref of this
one is `project:tooling/review-helpers`:

```text
$ sous recipe list
  Recipe                   Repository   Latest        Pinned  Subscribed    What it is                       Namespace from
  -----------------------  -----------  ------------  ------  ------------  -------------------------------  ---------------------
  tooling/review-helpers   project      working copy          yes, its own  Our pre-merge review checklist.  the folder holding it
```

The table above is trimmed to the project's own recipe. The real list shows every recipe of every
repository the project trusts, with a note under it explaining the repository `project`.

`sous recipe show project:tooling/review-helpers` says it is used from its working copy, with no
lockfile entry, and where its namespace came from. `sous namespace list` shows the namespace with a
"Namespace from" column too.

## Where sous looks: `projectRecipes`

`projectRecipes.paths` (`string[] = [".sous/recipes/*"]`) lists the folders that hold the project's
own recipes, relative to the project root. Each entry is a folder or a glob pattern:

- A matched folder that holds a recipe manifest (`sous.recipe.yaml`, `.yml`, `.json` or `.jsonc`)
  is a recipe.
- A matched folder that does not is searched for recipe folders beneath it, at any depth. The
  search never looks inside a recipe, inside `node_modules`, or inside a folder whose name starts
  with a dot.
- `[]` turns the project's own recipes off.

`projectRecipes.exclude` (`string[] = []`) leaves recipes out. Each entry is one of:

- a namespace, which leaves out every recipe in it: `tooling`;
- a `namespace/recipe` key: `tooling/review-helpers`;
- a glob over keys: `tooling/draft-*`;
- a regular expression between two slashes, matched against keys: `/^tooling\//`.

```jsonc
// .sous/sous.config.jsonc
{
  "projectRecipes": {
    "paths": [".sous/recipes/*", "tools/agent-recipes"],
    "exclude": ["tooling/draft-*"]
  }
}
```

The name `project` is reserved for these recipes. A `repos.project` entry is an error, which points
at `projectRecipes.paths: []` and `projectRecipes.exclude` as the way to turn them off.

## Namespaces

A recipe's namespace is the one its manifest names, when it names one. Otherwise sous works it out,
taking the first of these that gives a name:

1. The nearest `sous.namespace.yaml` above the recipe that sets a `name`.
2. The first folder under the path that found the recipe. With the path `.sous/recipes/*`, the
   recipe in `.sous/recipes/a/b/review-helpers` gets `a`. A recipe directly under the path's folder,
   such as `.sous/recipes/review-helpers`, gets nothing from this step.
3. The `name` in the project's sous config.
4. The `name` in the nearest `package.json`, without its npm scope: `@acme/widget` gives `widget`.
5. The repository name of the git `origin` remote.
6. The project folder's name.

Every search stops at the project root, and every name worked out this way is kebab-cased:
`Acme Tools` gives `acme-tools`. `recipe list`, `recipe show` and `namespace list` show which of
these each namespace came from.

A `sous.namespace.yaml` file names a namespace and describes it. It holds two optional fields:

```yaml
# .sous/recipes/tooling/sous.namespace.yaml
name: tooling
description: Helpers for the team's own tools.
```

`namespace list` shows its `description`. Two recipes that end up with the same
`namespace/recipe` key are a warning, and only the first (by folder) is used.

## When a subscribed recipe has the same key

A project recipe and a subscribed recipe may have the same key, for example when you copy a
published recipe into `.sous/recipes/` to change it. The project recipe is used. The subscribed one
keeps its pin in the lockfile but is not built, and every build says so:

```text
Skipped the subscribed the-pantry:tooling/linting: this project's own recipe project:tooling/linting is used instead.
```

Delete the project recipe, or leave it out with `projectRecipes.exclude`, and the next build uses
the subscribed one again. A recipe that replaces one in the built-in `core` subscription does it
without the line.

## Depending on other repositories

A project recipe may list recipes from the project's trusted repositories under `depends` and
`subscribes`. Sous resolves and pins them as it does a subscription's, and records the project
recipe as their holder in the lockfile:

```yaml
# .sous/recipes/tooling/review-helpers/sous.recipe.yaml
formatVersion: 1
name: review-helpers
subscribes:
  - workflow/task-files
```

```json
"workflow/task-files": { "kind": "subscribes", "repo": "the-pantry", "version": "1.0.2",
  "requestedBy": ["tooling/review-helpers"], "hash": "sha256-..." }
```

A bare `namespace/recipe` in a project recipe's manifest means one of the project's own recipes
first (as does anything written `project:namespace/recipe`), then the project's trusted
repositories, as for any ref. When a project recipe stops needing one, the next build removes it
from the lockfile. `sous lock rebuild` and `sous doctor` take project recipes into account.

## Copying files from the project

A project recipe can ship files that live elsewhere in the project, with
[`copies`](repositories-authoring.md#copy-files-from-elsewhere-in-the-repository): the project's `docs/` inside a
skill, a rules file as a memory, a JSON file a `$file` reads. For a project recipe, `relativeTo: repo` (the
default) starts the patterns at the project root, the folder holding `.sous/`, and every build reads the files
from the working tree, taking only the files git tracks (every file on disk when the project is not a git
checkout):

```yaml
# .sous/recipes/tooling/rules/sous.recipe.yaml
formatVersion: 1
name: rules
copies:
  - include:
      - docs/rules.md
    destination: memories
contents:
  - kind: memories
    include:
      - memories/*.md
```

`docs/rules.md` becomes the recipe's `memories/rules.md`, so it is compiled into the memories file like any
memory. An edit to the file shows in the next build.

## Code in a project recipe

A project recipe's [sous plugin](repositories-authoring.md#recipes-that-ship-sous-plugins) and its
[handlers](handlers.md) run with no trust question: they are files in your own repository, as any
script in it is. Review a change to them as you would review any code the project runs.

The config files a project recipe publishes may set the same keys as any recipe's (see
[recipes: what each content kind does](repositories-file-formats.md#recipes-what-each-content-kind-does)).
Its variables are asked like any recipe's; `sous vars list` names the recipe as "this project's own
recipe (its working copy)".

## Watch mode

`sous build --watch` rebuilds when anything changes under one of the project recipe paths,
including a new recipe folder. A glob path is watched from the folder before its first pattern
character, so `.sous/recipes/*` watches all of `.sous/recipes/`.

## Publishing

A project recipe is never published by being there. A project publishes the recipes its own
`sous.repo.yaml` lists (folders or glob patterns, such as `.sous/recipes/*`), through
`sous repo release`. Run in a project with no `sous.repo.yaml`, the release lists the project's
recipe paths and offers to create one listing them (`--create-manifest` answers yes).

A project recipe needs nothing more to be published. Its namespace is worked out the same way as for
a build (see [Namespaces](#namespaces)), and when it came from step 3 or later (the config, a
`package.json`, git or the folder's name), the release first writes a `sous.namespace.yaml` naming it
in the folder holding the recipe, so its published key never changes. A recipe with no `version` is
published as `1.0.0`, which the release writes into its manifest. A published recipe that depends on a
project recipe the manifest does not list makes the release ask whether to publish that one too
(`--publish-dependencies` answers yes). See
[What a release writes for you](repositories-authoring.md#what-a-release-writes-for-you).

## Where to go next

- [Consuming recipes](repositories-consuming.md): subscribing to recipes others publish
- [Authoring a repository](repositories-authoring.md): the manifest, releasing and proposing
- [Repository file formats](repositories-file-formats.md): every manifest field and config key
- [Handlers](handlers.md): code a recipe runs during a build
