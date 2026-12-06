---
summary: Config expressions use an exact reserved key list with no mixing, a required $ only at the root, Liquid as the default language, arrays of branches, a fixed result for every chain, no code languages in recipe config, unambiguous qualifiers, kept empty objects and Liquid truthiness, and sous writes one form and leaves .js layers without a helper.
extends: ["0020"]
packages: ["sous-plugin-expressions", "sous-lib-core"]
---

# ADR 0063: Config expression rules

ADR 0020 decides that an expression object can stand in for a value in a JSON, JSONC or YAML config file.
This record holds the rules that shape it and their reasons. The user accepted them on 2026-10-25, from rulings
of 2026-10-18; the dates under each quote are the user's.

## Context

Expressions had to be easy to write, safe in a file a recipe ships, and unable to turn a typo into a silent
wrong value. Luke set the posture:

> "We want to apply the robustness principle: we will accept _many_ different forms of the same thing."
>
>   -- **Luke Chavers** in an agent session (2026-10-18)

## Decision

1. **The reserved keys are an exact list, not every `$` key:** `$expr` and `$expr:<language>`, `$if` and
   `$if:<name>`, `$elseif` and `$elseif:<name>`, `$else`, and `$file`. The reason: the merged config has a
   top-level `$schema` key, and a user may have other keys that start with `$`. Only the listed keys make an
   object an expression object.
2. **No mixing.** An object holding a reserved key and a key that is not reserved is an error naming the file,
   the key path and the stray key, so a typo such as `"$iff"` never passes through as config.
3. **A recipe's config file may use Liquid, but no language that runs code.** Sous runs nothing inside a
   repository until the repository is trusted, and code a recipe runs comes as a bundled plugin, so a recipe's
   config file stays data.
4. **`$elseif` is an alias for `$if`,** processed after it. Both may take a qualifier so one object can hold
   several, and the order is `$if`, `$if:<name>` in name order, `$elseif`, `$elseif:<name>` in name order, an
   array's own order, then `$else`. The order the keys are written in does not matter. Luke:

   > "so basically $elseif becomes an alias for $if, the _only_ difference is that $elseif will always be
   > processed after $if. 6) when we have multiple ifs or elseifs, ifs will be processed first, in alphabetical
   > order (no qualifier is always first), then elseifs in alphabetical order."
   >
   >   -- **Luke Chavers** in an agent session (2026-10-18)

   After `$if:` or `$elseif:` a qualifier is always a name, never a language, so `$if:liquid` cannot mean two
   things; the language goes on the expression inside the branch.
5. **A key whose value is `undefined` is dropped; an empty object is kept.** Luke: "ok, I agree with keeping
   empty objects." The reason: `{}` is a complete subscription (every field is optional), so dropping empty
   objects would remove a subscription on the one platform it was meant to stay on.
6. **`$else` has no `{ "then": ... }` form;** its value is used as written. Luke:

   > "lets just drop the "verbose" form of $else. I don't think it adds any value."
   >
   >   -- **Luke Chavers** in an agent session (2026-10-18)

7. **Sous writes one standard form** when it writes an expression (the `$if` block holding `expr` and `then`),
   and accepts every form when reading. An agent or a person editing a file may use any accepted form. Luke's
   guideline for sous's own features, recipes and their designers:

   > "expressions are not easy to read and should only be used when no, other, more user-friendly feature is
   > available or could be easily made"
   >
   >   -- **Luke Chavers** in an agent session (2026-10-25)

8. **A condition is true or false by Liquid's rules,** as in a template's `{% if %}`: only `false`, `undefined`
   and `null` are false; `""`, `0` and `"false"` are true. The reason: a condition then means the same in a
   config as in a template. Environment variables are always strings, so `"$if": "env.SKIP_BROWSER"` is true
   when `SKIP_BROWSER=false`. This trap is documented, and the fix is to compare the string
   (`env.SKIP_BROWSER != 'true'`).
9. **`.js` and `.mjs` config layers get no expression helper.** They compute their values in JavaScript. A
   helper can be added later without breaking anything.
10. **At the root, every reserved key carries its `$`.** "The root" is the object that stands in for the value.

    > "at the root, all special blocks must be prefixed with $."
    >
    >   -- **Luke Chavers** in an agent session (2026-10-18)

11. **Inside a branch the `$` is optional,** so `{ "expr": ..., "then": ... }` and `{ "$expr": ..., "$then": ... }`
    are the same branch. A block holding both `expr` and `$expr`, or both `then` and `$then`, is an error; a block
    holding any other key is an error; and every form is also accepted under `$elseif` (accepted 2026-10-25).

    > "within blocks, $ is optional, but allowed on expr, then, etc ($expr)"
    >
    >   -- **Luke Chavers** in an agent session (2026-10-18)

12. **Liquid is the default language, and a qualifier may name another** (`$expr:liquid`), on `$expr` and on the
    expression inside a branch (`expr:liquid`).

    > "If we add other expression types later, we could add a qualifier... but still make the default
    > ("$expr") liquid."
    >
    >   -- **Luke Chavers**

    > "expressions inside of ifs/elseif will _also_ allow the language qualifier."
    >
    >   -- **Luke Chavers** in an agent session (2026-10-18)

13. **`$if` and `$elseif` accept an array,** each item one branch, tried in array order.

    > "Yes, allowing $elseif to accept an array is a good idea."
    >
    > "we will also allow $if to accept an array"
    >
    >   -- **Luke Chavers** in an agent session (2026-10-18)

14. **What a chain gives** (ruled 2026-10-25, written to give the results of Luke's first sketches): a branch with
    a `then` gives its `then` value when its condition is true; a branch with no `then` gives `true` (a string
    `$if` is cast to a boolean); when no condition is true, the chain gives the `$else` value if there is one and
    `undefined` otherwise, and the key is then dropped so an earlier file's value stands. An `$elseif` with no
    `$if` is allowed, and is simply the first branch.

    > "When `$if` is a string, its just evaluated and, no matter what, it's cast to a booolean"
    >
    > ""bar" or undefined; we don't output undefined values"
    >
    >   -- **Luke Chavers**

    > "it should return undefined, causing the `enabled` property to be dropped so that it doesn't
    > affect the existing value"
    >
    >   -- **Luke Chavers** in an agent session (2026-10-25)

    To switch a subscription off on the platforms a condition does not match, the file says so:
    `"$else": false`.

## Consequences

- A typo in a reserved key is an error, and a config with unrelated `$` keys keeps working.
- A recipe cannot ship a config expression that runs code.
- A user comparing an environment variable must write the comparison; a bare variable is true whenever it is
  set to any text.
