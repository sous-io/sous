---
summary: Always-pull carries down to every recipe a subscription brings in, the most specific setting decides, and sous set, get and unset change version settings.
related: ["0051"]
issues: [107, 136, 330]
packages: ["sous-plugin-settings"]
---

# ADR 0049: Version settings: always-pull carries down, the most specific setting decides, and `sous set` changes them

The issues are [#330](https://github.com/sous-io/sous/issues/330) (sous set, sous get and sous unset change and
show always-pull and version ranges for repositories, namespaces and recipes),
[#136](https://github.com/sous-io/sous/issues/136) (Always-pull carries down to every recipe a subscription
brings in, and the most specific setting decides) and [#107](https://github.com/sous-io/sous/issues/107) (An
always-pull pin move says it moved because of always-pull, and which setting asked for it). The rulings were
made in one agent session, and numbered there; this ADR keeps those numbers.

## Context

Always-pull (`alwaysPull`) asks a build to install the newest version inside the range instead of keeping the
version the lockfile pins. It could be set on a repository or a subscription entry, only `sous subscription add
--always-pull` set it, and no command changed, showed or cleared it, or a subscription's range. A flag on a
recipe set moved none of the recipes the set brings in, and a move said nothing about why it happened. The user
set the scope:

> "In this session, we're going to improve the always-update functionality in every way we can think of. We'll
> also be adding commands for viewing and managing the always-update state of repos, namespaces (maybe), and
> recipes, individually or in bulk, along with the max version, individually and in bulk."
>
>   -- **Luke Chavers** in an agent session (2026-12-05)

## Decision

5. **Always-pull carries down.** Always-pull on a subscription also moves every recipe that subscription
   brings in, through `subscribes` and `depends`, from any repository, each within its holders' ranges. A
   recipe whose own entry sets `alwaysPull: false` keeps its pin. The user chose this ("Carry down") over
   "the flag moves only the recipe or namespace it names".

6. **One top-level `sous set`, and every boolean read from a string accepts the common spellings.**

   > "I'd prefer ... `sous set always-pull <ref> true` (we accept a bunch of different variations for
   > booleans, in as many places as is reasonable: yes, no, on, off, enable, disable, true, false, 0, 1,
   > etc; we can basically do this for all booleans that can be set using a string by adding a utilty
   > function called 'indicatesEnabled( str/int/bool )."
   >
   >   -- **Luke Chavers** in an agent session (2026-12-05)

8. **Clearing a setting: both forms.** `sous set <setting> <ref> <word>` clears it for any of `default`,
   `inherit`, `null`, `unset`, and `sous unset <setting> <ref>` exists too.

   > "1 works for booleans and maybe others, like int, so that's fine. I'd also allow additional
   > representations: default, inherit, null, unset ... then I'd also add #2, as well. Remember, robustness
   > and versatility, always."
   >
   >   -- **Luke Chavers** in an agent session (2026-12-05)

9. **Always-pull precedence: the most specific setting decides**, in this order: the recipe's own entry, its
   namespace, a recipe that brings it in and always pulls, its repository. A `false` at any level stops
   pulling below it. The user chose this over "own entry decides, otherwise any true above wins".

10. **Where a setting is stored.** A namespace or recipe the project does not subscribe to directly gets its
    settings in a new config key. `sous set` writes the subscription entry when one exists, else that key;
    when both exist and disagree, the subscription entry wins and the build warns. The user chose this over
    refusing those cases or writing a subscription entry that subscribes to nothing.

11. **Ranges** are set with `sous set range <ref...> <range>` (aliases `max-version`, `version`) on a recipe,
    a namespace or a repository; a namespace or repository range applies to each recipe it covers. Any npm
    range is accepted, plus the word `any`; clearing words and `sous unset range` mean any version.

    > "right, setting version constraints on a repo isnt likely to be useful... but I can think of edge cases
    > where it would be, so we keep it. You proposed examples are all approved."
    >
    >   -- **Luke Chavers** in an agent session (2026-12-05)

12. **Range precedence:** the most specific project setting wins (recipe, namespace, repository), and the
    ranges declared by the recipes that bring it in always apply on top. The user chose this over "every
    level must be satisfied at once".

13. **`max-version` stays an alias of `range`**; there are no separate minimum and maximum settings.

14. **Viewing:** `sous get <setting> <ref...>`, `sous get <ref>` (every setting) and `sous get <setting>`
    (every recipe the project holds, as a table), each saying where the value in effect comes from; plus
    "Always pull" and "Range" columns in `sous subscription list` and `sous repo list`.

17. **The new config key is `versions`**, chosen over `update` (the user's first suggestion) and
    `recipeSettings`, because the settings act outside `sous update` too.

Agent decisions the user has not ruled on, recorded in the issues:

- A repository's range is a new `range` field on its `repos` entry.
- An unrecognized boolean is an error that lists the accepted spellings, never read as false.
- Several refs may come before the value, `--all` means every subscription entry, and a ref is resolved
  through the refs resolver, so one command covers repositories, namespaces and recipes.
- `sous set` also covers `enabled` (as `sous subscription enable` and `disable` do) and `prerelease`.
- Settings are registered by plugins as `setting` entities, in a plugin of their own (`sous-plugin-settings`),
  so `set`, `get` and `unset` know no setting by name.
- `sous set range <ref>@<range>` is accepted.
- After a change the lockfile is resolved again and the project rebuilt (`--dry-run`, `--no-build`); a range no
  published version satisfies warns, naming the newest published version, and asks `[y/N]` (`--yes`); an
  invalid range is an error.
- The `versions` key is written by sous to `conf.d/530-versions.jsonc`.

## Consequences

- `recipes.versions` is the one place that works out a recipe's settings in effect and where each came from;
  the build, the resolver, `sous get` and the list commands all ask it, so they never disagree.
- A build's move line names the setting behind an always-pull move: "workflow/task-files moved from version
  1.2.0 to version 1.3.0, because the subscription to the namespace 'workflow' is set to always pull."
- Under carry-down, a member of a recipe set can move past the version the set's release recorded, as soon as
  the set's declared range allows, with no new release of the set.
- A recipe's own manifest cannot change what always-pull says for itself or what it brings in; config a recipe
  embeds is a known and accepted gap.
