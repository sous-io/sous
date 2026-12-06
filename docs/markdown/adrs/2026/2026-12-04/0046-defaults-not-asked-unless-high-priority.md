---
summary: A variable with a default is not asked at subscribe or update, unless its priority is high.
issues: [191, 320]
---

# ADR 0046: A variable with a default is not asked at subscribe or update, unless its priority is high

The issue is [gh-191](https://github.com/sous-io/sous/issues/191) (A variable with a default is not
asked at subscribe or update, unless its priority is high).

## Context

Subscribing to a large set of recipes asked a long run of questions, because every required variable
was asked when there was a terminal, even when it had a default. Most of those answers were the
default, accepted with Enter. The user proposed a property to change that:

> "We're going to add a property to variables called "priority" ... If a variable has a default value,
> it is not asked during `sous subscribe` or `sous update` operations UNLESS it is _also_
> `VariablePrority.Default`."
>
>   -- **Luke Chavers** in an agent session (2026-12-04), in [gh-191](https://github.com/sous-io/sous/issues/191)

He then accepted the value names `standard` and `high` in place of the ones in that quote.

## Decision

1. **A variable definition has `priority`**: `standard` (the value when it is absent) or `high`, in the
   manifest and the index. In code it is the enum `VariablePriority`.
2. **During `sous subscription add` and `sous update`**, an unanswered variable whose default fits and
   whose priority is `standard` is not asked: its default is used, and not stored, so a later version
   of the recipe may change it. A `high` variable is asked even when it has a default (offering it) and
   even when it is optional:

   > "Option 1"
   >
   >   -- **Luke Chavers** in an agent session (2026-12-04), choosing "Asked: `priority: high` always
   >   means ask at subscribe and update, whether or not the variable is required"

   A variable with no default is asked as before. Both commands list the defaults they used and name
   `sous vars ask <name>` as the way to choose another value.
3. **`sous vars ask` ignores `priority`.** Without a terminal, a default that fits answers any variable.
4. **When several recipes define one name**, the variable is `high` if any definition is.
5. **No release check of `priority` against `default`.** `high` without a default still asks an
   optional variable, and is harmless on a required one:

   > "1"
   >
   >   -- **Luke Chavers** in an agent session (2026-12-04), choosing "No release check" over a
   >   warning or a rejection

6. **`sous repo release` warns** about every recipe that uses `priority`, which only sous 1.4.0 or later
   reads.

## Rejected Alternatives

The reasons below are the agent's; the user ruled only on the decision above.

- **A boolean `askOnInstall: false`.** It names only one moment, and every recipe would have to add
  it to each variable before subscribing got shorter. With `priority`, the common case (a default
  that fits) needs nothing, and only a default the subscriber must confirm needs a line.
- **Documenting `required: false` plus a default.** `required: false` also lets an empty answer
  through, so it cannot express "has a sensible default, but must not be empty", and it bends a
  property about valid answers into one about when to ask.

## Consequences

- Every published recipe changes behavior: its variables with a default stop being asked at subscribe
  and update. A recipe whose default is a placeholder the user is expected to replace needs
  `priority: high` on that variable.
- Sous 1.2.0 or later but older than 1.4.0 drops `priority` with a warning and asks as it always has;
  a sous older than 1.2.0 cannot read a manifest holding it.
- Whether a taken default is stored, a setting that forces every question, and a `--defaults` flag
  are left to [gh-320](https://github.com/sous-io/sous/issues/320) (One place decides when a variable
  is asked, in what order, and what happens next).
