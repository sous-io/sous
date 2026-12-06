---
summary: One function, indicatesEnabled, reads every yes-or-no value from text everywhere sous parses one.
issues: [331]
packages: ["sous-plugin-api"]
---

# ADR 0051: One function reads every yes-or-no value from text

The issue is [gh-331](https://github.com/sous-io/sous/issues/331) (indicatesEnabled reads every common
spelling of a boolean, everywhere sous parses one from text).

## Context

Sous read a boolean from text in about ten places, each with its own word list. Some read a word meant as
"off" as on (`CI=no` stopped prompts), and a boolean flag refused a value outright (`--dry-run=yes` was an
error). The user asked for one function, used everywhere:

> "could we just rename that to `indicateEnabled` and add the additional representations I listed (and any
> others we can think of, within reason), then ensure that function is used everywhere, including those
> "about ten places" (minus the exceptions you called out)?"
>
>   -- **Luke Chavers** in an agent session (2026-12-05), recorded in [gh-331](https://github.com/sous-io/sous/issues/331)

and ruled its signature, with no overloads:

> "I meant: `indicatesEnabled( value: string | number | boolean, defaultValue: bool | null | undefined = undefined ): bool | null | undefined;`"
>
>   -- **Luke Chavers** in an agent session (2026-12-05)

## Decision

1. **`indicatesEnabled` in `sous-plugin-api`** reads every yes-or-no value sous takes from text, and
   replaces the answers plugin's `canonicalBoolean`. It returns `defaultValue` for anything it does not
   recognize.
2. **The spellings**, trimmed and case-insensitive: `true`/`false`, `t`/`f`, `yes`/`no`, `y`/`n`,
   `on`/`off`, `1`/`0`, `enable`/`disable`, `enabled`/`disabled`; the numbers `1` and `0`; a boolean as
   it is.
3. **Where a person typed the value** (a flag's value, a `[Y/n]` answer, a boolean variable's answer, a
   migration's yes-or-no `--answer`), a word that is not a spelling is refused, and the message lists
   the spellings.
4. **An environment variable** (`CI`, `SOUS_DEBUG`, `SOUS_NO_DELEGATE`, `FORCE_COLOR`) set to an empty
   value is off, and a value that is not a spelling keeps meaning on, as before. `FORCE_COLOR` keeps its
   color levels `2` and `3`.
5. **Stored forms stay as they are**: a boolean answer is stored as `"true"` or `"false"`, and a
   migration's yes-or-no answer reaches the migration as `yes` or `no`.

Items 1, 2 and the signature are rulings by the user; items 3 to 5 are agent decisions recorded in the
issue, which the user has not ruled on.

## Consequences

- Left as they are, because they read no person's yes-or-no text: `NO_COLOR` (its standard says any
  non-empty value turns color off), the `gh` output the GitHub plugin reads, the secret check of the
  variables plugin, JavaScript truthiness in config expressions, Liquid's conversion of the stored
  `"true"` and `"false"`, and the worktree script `sous init hooks` writes, which runs before sous is
  installed and so cannot import the function.
- A new place that reads a yes-or-no value from text uses the function; a word list of its own is a
  second implementation (law L2).
