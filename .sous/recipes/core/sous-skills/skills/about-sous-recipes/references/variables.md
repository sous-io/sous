# Variable Definitions in Full

Every field of a recipe variable definition (an entry under `variables` in `sous.recipe.yaml`),
and what happens when several recipes define one name. The rules every definition follows (a
description, an example, and a default or a handled missing value) are in the "Variables" section
of the `about-sous-recipes` skill; how to handle a missing value is in
[variables-without-a-default.md](variables-without-a-default.md).

## The Fields

- `name` (REQUIRED): camelCase, unique in the manifest. A template reads the answer by this name.
- `type` (REQUIRED): `string`, `number`, `boolean`, `enum`, `path` or `url`. An `enum` MUST list
  its options under `validate.enum`. A `path` answer (or default) that starts with `~` renders with
  the home directory in its place (`~/notes` gives `/home/me/notes`); nothing else about it changes.
- `prompt` (REQUIRED): one plain question.
- `description` (REQUIRED): in full sentences, what the setting is for, what the default does,
  and what else is acceptable. Shown above the question and by `sous vars show`.
- `example` (REQUIRED): what a real answer looks like. Shown beside the question only; never
  stored or offered as an answer. It MUST fit the type (and, for an `enum`, be one of its
  options).
- `default`: the answer of last resort. It MUST fit the type (and, for an `enum`, be one of its options).
- `required` (`boolean = true`): whether a build needs an answer.
- `priority` (`standard` when absent, or `high`): whether `sous subscription add` and
  `sous update` ask the variable.
  - `standard`: a variable whose default fits is not asked; the default is used, not stored, and
    listed under "Defaults used". An optional variable with no default is not asked either, and
    stays unanswered until `sous vars ask`.
  - `high`: asked even when it has a default (offering it) and even when it is optional. Use it
    when the subscriber should confirm the default, such as a placeholder like `my-team` that
    every project is expected to replace.

  Only sous 1.4.0 or later reads `priority` (an older one asks as it always has), and
  `sous repo release` warns about every recipe that uses it.
- `allowEmpty` (`boolean`, unset means false): makes an empty answer (`NAME=""`) valid. Without
  it an empty answer is not valid, for an optional variable too: it is refused when given up
  front, Enter with nothing typed skips an optional question, and an empty value already stored
  counts as unanswered (the build warns). So `""` reaches a template only for a variable with
  `allowEmpty: true`; set it only when "deliberately empty" means something other than "not
  answered". Only sous 1.5.0 or later reads it, `sous repo release` warns about every recipe that
  uses it, and taking it away is a major version raise.
- `scope` (`shared` or `local`; default `local` for a secret, `shared` otherwise): `shared`
  stores the answer in the committed `.sous/.env`; `local` stores it outside the project, in the
  env override for that project on the subscriber's machine (`sous vars ask --for-me`), for
  anything that belongs to one person or one machine.
- `secret` (`boolean = false`): hides the value wherever sous prints it. A secret that leaves
  `scope` out is scoped `local`; a secret declared `scope: shared` is refused.
- `env`: the environment variable the answer binds to, for example to reuse a `GITHUB_TOKEN` the
  environment already carries. Left out, it is `SOUS_VAR_` plus the name in upper snake case
  (`reviewNotesDir` becomes `SOUS_VAR_REVIEW_NOTES_DIR`). Two definitions in one manifest MUST NOT
  claim the same environment variable.
- `validate`: `pattern`, `minLength`, `maxLength`, `min`, `max` and `enum`. Within a major version
  a definition MAY only loosen; tightening is a major version raise, because an answer a project
  already stored may stop fitting, and `sous vars ask` then asks it again.

A key in a definition that sous does not know is ignored, like anywhere in the manifest. A value it
does not know (a new `type`, say) makes the whole manifest unreadable to that sous, so a recipe
using one MUST set `requires.sous` (see "Requiring a Sous Version" in
[manifest.md](manifest.md)).

## One Name, Several Definitions

A template may read a variable another recipe defines: list that recipe under `depends`, so the
variable is there wherever this recipe is, and do not redefine it.

When two recipes do define one name, the project is asked one question built from the strictest
combination: secret, `local`, required or `high` priority if any definition is; an empty answer
allowed only if every definition allows it; and only the values every definition accepts. When no
value can satisfy both (different types, no shared `enum` option), each recipe is asked separately
under its recipe-scoped name (`namespace/recipe.name`).
