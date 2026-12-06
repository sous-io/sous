---
summary: A recipe can recommend other recipes, and sous asks before subscribing to them.
related: ["0042"]
issues: [188]
---

# ADR 0044: A recipe can recommend other recipes, and sous asks before subscribing to them

The issue is [gh-188](https://github.com/sous-io/sous/issues/188) (a recipe can recommend other
recipes).

## Context

A recipe manifest could name other recipes in two ways: `depends`, a library whose files stay out of
the subscriber's output, and `subscribes`, a co-subscription whose files land. Neither fits a recipe
that works better beside another one but does not need it, such as a review command that is more
precise when a test-coverage skill is present. A recipe author could force the other recipe on every
subscriber with `subscribes`, or leave it unmentioned.

The user accepted every recommendation of the design the agent proposed, then ruled on two open
questions:

> "I accept every recommendation. I want you to take this all the way through release."
>
>   -- **Luke Chavers** in an agent session (2026-12-03)

## Decision

1. **A third list, `recommends`**, beside `depends` and `subscribes` in `sous.recipe.yaml`. An entry
   is a ref, written in any form `subscribes` accepts, or an object `{ ref, reason }` whose optional
   `reason` says why. A release settles each ref as it settles a `subscribes` entry and writes the
   list, each `reason` included, into `sous.index.json`.
2. **Sous asks once per recommendation**, showing its reason: when `sous subscription add` subscribes
   to a recipe that recommends others, and on every `sous update`, which offers each recommendation
   the project has neither subscribed to nor declined, so one left pending earlier is asked again. It
   never asks during `sous build`. The recommendations of a recipe
   held through `subscribes` are offered; those of one held only through `depends` are not. An
   accepted recommendation becomes the project's own subscription, and its own recommendations are
   offered in turn.
3. **A declined recommendation is remembered** in the config key `declinedRecommendations`, in the
   sous-managed `conf.d/510-subscriptions.jsonc`, so sous does not ask again.
4. **Two switches answer ahead of time.** `--accept-recommendations` subscribes to every
   recommendation and `--decline-recommendations` declines every one. `--yes` does neither.
5. **Without a terminal and without a switch, a recommendation stays pending**: neither accepted nor
   declined, and listed in the command's output, instead of failing the command. This is the
   exception, for an optional offer, to the rule that a command that cannot ask fails; the build's
   offer of a retired recipe's replacements (ADR 0042) is the other case.
6. **Changing one's mind**: `sous subscription add <ref>` subscribes to a recommendation declined
   earlier and removes it from `declinedRecommendations`; deleting the entry by hand makes sous ask
   again.
7. **The recipe manifest accepts keys it does not know, with a warning**, instead of refusing them.
   The user chose this so that a manifest written for a later sous still loads in an older one:

   > "2. Option 2"
   >
   >   -- **Luke Chavers** in an agent session (2026-12-03), choosing "Option 1, plus manifests from
   >   now on accept keys they don't know, with a warning"

8. **The release is 1.2.0**, and `sous repo release` warns that a recipe using `recommends` needs sous
   1.2.0 or later.

## Rejected Alternatives

- **`--yes` accepting recommendations.** `--yes` answers the confirmations a command needs in order to
  do what was asked. A recommendation is a new subscription nobody asked for, so taking it silently in
  every scripted run would grow the project's subscriptions without anyone deciding.
- **A `sous recommendation` command group** (`list`, `accept`, `decline`). The user chose the switch
  alone:

  > "1. Option 2"
  >
  >   -- **Luke Chavers** in an agent session (2026-12-03), choosing "add only the
  >   `--decline-recommendations` switch" over "switch plus `sous recommendation list|accept|decline`"

  Accepting is already `sous subscription add`, and undoing a decline is one config entry.
- **Refusing unknown recipe manifest keys**, as sous did before. Every key a later sous adds would
  then break every subscriber still on an earlier sous, with an error the subscriber cannot fix, as
  `recommends` does for a sous older than 1.2.0.

## Consequences

- A sous older than 1.2.0 refuses a manifest holding `recommends`, which is why the release warns. A
  sous from 1.2.0 on loads a recipe manifest with a later sous's keys, warning about each one it skips.
- An older sous reading the index ignores `recommends`, since the index has tolerated unknown fields
  since 0.2.26.
- A scripted run never subscribes to anything new on its own; its output lists what is pending.
