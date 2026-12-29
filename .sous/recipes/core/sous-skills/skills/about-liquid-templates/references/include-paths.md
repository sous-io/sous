# Include Paths and Aliases

Everything an `@` include line or `{% render %}` accepts as a path. Load this when a path does not
resolve, or when reaching another recipe's files or a custom alias.

## Path forms

A `@`-path may be any of:

- **Relative** to the including file: `@sections/intro.md` (traverse up with `../`).
- **Variable-substituted**: `@${projectRoot}/prompts/x.md`; `${var}` is
  substituted before resolving; if the result is absolute it is used directly.
- **Aliased**: `@<alias>/rest.md`, where the first segment names a registered alias.
- **A glob**: `*`, `**`, `?`, `[..]` and `{a,b}` after substitution, as in `entryGlob`; it
  includes every file it matches, in a fixed order: at each folder its own files come first, then
  its sub-folders; names compare ignoring case, `10-setup` before `2-setup`, and `_` before every
  other character.
- **With a query**: `@part.md?mood=calm` or `@~workflow/task-files/_partials/resume.md?mood=calm`.
  A `?name=value` after the `.md` is accepted on any include path and is cut off before the file is
  looked up. Its values are not passed to the included file; that file renders with the including
  file's own variables, so do not rely on a query to set one. A path that cannot be found fails the
  build whether or not it has a query.

## Recipe references and path aliases

The first path segment, up to the first `/` or `:` (both separators work, so `@a/b.md`
is the same as `@a:b.md`), is matched first against the alias registry (which holds the `#` names) and then, when it begins
with `~`, against the recipe namespaces this project or recipe can address.

The normal way to reach a file that another recipe publishes is a **recipe reference**,
written `@~<namespace>/<recipe>/<path inside that recipe>`:

- `@~workflow/task-files/_partials/resume-task.md` → the file `_partials/resume-task.md`
  inside the recipe `workflow/task-files`, at the version this project has pinned.

Scoping is deliberate. A file inside a recipe may address that recipe itself plus the
recipes it declares under `depends` or `subscribes`; a file in the project's own templates
may address every recipe the project's lockfile pins, whatever brought it in. Anything else
is an error naming what was missing, so a reference can never quietly pick up a recipe
nobody asked for.

A file a recipe brings in from elsewhere in its repository through its manifest's `copies` is
addressed by the path it lands at inside the recipe, as if it were in the recipe's folder, by a
recipe reference or a relative path: a copy whose `destination` is `_partials` makes
`@~review/checklist/_partials/review-rules.md` reach it. A copied file marked `verbatim: true` is
included exactly as written (its frontmatter too), never rendered and never searched for include
lines; any other copied file is treated like the recipe's own (`.tpl.` renders). The
`about-sous-recipes` skill's `copies.md` covers copies.

Built-in names are reserved, begin with `#` (names sous or a plugin registers), and are consulted
before recipe namespaces:

- `@#project/...` → the consuming project's root.
- `@#memories/**/*.md` → a **view**: every memory published by a recipe this project holds
  directly (a subscription, or a co-subscription of one), at the virtual path
  `#memories/<namespace>/<recipe>/<path>`, in dependency order. A recipe held only through
  `depends` contributes none. The `recipes.memories.first` and `recipes.memories.exclude` config
  lists reorder and filter it.

A bare `@~/...` is not an alias: the sigil followed only by a separator is the home
directory, so `@~/notes/context.md` includes a file from your home directory.

An include finds a file by either spelling. `@shared.md` finds `shared.tpl.md` when that is
what exists, and `@notes.tpl.md` finds `notes.md`; the spelling written is tried first. So a
file can be turned into a template, or back, without touching the lines that include it.

Everything else sous once shipped inside its own package is published as a recipe now, so
a recipe reference is what reaches it.

Projects register their own aliases in settings via an `_aliases` block (root and/or
project level); names may **not** start with `~` or `#` (reserved). An alias value is a string
or an array of strings (each may use `${var}`):

```
_aliases: { myDocs: "${projectRoot}/docs", shared: ["${a}", "${b}"] }
```

## Resolution order

For each `@`-path, candidates are tried in order and the **first that exists on disk
wins**; if none exist, the build errors listing every path tried:

1. Each base of the matched alias, in order (project `_aliases` are tried before root,
   before built-in bases of the same name).
2. The path resolved **relative to the including file**, using the *full* path
   including the alias segment. So an alias miss can fall through to a real relative
   directory of the same name, letting an alias **augment** a local directory.
