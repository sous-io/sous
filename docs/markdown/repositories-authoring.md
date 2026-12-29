# Authoring a Repository

The guide to publishing recipes of your own: creating a repository, writing a recipe, declaring the variables it
needs, cutting a release, editing a published repository in place, and proposing a change to somebody else's.
[Repository file formats](repositories-file-formats.md) holds the schemas; this page is the workflow.

?> A recipe repository is also a sous project: `sous repo init` sets one up with a `.sous/` directory of its
own, so its memories file and `.claude/skills/` are build output, and anyone who clones it runs
`sous build`. `sous repo init` and `sous repo release` find the repository by its `sous.repo.yaml`, not through
that config. Run them from inside the repository itself. `sous repo submit` runs there too, and may also be run
from a project that links the repository.

## Create a repository

```term
$ sous repo init ./my-recipes --name my-recipes --namespace workflow
▶ Creating a recipe repository:

  written  sous.repo.yaml
  written  recipes/workflow/example/sous.recipe.yaml
  written  recipes/workflow/example/skills/example-skill/SKILL.tpl.md
  written  README.md
  written  CONTRIBUTING.md
  written  .gitignore
  written  .github/workflows/sous-release.yml
// then sous init sets the repository up as a sous project, and runs its first build
```

`--name` is the repository's short name (default: the directory's own name), `--namespace` the example recipe's
namespace, described in `sous.repo.yaml` (default: the repository's name), and `--dry-run` lists the files without writing them. `--host` names the repository host whose release automation to add:
`github` writes `.github/workflows/sous-release.yml`, and `gitlab` writes `.gitlab-ci.yml`. Without it, the host is
read from the directory's `origin` remote, and is `github` when there is none. Names are lowercase kebab-case, so `My-Recipes` yields `my-recipes`. Every
file is read back through the schemas sous uses on published repositories, so the scaffold validates. The scaffold
is files only: run `git init`, commit it, and add the remote you publish from before releasing, since
`sous repo release` reads and writes tags and fails in a directory git does not track.

After the scaffold, the command runs [`sous init`](commands.md#sous-init-directory) in the same directory, so the
repository is also a sous project. Init imports a `CLAUDE.md`, an `AGENTS.md` or skills in `.claude/skills/` that
the directory already holds, and with nothing to import it writes a starter memory,
`.sous/memories/project.tpl.md`, which says this is a sous recipe repository and names the core skills an agent
loads before changing anything. It then runs the first build, which compiles the memories file and installs the
core skills. Init asks what happens to files an existing `CLAUDE.md` or `AGENTS.md` includes, and, in a directory
with a `.git` folder, whether to install the git hooks; `--yes`, `--move-includes`, `--copy-includes` and
`--leave-includes` are passed through, as are `--no-build` and `--dry-run`, and `--yes` installs the hooks. A
directory that already holds a sous config keeps it, and init is skipped with a note.

The command never replaces a file that exists, so it is safe to run in a directory that already holds a README
or a `.gitignore`. A file that exists (`README.md`, `CONTRIBUTING.md`, `sous.repo.yaml`, the workflow, the example
recipe's files) is left as it is and named in a note; when it keeps an existing `sous.repo.yaml`, it writes no
example recipe, which that manifest would not list. `.gitignore` and `.gitattributes` each gain a block between
sous's marker comments, below the lines already there, and a second run leaves them as they are. The
`.gitattributes` block, `* text=auto eol=lf`, keeps every checkout at LF line endings: sous hashes recipe files
byte for byte, so a checkout that turned them into CRLF (git on Windows, by default) would change every
recipe's hash. `--overwrite` replaces the existing files with
the scaffold's. `--force` is the same flag as `--yes`; it used to mean overwrite.

`sous.repo.yaml` says what the repository publishes, and each recipe folder carries one `sous.recipe.yaml` beside the files it contributes. The scaffold writes no
`sous.index.json`: `sous.repo.yaml` starts with a line saying comments are removed from it, and the first
`sous repo release` records the catalog of published versions below the fields you edit. `CONTRIBUTING.md` is
for agents: it says that contribution instructions are written for agents, and that `sous build` after cloning
installs the sous core skills, which explain how a recipe repository works. The scaffold follows
[`sous-io/the-pantry`](https://github.com/sous-io/the-pantry), a complete repository minus its recipes, and
its placeholder skill is named `SKILL.tpl.md` because it ends with a footer that only a render fills in. Nothing else is
fixed: recipe folders may live anywhere, and what makes a folder a recipe is that `sous.repo.yaml` lists its
path under `recipes`. Both hand-written manifests are YAML or JSON and never JavaScript, because manifests are
data: sous reads, validates and browses them without executing anything, before a repository is trusted, in a
dry run and in `sous repo release --check`. What trusting a repository authorizes is described under
[Trust](repositories.md#trust).

### Publish a project's own recipes

Any project can publish recipes too, without a separate repository. In the project, run:

```bash
sous repo init --for-project
```

It writes one file, `sous.repo.yaml` at the project's root, naming the project and listing `.sous/recipes/*`, the
folders a project's own recipes live in:

```yaml
# Note: Comments are systematically removed from this file.
formatVersion: 1
name: harbor-web
recipes:
  - .sous/recipes/*
```

Then it asks, one at a time, whether to add the CI workflow that checks and releases recipe changes, an example
recipe in `.sous/recipes/example`, and a section at the end of `README.md` saying how another project uses the
recipes. `--workflow`, `--example` and `--readme` answer yes ahead of time; `--no-workflow`, `--no-example` and
`--no-readme` answer no. Without a terminal, or with `--yes`, a question no switch answers adds nothing. The
README section sits between sous's marker comments, so the rest of the file is never touched. `--in-sous-directory`
writes the manifest into `.sous/` instead, where sous also looks for it. `--for-project` does not run
`sous init`; run it first if the project has no `.sous/` yet. A project with its own release pipeline adds one
step to it, `sous repo release --ci --push --yes`, instead of the workflow.

`--for-project` is optional: `sous repo release`, run in a project with no `sous.repo.yaml`, lists the
project's recipe paths and offers to create one at the project root listing them (`--create-manifest` answers
yes; see [Cut a release](#cut-a-release)).

## Write a recipe

Copy the example folder, edit its manifest, and make sure the `recipes` list in `sous.repo.yaml` covers its
folder: list the folder (`recipes:`, then `- recipes/workflow/task-files` under it), or a glob pattern that
matches it, such as `recipes/*/*`. A pattern is expanded the way a project expands its own recipe paths, so a
new folder under it is published with no edit to the list.

```yaml
formatVersion: 1
namespace: workflow
name: task-files
version: 0.1.0
description: >-
  Per-branch task files, with skills for starting and resuming work.
contents:
  - kind: skills
    include:
      - skills/**/*.md
```

`contents` groups are what a subscribing project receives, one group per kind, each with `include` glob patterns
relative to the recipe folder (and optional `exclude` patterns). Sous registers four kinds, `skills`, `memories`,
`prompts` and `config`, and a sous plugin may register more; the kind decides what happens to them in the subscriber's project, which the subscriber shapes with
[`recipes`](repositories-file-formats.md#recipes-what-each-content-kind-does). Field tables are in the
[recipe manifest](repositories-file-formats.md#sousrecipeyaml-the-recipe-manifest) reference, and recipe
metadata is the source of truth for the version: never edit the published data (the `published:` block of
`sous.repo.yaml`, or `sous.index.json`) by hand.

`namespace` and `version` may be left out. A recipe with no `namespace` gets one worked out from where it sits,
as a project's own recipe does (see [Namespaces](project-recipes.md#namespaces)): the nearest
`sous.namespace.yaml` above it that sets a `name`, then the first folder under the `recipes` path that found
it, then the project's names. A recipe with no `version` is released as `1.0.0` the first time, and the release
writes that version into its manifest.

?> To write a recipe for one project only, or to try one out before it is published, put it under that
project's `.sous/recipes/` instead: every build uses it from the working tree, with no release. See
[Your project's own recipes](project-recipes.md).

### Conditional contents, inline content and edits

`contents` is added to the subscriber's config, so any of its values may be a
[config expression](configuration.md#config-expressions), evaluated in the subscriber's project with the
recipe's own answers. An optional part of a recipe is a variable the subscriber answers, and a condition on it:

```yaml
variables:
  - name: jiraEnabled
    type: boolean
    prompt: Should the Jira capability be installed?
    description: Installs the Jira skills. The default leaves them out.
    example: "true"
    default: false

contents:
  - kind: skills
    include:
      - skills/**/*
    exclude:
      - $if:
          expr: "harness.id != 'claude-code'"
          then: skills/session-harness/**/*
      - $if:
          expr: "jiraEnabled != true"
          then: skills/jira-*/**/*
```

An `include` item may also be content written in place, with the path it is treated as having
(`{ $inline: "...", path: skills/hello/SKILL.md }`), and a value anywhere may come from a file with
`{ $file: documents/rules.json }`, relative to the recipe folder. A recipe can also change files it does
not own, such as a setting in `.claude/settings.json`, with a top-level `edits` list. The forms are in
[Contents are config](repositories-file-formats.md#contents-are-config) and
[Edits](repositories-file-formats.md#edits).

A subscriber's build fails on a contents group whose kind no plugin registers.
`sous repo release` refuses such a kind when nothing the recipe names could register it (no
`requires.plugins`, no `subscribes`, no plugin of its own), and warns otherwise, so a typo such as
`claude-code-plugn` is caught before it is published.

### Shipping memories

A memory is a fragment of an agent's always-loaded instructions. A recipe ships one with a `contents` group of
`kind: memories`:

```yaml
contents:
  - kind: memories
    include:
      - memories/**/*.md
```

Plain `.md` files are copied as they are; a file named `*.tpl.md` renders through LiquidJS with the subscriber's
answers in scope. The recipe never says where a memory lands. A subscriber includes every memory of every recipe
it holds directly with one line, `@#memories/**/*.md`, which lists a file at
`#memories/<namespace>/<recipe>/<path under the pattern's static base>`. A recipe held only through `depends` is
a library and contributes none. The build warns a subscriber whose output includes none of a memory it
publishes, so a memory is never silently lost. See
[Recipe memories](repositories-consuming.md#recipe-memories) for the subscriber's side.

A recipe's files compile exactly the way a project's own `entryGlob` target does, so the
[`.tpl.` convention](configuration.md#templates-and-the-tpl-convention) applies unchanged inside a recipe. A
template may include a file from a recipe this one depends on through the reserved `~` sigil, resolved against
this recipe's own `depends` and `subscribes` at their pinned versions; see
[Including recipe files in your own templates](repositories.md#including-recipe-files-in-your-own-templates).

### Recipes that ship sous plugins

A recipe may ship a sous plugin: code that extends sous itself, with the same plugin interface an npm
plugin uses. It is one self-contained bundled file, because sous never runs `npm install` for a recipe.
The same rule holds for anything else in a recipe that runs, such as a helper script or a hook. The
manifest names the bundle, and optionally its type declarations:

```yaml
# sous.recipe.yaml
plugin:
    bundle: plugin/index.js
    types: plugin/index.d.ts      # optional
```

Nothing in a repository runs until the subscriber trusts the repository, so the trust question is the
gate for a recipe's plugin as for its other content. A project's own recipe (see
[Your project's own recipes](project-recipes.md)) asks no trust question: its plugin is code in the project
itself. Sous copies a recipe plugin's `.d.ts` file into the
subscriber's `.sous/types/`, so other plugins in that project see its types; a plugin with no `.d.ts`
still works. A recipe may also require plugins from npm, each with a version range:

```yaml
# sous.recipe.yaml
requires:
    plugins:
        sous-plugin-claude-code: "^1.0.0"
```

A subscriber is offered the missing plugin when they subscribe, and `sous build` and `sous update` stop,
before writing anything, while a required plugin is missing or outside its range. When npm cannot install it, sous adds
"Perhaps the required plugin ships as part of a recipe?": a plugin shipped inside a recipe has no npm
name, and a recipe that needs one lists that recipe under `subscribes` (never `depends`, whose plugins are
never loaded). See
[Subscribe to a recipe](repositories-consuming.md#subscribe-to-a-recipe). How a plugin is written is in
[the `@sous-io/sous-plugin-api` README](https://github.com/sous-io/sous/blob/main/packages/sous-plugin-api/README.md).

## Copy files from elsewhere in the repository

`copies` lets a recipe ship files that live outside its own folder, anywhere in the same repository, with no
second copy kept by hand. Two common uses:

- a skill that carries the project's `docs/` folder as reference files, so an agent reads the same docs people do;
- several recipes that share one partial, kept once in the repository.

A repository holding a project's docs and one recipe that ships them inside a skill:

```text
docs/guides/install.md
docs/adrs/0001-use-postgres.md
recipes/widget/api-docs/sous.recipe.yaml
recipes/widget/api-docs/skills/about-widget-api/SKILL.tpl.md
```

```yaml
# recipes/widget/api-docs/sous.recipe.yaml
formatVersion: 1
namespace: widget
name: api-docs
version: 1.0.0
requires:
  sous: ">=1.8.0"
copies:
  - include:
      - docs/**/*.md
    exclude:
      - docs/adrs/**
    destination: skills/about-widget-api/references/project-docs
    verbatim: true
contents:
  - kind: skills
    include:
      - skills/**/*
```

The copy brings `docs/guides/install.md` into the recipe as
`skills/about-widget-api/references/project-docs/guides/install.md`, and leaves the decision records out. From
then on the copied file is an ordinary file of the recipe at that path, so the `skills` group publishes it with
the rest of the skill. A subscriber's project gets `.claude/skills/about-widget-api/references/project-docs/guides/install.md`.

Write `copies` above `contents`, as here: the order means nothing to sous, but it reads as what happens, files
copied in first and then published. The example manifest `sous repo init` writes holds a copy like this one,
commented out, to start from.

### The settings of a copy

`copies` is a list; each entry is one copy:

- `include` (`string[]`, required, at least one): glob patterns naming the files to copy. Patterns match dot
  files and dot folders like any other name (`docs/**` matches `docs/.config/x.md`).
- `exclude` (`string[] = []`): glob patterns for files the copy leaves out. An excluded file is never copied,
  hashed, downloaded or cached.
- `relativeTo` (`"repo" | "recipe" = "repo"`): where `include` and `exclude` start.
  - `repo`: the repository's root, the folder holding `sous.repo.yaml` (for one of a project's own recipes, the
    project root). A pattern may not start with `..`.
  - `recipe`: the recipe's own folder. A pattern may start with `..` segments (`../../docs/**/*.md`), and only
    there: `..` anywhere else in a pattern is refused, and so is a pattern that climbs above the repository's root.
- `destination` (`string`, required): the folder inside the recipe the files land in. A plain relative path:
  no glob characters, no `.` or `..` segments, no leading or trailing slash.
- `verbatim` (`boolean = false`): how sous treats the copied files.
  - `false`: exactly like the recipe's own files. A file with `.tpl.` in its name is rendered and loses `.tpl.`;
    any other text file is read for include lines.
  - `true`: each file is written byte for byte under its own name, `.tpl.` included, and never read for include
    lines. Use it for docs, which may hold `{{`, `@` or `.tpl.` names that mean something else there. A template
    that includes a `verbatim: true` file gets its text exactly as written.
- `modifyPath` (optional): changes where each file lands below `destination`; see below.

A copy holds plain values only. Every subscriber must fetch the same files, so an expression (`$if`, `$expr`,
`$file`) anywhere in `copies` refuses the whole manifest:

```text
copies[0]: holds an expression ('$if'); 'copies' takes plain values only, because every subscriber must fetch the same files
```

A copy with any other problem (a missing `destination`, a `relativeTo` of `project`) is left out alone, with the
reason, the way any entry sous cannot read is ([Content sous does not know](repositories-file-formats.md#content-sous-does-not-know));
the other copies still apply. `sous repo release --check` fails on it.

### Where a copied file lands

Without `modifyPath`, a file keeps its path below the fixed part of the first `include` pattern that matches it,
the same rule `contents` uses: `docs/**/*.md` keeps `guides/install.md` of `docs/guides/install.md`, a pattern
with no fixed part (`**/*.md`) keeps the whole path, and a pattern with no wildcard (`docs/install.md`) keeps the
file's name. The file lands at `<destination>/<that path>`.

`modifyPath` replaces that rule. It is applied to the file's whole path from where the patterns start (the
repository's root for `relativeTo: repo`; the recipe's folder for `relativeTo: recipe`, so
`../../docs/guides/install.md`), and the result goes under `destination`. It takes four forms. In each example
below, the copy has `include: [docs/**/*.md]` and `destination: references`.

1. **A string** is removed from the start of the path, and only there:

   ```yaml
   modifyPath: docs/
   ```

   `docs/guides/install.md` lands at `references/guides/install.md`. A path that does not start with the string
   is left as it is.

2. **A regular expression**, written as a string between slashes with optional flags, JavaScript syntax. Its
   match is removed: the first match, or every match with `g`.

   ```yaml
   modifyPath: /-draft/g
   ```

   `docs/guides/install-draft.md` lands at `references/docs/guides/install.md`. The path still starts with
   `docs/`, because `modifyPath` works on the whole path.

3. **An object** `{ find, replace }`: `find` is a string (matched only at the start) or a regular expression, as
   above, and `replace` (`string = ""`) goes in its place. With a regular expression, `replace` may use captured
   groups (`$1`).

   ```yaml
   modifyPath:
     find: '/^docs\/(\w+)\//'
     replace: "$1-"
   ```

   `docs/guides/install.md` lands at `references/guides-install.md`.

4. **A list** of any of those, applied in order, each on the result of the one before:

   ```yaml
   modifyPath:
     - docs/
     - find: '/-draft(\.md)$/'
       replace: "$1"
   ```

   `docs/guides/install-draft.md` lands at `references/guides/install.md`.

Write a regular expression in single quotes in YAML, so its backslashes stay as they are. A result that is
empty, absolute (`/x`, `C:x`), holds a backslash or a NUL, or holds an empty, `.` or `..` segment is refused,
naming the file:

```text
The file 'docs/install.md' of core/example copies[0] would land at '' under 'references', but a landing path must not be empty.
  Change the copy's 'modifyPath' so every file it copies keeps a plain relative path: forward slashes, and no '.' or '..' segment.
```

### Rules to know

- **`contents` still decides what subscribers receive.** A copy only puts files into the recipe; a copied file
  reaches a subscriber only when a `contents` group matches its landing path, and as that group's kind. A copied
  file no group matches is still fetched with the recipe, and the recipe's templates can include it. To share a
  partial, copy it into a folder no `contents` group covers and include it:

  ```yaml
  copies:
    - include:
        - shared/partials/review-rules.md
      destination: _partials
  contents:
    - kind: skills
      include:
        - skills/**/*
  ```

  ```markdown
  @~review/checklist/_partials/review-rules.md
  ```

  A copied file can be a memory, a `config` layer or a skill, and a `$file` in the recipe's `contents` or `edits`
  can name one by its landing path.
- **Only files git tracks are copied.** An untracked or ignored file under a copied folder is never shipped. A
  working copy that is not a git checkout takes every file on disk instead. `.git` folders and the
  repository's `sous.index.json` are never copied.
- **A copied file wins over the recipe's own file** at the same path, and a later copy in the list wins over an
  earlier one (which also settles two files `modifyPath` sends to one path). To keep the recipe's own file, add
  its path to the copy's `exclude`. `sous repo release --check` lists every such path with both files, and a
  build that reads the recipe from a working copy (a project's own recipe, or one linked with `sous repo link`)
  warns about each one. A subscriber's build of the installed recipe does not, since only the author can fix it:

  ```text
     WARNING:
    recipes.copy-warnings: In the recipe tooling/example, the copied file 'docs/install.md'
      (copies[0]) replaces the recipe's own file 'skills/example/install.md'.
  ```

- **A copy's `exclude` keeps a file from ever reaching subscribers.** It is not in the recipe at all. A
  `contents` group's `exclude` only keeps a file from being installed: the file is still in the recipe, and a
  template can still include it.
- **A copy stays inside its repository.** A pattern that climbs above the repository's root, and a matched file
  whose real path is outside it, are refused at release and at build, naming the recipe and the path. A symbolic
  link among the matched files is refused too, and so is a file reached through a linked folder; name the real
  file or folder in the patterns instead. A matched file whose name holds a backslash is refused as well, since
  Windows reads the backslash as a separator; rename it, or exclude it:

  ```text
  The recipe core/example copies 'docs/link.md', which is a symbolic link.
  ```

- **A copied file cannot be a handler or a plugin bundle.** `handlers` and `plugin` are looked up in the
  recipe's own folder only.
- **An edit to a copied file is a change to the recipe**, even when nothing in the recipe's folder changed, so it
  needs a version raise like any other change. A docs folder that several recipes copy raises every one of them:
  `sous repo release --bump patch` raises each recipe whose copied files changed, and `--check` refuses a
  published version whose copied files changed since its tag:

  ```text
  version 0.1.0 was already published as the tag 'core/example@0.1.0', and a file its copies bring in from elsewhere in this repository has changed since. A published version never changes: bump the version in this manifest, or with 'sous repo release --bump patch'.
  ```

  `--ci` and `--no-bump`, which raise no versions, refuse it too, saying `and this recipe's files, or the files
  its copies bring in from elsewhere in this repository, have changed since it.`

  A release also refuses to run while a copied file has uncommitted changes, listing it as
  `docs/install.md (copied into core/example)`.
- **Older versions of Sous build the recipe without the copied files.** Sous 1.2.0 to 1.7.1 do not know
  `copies`, leave it out, and build the recipe as if it had none: a skill arrives without its reference files,
  a partial include fails. Set `requires.sous` to `">=1.8.0"`, as the example does, when the recipe needs them
  ([Require a version of sous](#require-a-version-of-sous)). Sous 1.7.1 then leaves that version out, takes the
  newest version of the recipe it can use, and says so; Sous 1.2.0 to 1.7.0 do not read `requires` and build
  the recipe without its copied files either way. A Sous older than 1.2.0 refuses the manifest.

### Telling the agent the copied docs are there

A skill loads only what its `SKILL.md` names, so say where the copied docs are and when to read them. In a
`SKILL.tpl.md`, `{{ sousOutputDir }}` is the folder the compiled `SKILL.md` is written to, so the path is right in
every project and for every coding tool:

```markdown
The Widget API's own documentation is in `{{ sousOutputDir }}/references/project-docs/`, one file per
page of the project's `docs/` folder. Read `guides/install.md` there before changing the installer.
Links inside those files point at the project's repository layout, so a link to a file outside `docs/`
may not resolve here; search the folder for the page instead.
```

Links inside copied docs work only when their target was copied too, at the same relative place.

### What `--check` lists

`sous repo release --check` lists, for every recipe that has copies: the files each copy ships, with their count
and total size and where each lands; every path where two files land, with the file that wins; every copied file
no `contents` group publishes (a plain listing, not a problem); and a note when `requires.sous` admits a Sous
older than 1.8.0. From a release test:

```text
The copy copies[0] of core/example ships 1 file (8 bytes) into skills/example/references:
- docs/guides/usage.md, landing at skills/example/references/guides/usage.md

In core/example, two files land at the same path. The file that replaces the other is the one shipped:
- In the recipe core/example, two copied files land at 'skills/example/references/install.md': 'notes/install.md' (copies[1]) replaces 'docs/install.md' (copies[0]).

No contents entry of core/example publishes these copied files. They are still fetched with the recipe, and its templates can include them:
- copies[2]: partials/install.md (its only file)

core/example uses 'copies', and its requires.sous does not limit it to Sous 1.8.0 or later. Sous versions before 1.8.0 drop 'copies' and build this recipe without the copied files. If the recipe needs them, require Sous 1.8.0 in its manifest with requires: { sous: ">=1.8.0" }.
```

A copy that ships no files says why: `The copy copies[0] of core/example ships no files into references: its
patterns match no file git tracks.`, or, when every file it matches is replaced by a later copy's file at the same
path, `... ships no files into references: a later copy replaces every file it matches, as listed below.`, above
the list of paths where two files land. The note about older Sous versions is the only message `--check` prints
about them for a recipe with copies, and a `requires.sous` that admits only Sous 1.8.0 or later removes it. The
same report is the `copies` field of `--check --json`; see
[`sous repo release`](commands.md#sous-repo-release).

A release records each version's copies in the published data: the patterns, relative to the repository's root,
and a hash of the copied files, and, in the tag message, a `Sous-Copies-Hash:` line. A subscriber downloads the
copied files from the same tag and checks them against that hash. In a repository that publishes through its
tags alone, a version whose tag has no `Sous-Copies-Hash:` line (a tag made by hand, or by Sous 1.7.x) gets its
copies hashed from a checkout of the tag, so it still builds with its copied files. The formats are in
[`sous.index.json`](repositories-file-formats.md#sousindexjson).

## Require a version of sous

`requires.sous` names the Sous versions a recipe works with. A subscriber's sous outside the range leaves
that version of the recipe out when it chooses one, takes the newest version it can use, and says so; a
project whose lockfile already pins the version stops until the subscriber upgrades sous (see
[When a recipe needs a newer sous](repositories-consuming.md#when-a-recipe-needs-a-newer-sous)). The index
publishes each version's `requires`, so an older sous decides without downloading the version.

```yaml
# sous.recipe.yaml
requires:
    sous: ">=1.9.0"
```

A range has its plain npm meaning, as in `depends`: `">=1.9.0"` is 1.9.0 and later, `"1.9"` is any 1.9.x,
and a bare `"1.9.0"` is exactly 1.9.0. `sous repo release` warns about an exact version, since every later
sous would refuse the recipe:

```text
Warning: core/example sets requires.sous to "1.9.0", which means exactly Sous 1.9.0, so every later version of Sous refuses it. Write ">=1.9.0" instead to accept Sous 1.9.0 and every version after it.
```

**When to set it.** A sous that does not know a key leaves it out and reads the rest of the manifest
([Content sous does not know](repositories-file-formats.md#content-sous-does-not-know)). Using a key a newer
sous added is fine when the recipe still does the right thing without it, in which case an older subscriber
simply goes without that feature. When the recipe would do the wrong thing without it (a key that narrows
what `include` matches, for example), set `requires.sous` to the version that reads it. A sous that predates
`requires` (1.7.0 and earlier) ignores it too, so for those the release's warnings about keys only newer
sous versions read still apply.

## Declare the variables a recipe needs

A recipe that needs a value from the project asks through a **definition**: a published specification, never a
value. Sous asks the question only when a recipe the project holds needs the variable and no valid answer is in scope.

```yaml
variables:
  - name: qaTaskRoot
    type: path
    prompt: Where should the review notes be stored?
    description: >-
      This recipe writes one review note per branch, and this setting is the
      directory those notes are read from and written to. The default keeps them
      inside the project's .sous directory, which git already partly ignores.
      Any local path works, relative to the project root or absolute.
    example: ~/qa-notes
    default: .sous/qa-notes
    required: true
    scope: shared

  - name: qaServiceToken
    type: string
    env: QA_SERVICE_TOKEN
    prompt: What is this project's review service token?
    description: >-
      The review service is called once per run and authenticates with a token
      issued per project. There is no default, because a token belongs to one
      person on one machine; create one under Settings, then Tokens.
    example: qa_0123456789abcdef0123
    secret: true
    scope: local
    validate:
      minLength: 20
```

- **`name` is camelCase**, and it is how templates refer to the variable. `type` is `string`, `number`,
  `boolean`, `enum`, `path` or `url`. `required` defaults to true. A `path` answer that starts with `~` renders with
  the home directory in its place (see [How a template reads an answer](repositories-variables.md#how-a-template-reads-an-answer)).
- **A description explains, a prompt asks.** Both `description` and `example` are required, and a manifest missing
  either is refused. Write the description in full sentences: what the setting is for, what the default does, and
  what else is acceptable; write the prompt as one plain question. It is also what `sous vars show <name>` prints.
- **An example is documentation, a default is a value.** Sous never stores an example and never offers it as
  the answer; it only shows it beside the question. Use `default` for a value a project should actually start
  with, and put the same text in both only when the sample answer is the right starting value.
- **`env` is the environment variable** an answer binds to. Omit it and the answer binds to the shared rung of
  the resolution ladder, derived from the name: `apiUrl` becomes `SOUS_VAR_API_URL`. Name it explicitly to reuse
  a value the environment already carries, such as `GITHUB_TOKEN`; `x-intentional: true` then silences the
  release warning about claiming a well-known name (`PATH`, `HOME`, `USER`, `SHELL`, `GITHUB_TOKEN`,
  `GITLAB_TOKEN`, `NPM_TOKEN`, or anything starting `AWS_` or `SOUS_`, except the `SOUS_VAR_` names sous
  derives itself). Two definitions of the same name share one variable; two of **different** names
  claiming the same one is an error.
- **`priority: high`** asks the variable at `sous subscription add` and `sous update` even though it has a
  default, offering that default, and even when it is optional. Without it (`standard`), a default that fits
  answers the variable and nothing is asked. Mark a variable `high` when the subscriber should confirm its
  default, for example a placeholder such as `my-team` that every project is expected to replace. Only
  sous 1.4.0 or later reads it: `sous repo release` warns about each recipe that uses it, because sous 1.2.0
  or later but older than 1.4.0 ignores it, and a sous older than 1.2.0 cannot read the manifest at all.
- **`allowEmpty: true`** makes an empty answer (`NAME=""`) valid. Without it an empty answer is not valid, for
  an optional variable too: it is refused when given up front, Enter with nothing typed skips an optional
  question, and an empty value already stored counts as no answer (see
  [Empty answers](repositories-variables.md#empty-answers)). Set it only when "deliberately empty" means
  something different from "not answered", for example a prefix that may be blank. Only sous 1.5.0 or later
  reads it, and `sous repo release` warns about each recipe that uses it; an older sous ignores it and accepts
  an empty answer for an optional variable only. Taking it away is a tightening, so it is a major bump.
- **A variable needs no `default`.** Without one, every template, hook and plugin that uses it must handle the
  missing value; the `about-sous-recipes` skill holds the rules and examples.
- **`secret: true`** hides the value everywhere sous prints it, and **`scope`** picks the file the answer is
  written to: `shared` for the committed `.sous/.env`, `local` for the env override for this project on the
  subscriber's machine (`sous vars ask --for-me`, the default for it). A secret
  is always stored locally: one that leaves `scope` out is scoped `local`, and one declared `shared` is rejected.
- **`validate`** carries `pattern`, `minLength`, `maxLength`, `min`, `max` and `enum`. A published `pattern` runs on
  a worker under a time budget, so one that backtracks forever fails validation rather than hanging the person
  answering, and the message names your pattern. Within a major version a schema may only LOOSEN: tightening a
  constraint is a major bump, because an answer a project already stored may stop fitting, and `sous vars ask`
  then asks it again.
- **Reading another recipe's variable** needs no definition: list that recipe under `depends` and use the name in
  your templates. Redefining it makes a second definition, which sous combines with the first; see
  [Two recipes, one name](repositories-variables.md#two-recipes-one-name).
- **Further reading:** [Recipe variables](repositories-variables.md) covers how an answer is found at build
  time; [Variable definitions](repositories-file-formats.md#variable-definitions) is the full field table.

## Declare dependencies and co-subscriptions

`depends` fetches and pins a recipe whose files stay OUT of a subscriber's output but are addressable from your
own templates, and from the templates of any project whose lockfile pins it. `subscribes` is a co-subscription: its
files DO enter the output, which is how a curated bundle is built. Under either list, the other recipe's questions
are asked and its answers reach your templates. Both hold plain strings naming their target by where it lives.

```yaml
depends:
  - workflow/qa-helper                                       # a sibling: ^ its version at release
  - workflow/qa-helper@1.1.4                                 # a sibling at exactly one version
  - github://sous-io/the-pantry/workflow/sat@^1.0          # another repository
  - gitlab://gitlab.example.com/group/subgroup/proj/-/qa/lint  # a self-hosted host, with subgroups
  - https://github.com/acme/recipes/tree/main/recipes/lint     # a URL copied from the browser
subscribes:
  - quality/code-review                                      # co-subscribed: its files land too
```

A **bare ref** is a sibling in this repository; with no range it means `^<the sibling's version at release>`, any
later version with the same major. A location names another repository: a
locator, an HTTPS or SSH URL, or a URL copied from the browser. A ref is stored and printed as its published
**identity** (namespace and recipe), never as a folder path. Any spelling that settles to one identity is
accepted, including a folder path or a pasted browser URL: a recipe stored at `recipes/shared/sat/` and
published as `workflow/sat` may be written `github://owner/repo/workflow/sat` or
`https://github.com/owner/repo/tree/main/recipes/shared/sat`, and the release settles the second through the
other repository's index. The optional range after `@` follows npm's rules, and may be exact when your recipe needs
certainty; nothing else pins a dependency to one version except the subscribing project's lockfile. `local://` locators and `repo:`
short names are refused: a local repository is a consumer's convenience, and a short name is one project's
private label. See [Dependencies named by location](repositories-file-formats.md#dependencies-named-by-location)
and every accepted spelling in [Ref forms](repositories-file-formats.md#ref-forms).

### Recommend other recipes

`recommends` names recipes that make yours work better but that it does not need. Sous offers each one to the
subscriber, showing your `reason`, and subscribes to it only when the subscriber says yes; a subscriber who says
no is not asked again. Use it for anything a subscriber could reasonably do without, and keep `subscribes` for
what your recipe cannot work without.

```yaml
recommends:
  - quality/lint-rules
  - ref: quality/test-coverage
    reason: >-
      /review flags untested changes much more precisely when the coverage skill is present. Skip it if your
      project has no test suite.
  - ref: github://sous-io/the-pantry/workflow/task-files@^1.2
    reason: Lets /review attach its findings to the current task file.
```

An entry is a ref, written exactly as a `subscribes` entry is, or `{ ref, reason }`. Write the `reason` for
someone deciding whether to say yes: what the other recipe adds to yours, and when to skip it. It is shown
shortened when it is long, so put the point in its first sentence.

!> A sous older than 1.2.0 refuses a manifest that holds `recommends`, so every subscriber needs sous 1.2.0 or
later once your recipe uses it. `sous repo release` warns about each recipe that does.

A recommended recipe may be missing, because the subscriber declined it, so a recommendation gives your
templates nothing: an include line resolves only against your recipe and what it lists under `depends` or
`subscribes`, and a recommended recipe's questions are asked only when the subscriber accepts it. Write your
instructions so they still read correctly without it ("if the task-files skill is present, ...").

## Cut a release

`sous repo release` publishes new versions: one run raises versions, writes the published data, commits what
changed, and cuts the tags. Run it inside the repository, with your recipe changes committed.

```term
$ sous repo release
▶ The release this would make:

    workflow/qa-helper: 0.1.0 becomes 0.1.1 (a patch step; the tag would be
                        workflow/qa-helper@0.1.1)

  Left alone:
    workflow/qa-variables: its files have not changed since workflow/qa-variables@0.1.0.

  This run would:
    Raise the versions listed above, in the manifests that declare them.
    Write the published data into sous.repo.yaml published, with each version's dependencies resolved.
    Commit the changed files and the published data together.
    Cut one annotated tag per version, dependency-first, each carrying its content hash.
    Push nothing; pass '--push' to push what it makes.

Publish these versions? yes

▶ Publishing:

  workflow/qa-helper: 0.1.0 becomes 0.1.1.
  written  sous.repo.yaml
  Committed: Release workflow/qa-helper@0.1.1
  Created the tag workflow/qa-helper@0.1.1.
```

That run leaves out the banner and the checking step, and prints how to push once it finishes. The plan comes first
and a run asks once before changing anything; `--yes` answers ahead of time and `--dry-run` prints the plan and
stops. Three facts about each recipe decide that plan and nothing else does: whether it is in scope, whether its
files changed since the tag that last published it, and whether its version was already raised past that tag. The
third case is what a merge looks like to continuous integration: the bump is done, so the run only publishes it.

Where the published data goes is the repository's choice: embedded in `sous.repo.yaml` under `published:`
(where a repository that has published nothing puts it), in `sous.index.json` or another `.json` file, or
nowhere but the release tags (`index: tags`). Each form, and what a release writes in it, is in
[Where the published data lives](repositories-file-formats.md#where-the-published-data-lives). Every annotated
release tag's message carries the version's content hash on a line of its own, `Sous-Hash: sha256-...`, in every
form.

Each new version's entry also records what it installs: every skill, memory, prompt and config file its
`contents` groups match, each with a hash over its files ([What each version
installs](repositories-file-formats.md#what-each-version-installs)). That is how a subscriber's `sous update` and
build say which items an update adds, changes and removes before fetching anything. A version published
before sous 1.6.0 keeps its entry as it is, so an update to or from it says the contents summary is not
available. The first release that records contents in a repository's published data warns that only sous
1.6.0 or later reads them; a subscriber on an older sous ignores them.

`--namespace <ns>` and `--recipe <ns/name>` narrow the run and both repeat; `--bump <level>` is `patch` (the
default), `minor`, `major` or `prerelease`; `--no-bump` raises nothing; `--include-unchanged` releases every
recipe in scope, changed or not; `--check` only reads, validating, failing on any problem the release would
refuse and on a change to a recipe whose [`submissions`](repositories-file-formats.md#the-submissions-block)
block says it takes no proposals, and reporting how merging would rewrite the committed published data without
failing on it (`Merging rewrites <file>, because:`, then each reason), since that data is the release's output;
and `--ci` is the merge preset: never bump, accept the plan, never ask, fail on anything unbumped. Every flag
this command takes, `--tag`, `--push`, `--publish-dependencies` and `--create-manifest` among them, is in the
[command reference](commands.md#sous-repo-release).

A key the running sous does not know, anywhere in a manifest it releases (a typo, or a key a newer sous
reads), is a warning listed before the "Publish these versions?" question; the release still publishes on
yes or `--yes`. `--check` lists the same keys as errors and fails, so a typo cannot be merged:

```text
Warning: the key "exlude" in contents[0] is not known to this version of Sous (1.8.3). It is a typo, or a key a newer Sous reads.
  In tooling/lint
```

`--bump` and `--no-bump` contradict each other, and so do `--check` and `--ci`; sous refuses the combination and
says which one to keep. `--ci` implies `--no-bump` and `--yes`, accepting the plan it prints rather than asking,
but it deliberately does not imply `--push`, so what a workflow pushes stays visible in the workflow file. Under
either, a recipe whose files changed without a bump is an error naming its manifest and the colliding tag.

`--push` pushes the branch to `origin`, plus every release tag that the published data names, that this checkout
holds and that `origin` lacks (with `index: tags`, every release tag the checkout holds that `origin` lacks).
That includes tags an earlier run cut without `--push`, so the pushed published data never names a tag
subscribers cannot fetch. The tags go first, then the branch. A `--push` run with nothing new to release still
pushes them, which is how to send a release you made without `--push`.

A run with no new version still rewrites the published data when it differs from what the repository publishes
(a recipe retired or moved, a namespace description changed, data written by an older sous), lists why, and
commits it as `Update the published data of <name>`. It asks first, unless `--yes` or `--ci` is given.

### What a release writes for you

A release fills in what a repository left out, so the first release of a project's own recipes needs nothing
written by hand:

- **No `sous.repo.yaml`.** When there is none in the directory, its `.sous/` directory or any directory above,
  the release lists the project's recipe paths (`projectRecipes.paths`, `.sous/recipes/*` by default) and asks
  whether to create `sous.repo.yaml` at the project root, listing them. `--create-manifest` answers yes; without
  a terminal and without it, the release fails naming the switch. The new manifest holds only `recipes`, so its
  published data is embedded. `--check` and `--dry-run` never create it: their error says to run the release
  without them, or to run `sous repo init --for-project`.
- **No `version`.** A recipe whose manifest names none is released as `1.0.0`, and the release writes
  `version: 1.0.0` into the manifest, in place, keeping its comments. A recipe that already has release tags but
  names no version is an error.
- **A namespace worked out from outside the recipe.** When a recipe's namespace came from the project's sous
  config `name`, its `package.json`, its git `origin` or its folder's name, a later change to any of them would
  change the recipe's published key. So before publishing it, the release writes a `sous.namespace.yaml` holding
  `name: <namespace>` in the folder holding the recipe (or sets `name` in the one already there, in place). If
  that file would change the key of another recipe, the release takes it back and stops, asking you to add
  `namespace:` to the manifests instead.
- **A dependency the repository does not publish.** When a recipe it publishes depends, with no location, on one
  of the project's own recipes that `sous.repo.yaml` does not list, subscribers could never install it. The
  release lists those recipes and asks whether to publish them too; `--publish-dependencies` answers yes, and
  declining stops the release. Yes adds their folders to `recipes` (and writes a `sous.namespace.yaml` for one
  whose namespace came from its folder, so its key stays the same). Without a terminal and without the switch
  the release fails naming it. `--check` and `--dry-run` report it as an error.

`--yes` answers neither of the two questions above; only their own switches do. A first release that should
ask nothing passes all three:

```bash
sous repo release --create-manifest --publish-dependencies --yes
```

The release commits every one of these changes before it cuts the tags. A repository that keeps its published
data in its tags alone (`index: tags`) is the exception under `--ci`, which changes no file there: each of these
changes is an error saying to commit it first, or to run the release on a machine.

### The branch rule

The default branch is whatever `origin/HEAD` points at. On any other branch a release bumps and commits but cuts
no tags, and says why: tags are cut on the default branch, by continuous integration after the merge. Pass
`--tag` to cut them anyway, which is what a repository with no automation wants; a clone that was never told its
default branch (one with no remote) treats every branch as the default.

### The sibling rule

Tags are cut **dependency-first**, so a recipe is never published before something it depends on, and every
sibling it depends on must be a version that exists once the run's own tags are counted. A sibling **never
published** stops the run, naming the tag to cut. One that was published, has changed since, and sits **outside
this release's scope** is fine: the release depends on the last published version, and warns.

```text
   WARNING:
  recipes/workflow/qa-variables/sous.recipe.yaml:
  'workflow/qa-helper' has changes since 'workflow/qa-helper@0.1.0' that are outside this
    release's scope; 'workflow/qa-variables@0.1.1' will depend on 'workflow/qa-helper@0.1.0'.
```

Each version's dependencies are written into the index as ranges: the range the manifest declares, or
`^<the sibling's version at release>` for a sibling named with no range. A consumer resolves those ranges, and
its own lockfile pins what it got; that lockfile is the only lock. Each dependency also records the manifest
entry that brought it in and whether it is a co-subscription or a build dependency, and each version records the
variable definitions its manifest publishes, so `sous recipe show` and `sous subscription add --dry-run` can say
what a recipe installs and asks before anything is fetched. A published version never changes: its content
hash, its dependencies and its variable definitions are carried forward exactly as published, and a
disagreement is an error telling you to bump rather than republish
([what is checked](repositories-file-formats.md#sousindexjson)). A version counts
as published once its tag exists, and the tags are the backstop, so a tagged version missing from the index is
rebuilt from it, dependencies included, whenever the index is regenerated. A bump edits the manifest in place, so comments, field order and layout survive; a folded
block of YAML prose may be re-wrapped and the space before a trailing comment collapsed to one.

!> A release commits the files it changed (version bumps, a first version, a namespace file, the repository
manifest, the published data), and nothing else; the only other commit sous ever makes for you is
`sous repo submit --commit`. It refuses to run while anything it publishes or writes has uncommitted changes:
every recipe folder it publishes, `sous.repo.yaml`, the index file when the published data is one, and any
`sous.namespace.yaml` it is about to write, because a tag names one commit and the published data records what
each recipe folder holds right now. A file the same run wrote earlier (a `sous.repo.yaml` it just created, for
example) does not count.
Uncommitted changes to any other file (such as the project files a newer sous rewrites when it runs its
migrations in a continuous integration checkout) do not stop it, and its commit leaves them out. It also
refuses when git does not know who is committing: set `git config user.name` and `git config user.email` first, or
give that identity to the account a continuous integration job runs as (the scaffolded workflow already does).

### Retire or move a recipe

To retire a recipe, remove its folder and its line under `recipes` in `sous.repo.yaml`; never delete its
tags. The next release keeps every version it published in the index, marked retired, so projects that pin
it keep building. To point subscribers somewhere, name replacements under `retired`:

```yaml
retired:
  acme/widget:
    replacements:
      - acme/gadget                         # a recipe this repository publishes
      - github://other/recipes/tools/widget # a recipe in another repository
```

A recipe that moved to another repository is retired the same way, naming its new home. The next release
writes the retirement into the published data, even when it publishes no new version. The fields and what
the release checks are in [Retired recipes](repositories-file-formats.md#retired-recipes); what a
subscriber sees is in [Retired recipes](repositories-consuming.md#retired-recipes).

### The scaffolded workflow

On GitHub, `sous repo init` writes `.github/workflows/sous-release.yml`, which runs the same command in its two presets,
calling the CLI from npm so nothing is installed into the repository. On a **pull request** it runs
`npx --yes @sous-io/sous repo release --check`, which only reads, so it is safe on an untrusted branch and
fails the pull request when a manifest is wrong or a published version changed, and notes how the merge will
rewrite the published data. On a **push to `main`** it
runs `npx --yes @sous-io/sous repo release --ci --push --yes`; edit the workflow's `branches` list if your
default branch has another name. `--ci` accepts the plan on its own, the redundant `--yes` keeping the file
working with an older published sous. Both jobs check out with `fetch-depth: 0`, so existing tags are visible
and no version is cut twice; the release job also takes `contents: write` and sets a git identity for the commit.

On GitLab, it writes `.gitlab-ci.yml` with the same two jobs: `check` on a merge request and `release` on a push to
the default branch. GitLab's job token cannot push, so the release job pushes with a project access token (the
`write_repository` scope and the Maintainer role) saved as a masked CI/CD variable named `SOUS_RELEASE_TOKEN`, under
**Settings, CI/CD, Variables**. `sous repo init` warns about it, and the release job checks for it before it
commits or tags, failing with a message that names it when it is not set:

```text
Warning: The release job in .gitlab-ci.yml needs a masked CI/CD variable named SOUS_RELEASE_TOKEN, holding a
  project access token with the write_repository scope and the Maintainer role. Until it is set, every release
  job fails before it commits or tags. Set it in the GitLab project under Settings, CI/CD, Variables.
```

## Edit a repository in place

This is also how a recipe you have not released yet is run: link the checkout into a project and build. Edits
happen in a real working copy, never in the machine-wide store. `sous repo link`, run inside a **project**,
points that project's resolution of one repository at a checkout:

```bash
sous repo link ~/Projects/my-recipes             # link the checkout that is already there
sous repo link my-recipes                        # clone it into .sous/repos/<owner>/<name>
sous repo link my-recipes ~/Projects/my-recipes  # link a checkout that already exists
sous repo link my-recipes --global               # one checkout shared by every project
```

A **path on its own** links the checkout already at that path; relative paths and `~` work, nothing is cloned, and
when the checkout's `origin` is a repository the project has already added, under any spelling of its URL (https,
`git@host:owner/name`, `ssh://`, with or without `.git`), the link goes to that repository. Otherwise the
repository is added to the project first, under the short name its own manifest suggests. A **repository on its own** is cloned for you, into `.sous/repos/<owner>/<name>` or
`$SOUS_HOME/repos/<owner>/<name>` with `--global`; a directory already holding a checkout of the same remote is
reused, so running it twice is harmless, and one holding a different remote is an error. A **repository followed by
a path** links the checkout there and clones nothing; in every form the path must hold a repo manifest at its root,
and a path in both slots is an error.

Linking also maintains the ignore files that keep machine-local sous files out of your project's history: a
`.sous/repos/.gitignore` holding a single `*`, and a managed block inside `.sous/.gitignore` whose marked lines
are the only ones ever rewritten. A link bypasses versions, the lockfile and freshness checks, and those bypasses
belong to one machine rather than the team, so link and every later build say so loudly:

```text
The repository 'my-recipes' is now LINKED.
Its recipes are read from the checkout above, so versions, the lockfile
and freshness checks no longer apply to it. Builds say so every time.

Run 'sous repo unlink my-recipes' to go back to published versions.
```

### Unlink, and pick up your release

Linking never touches the lockfile, so `sous repo unlink my-recipes` goes back to exactly the versions pinned
before the link, and rebuilds the project so its outputs match them. It also fetches the repository's index,
with a short timeout, and says whether a newer version the ranges allow, and that this sous can use, has been published since; it moves
nothing, and when the index cannot be fetched in time it says it could not check. Unlinking a name linked in
the other scope says which scope holds it.

Once your change is released, one of these moves the project onto it:

```bash
sous repo unlink my-recipes --update       # unlink, move this repository's pins, then rebuild
sous update my-recipes                     # the same move, when nothing is linked any more
```

`--update` runs exactly the code `sous update my-recipes` runs: every pin the repository supplies
moves to the newest version its range allows, after one plan and one question. See
[Moving to newer versions](repositories-consuming.md#moving-to-newer-versions).

The checkout stays where it is unless you pass `--remove`, because `sous repo submit` uses a leftover checkout to
revise a proposal that is still open. `--remove` deletes it only when sous cloned it, along with the
`<owner>` folder it sat in once that is empty; a checkout you linked by
path is yours, and sous refuses with an error. Before deleting, sous lists anything in the checkout that exists
nowhere else (uncommitted changes, commits no remote has, and stashes) and asks; `--yes` answers ahead.

### How a checkout compares with upstream

A link says which checkout to read, not why, so `sous repo link` never changes a checkout on its own. When the
checkout was already on disk (a clone reused from an earlier link, or one you named by path), it runs a short
`git fetch`, which updates only the remote-tracking refs, and reports what it found. The part of the output that
reports it looks like this:

```term
$ sous repo link my-recipes
    Branch                 : lc/my-change
    Compared with          : origin/main
    Merged into origin/main: yes
    Behind origin/main     : 12 commits
```

A branch that is merged and behind has usually been released already, and the checkout is building from an older
state than upstream's. When the fetch fails or takes longer than a few seconds, the link is still recorded, and
a warning gives git's reason and says since when the checkout may have diverged (the last time it was fetched).
The fetch is skipped for a checkout sous has just cloned, and a checkout with no `origin` remote says it has no
upstream to compare with.

### Choosing the branch

Every change to the checkout is a flag, and git carries each one out. When git refuses a step (a conflict with
uncommitted changes, a branch that already exists, one that does not), the command stops and shows git's message
under a line naming the step. Each flag works on a checkout linked by path, too.

```bash
sous repo link my-recipes --branch lc/their-change     # read from an existing branch
sous repo link my-recipes --create-branch my-change    # start a new branch
sous repo link my-recipes --generate-branch            # start one named sous/edit-<YYYYMMDD>-<HHMMSS>
sous repo link my-recipes --generate-branch --from next  # start it from another branch
sous repo link my-recipes --latest                     # bring the default branch up to upstream's
```

When the generated name is already a branch in the checkout, `-2`, `-3` and so on is added to it.

- `--branch <name>` switches with `git switch`, which also checks out a branch that exists only upstream. A clone
  sous makes holds only the default branch, so a branch that is not local is fetched first and added to the
  branches `origin` is fetched for.
- `--create-branch <name>` and `--generate-branch` create a new branch and switch to it; the generated name is
  printed. The new branch starts from upstream's copy of `--from`, which defaults to the repository's default
  branch rather than whatever is checked out, so a new branch never silently stacks on an old, already-merged
  one. `--from` is an error without one of the two.
- `--branch`, `--create-branch` and `--generate-branch` exclude each other.
- `--latest` means upstream's latest version of what you are working from: the `--branch` target, the `--from`
  base, or otherwise the default branch. It fetches that branch, switches to it and makes it match upstream's,
  and leaves every other branch alone. Making a branch match upstream discards local work without git warning
  about it, so this is the one place sous checks for itself: uncommitted changes to tracked files and local
  commits upstream lacks are listed first, with one question. `--yes` answers it, and a run with no terminal
  fails naming that flag. When the fetch fails, `--latest` fails, with git's reason.

A `--global` link's checkout is shared by every project on the machine that links the repository globally, so
changing its branch says it affects all of them.

## Contribute to someone else's repository

?> The whole path a recipe user takes, from starting a change in their own project to picking up the released
version, is one page: [Contributing a change](repositories-contributing.md). `sous repo contribute` chains the
commands this section and [Edit a repository in place](#edit-a-repository-in-place) describe.

`sous repo submit` proposes a change to a repository's maintainers and follows it through; it never publishes
and never writes to a repository directly. Run it inside the recipe repository you changed, or from a project
that links it: `sous repo submit the-pantry` runs in the linked checkout, and with no argument the project's
only linked repository is used (several are a question). A repository you have since unlinked is still
submitted from the checkout sous cloned for it, with a note saying so; with no checkout at all there is no
working copy to propose from, and `submit` says so.

It prints each step as it runs them:

1. **Preflight.** An `origin` remote exists, sous recognizes its provider, that provider's command line tool
   (`gh` or `glab`) is installed and signed in, and everything is committed. `--commit` lifts that last rule:
   sous lists what is uncommitted, asks once (`--yes` answers), checks git knows who is committing before
   writing anything, and commits it all with the proposal's title, description and changelog as the message.
2. **Validation.** The repository validates, and your change leaves the published data as it found it, so a
   proposal never fails the maintainer's own checks and wastes their review. Where the repository keeps it in an
   index file, the change may not edit that file; where it is embedded in `sous.repo.yaml`, only the
   `published:` block is compared, so a proposal may edit the rest of the manifest (to list a new recipe, for
   example); a repository that publishes through its tags alone has nothing to compare. The published data is
   written by the repository's own release after a merge; whether it agrees with the release tags is checked there, by
   `sous repo release --check` on a full clone, not by `submit`. That is what lets `submit` run from the shallow
   checkout `sous repo link` makes, which holds almost none of the tags. The comparison is made against the
   copy of the default branch your checkout holds (`origin/main`, for example); when it holds none, `submit`
   says the check was skipped. A change that touches a recipe whose
   [`submissions`](repositories-file-formats.md#the-submissions-block) block says it takes no proposals is
   warned about, with where to send it instead, and proposed only if you carry on.
3. **Delegation.** Sous asks the provider whether you can push to the repository itself, forks it onto your
   account when you cannot, pushes the branch, and asks the provider to open the proposal. A change sitting on
   the default branch is moved to `sous/submit-<YYYYMMDD>-<HHMM>`, or to the branch `--branch` names.

**A title and a description are yours to write.** A new proposal needs both: pass `--title` and `--body`, or
answer the two questions at a terminal (Tab opens your editor for a longer description). Sous never borrows a
commit message. The body is your description followed by a changelog sous generates by comparing the manifests
your change carries with the default branch:

- recipes added, and recipes retired with the replacements `sous.repo.yaml` names for each (a renamed recipe
  shows as one of each);
- version changes;
- recipes whose files changed without a version raise, with a warning that a release run with `--ci` (as the
  scaffolded workflow runs it after a merge) refuses a changed recipe whose version was not raised;
- namespaces added or removed;
- variables added, removed or changed, with a warning that removing a variable or tightening its validation is
  usually a major change.

The changelog explains; it never refuses. Only what the repository's own checks would reject stops a submission.

**One command for the proposal's whole life.** Every run looks up the proposal for the current branch (or the
one `--branch` names), by the fork's owner as well as the branch when you work through a fork, and then:

| The branch's proposal | What `submit` does |
|-----------------------|--------------------|
| none | Opens one |
| open, with new commits | Pushes them, which updates it; a given `--title` or `--body` replaces its own |
| open, with nothing new | Reports where it stands: review, checks, whether it can merge |
| merged | Says so, then continues on a new branch: you name one, sous generates one, or you cancel. `--yes` generates one |
| closed without merging | Says so, and opens a fresh one for the branch |

When the branch on the remote holds commits yours lacks (a maintainer pushed to it), git refuses the push and
`submit` passes git's own explanation through and stops. It never forces a push. `--status` only reports, and
`--dry-run` works everything out and writes and sends nothing.

Each step is the provider's own business, and what each one can do depends on the host; see
[Providers](repositories-providers.md#proposing-a-change). Sous sequences the steps and reports what came back. A
failure partway through says which steps completed, so a pushed branch with no proposal behind it is reported
rather than left for you to guess at, and a provider that cannot carry out a step says what to do by hand. When it
cannot open a proposal at all, sous prints the `contribute` pointer from the repository's `sous.repo.yaml`; set
that field in your own repository so a contributor is never left without a route.

## Where to go next

- [Repository file formats](repositories-file-formats.md): every manifest and index schema
- [Consuming recipes](repositories-consuming.md): the other side, from `repo add` to `build`
- [Contributing a change](repositories-contributing.md): proposing a change to a recipe you use, start to finish
- [Command reference](commands.md): every command and flag
- [Providers](repositories-providers.md): what `gh` and `glab` can each do for a release and a submission
- [Recipe variables](repositories-variables.md): how the definitions declared here are answered at build time
