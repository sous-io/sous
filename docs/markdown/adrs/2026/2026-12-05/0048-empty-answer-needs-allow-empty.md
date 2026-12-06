---
summary: A variable's empty answer is valid only when its definition sets allowEmpty: true.
issues: [320]
related: ["0046"]
packages: ["sous-plugin-variables"]
---

# ADR 0048: An empty answer is valid only when its variable sets `allowEmpty: true`

The issue is [gh-320](https://github.com/sous-io/sous/issues/320) (One place decides when a variable is
asked, in what order, and what happens next), "Rulings made", item 1. This ADR covers that ruling only.

## Context

Sous told an empty answer (`NAME=` or `NAME=""`) from no answer at every step: an empty answer beat the
default and was valid for any optional variable. A recipe could not say "optional, but never blank", and
a template's bare `{% if v %}` took the branch for a known value when the answer was `""`. The user ruled:

> "`allowEmpty` should be its own property that tells Sous if an empty value is valid for a variable and,
> unless `allowEmpty: true`, then `allowEmpty` is considered `false`."
>
>   -- **Luke Chavers** in an agent session (2026-11-27), recorded in [gh-320](https://github.com/sous-io/sous/issues/320)

## Decision

1. **A variable definition has `allowEmpty`** (a boolean), in the manifest and the index. Only `true`
   allows an empty answer; absent means `false`, for an optional variable too.
2. **An empty answer the definition does not allow is not valid**: given up front (`--answer name=`, an
   answers file) it is refused; at a prompt, Enter with nothing typed skips an optional question and
   saves nothing.
3. **Several definitions of one name** allow an empty answer only when every one does.
4. **An empty value already stored** for a variable that does not allow it counts as unanswered: the
   answer ladder passes over it, and a build warns, naming the variable and how to answer it. It never
   fails the build.
5. **Older sous versions ignore the property**, as with `priority` (ADR 0046):
   `sous repo release` warns that only sous 1.5.0 or later reads it.

Items 2 to 5 are consequences the user approved on 2026-12-05.

## Consequences

- A recipe variable needs no `default`; the `about-sous-recipes` skill holds the rule that every use of a
  variable without one handles the missing value. That is a rule for agents, not a release check.
- Taking `allowEmpty: true` away is a tightening, so a recipe raises its major version for it.
