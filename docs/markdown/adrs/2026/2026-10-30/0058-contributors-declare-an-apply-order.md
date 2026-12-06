---
summary: Contributors declare an apply order number (default 2000) that decides whose patch wins; before and after still win over it, and the user's config files take numbers instead of "*".
extends: ["0015"]
related: ["0020"]
packages: ["sous-plugin-api", "sous-lib-core", "sous-plugin-config-files", "sous-plugin-confd"]
---

# ADR 0058: Contributors declare an apply order

Details of how the order is worked out are in the doc-blocks of `packages/sous-lib-core/src/config/order.ts` and
`packages/sous-plugin-api/src/config.ts`.

## Context

Each contributor adds a patch to the config, and when two set the same key the later patch wins. Patches used to
apply in the order their contributors last ran, so a contributor that re-ran moved its patch to the end. The
user's files won only because they re-ran last. A first fix sorted patches by names, `before` and `after`, with
the user's files declaring `after: ["*"]`. That left a plugin no plain way to say "apply after the other
plugins" without naming them, and `"*"` was a special case that only the user's files could use well.

With every file watching the whole config, the old rule also never settled when a file read a variable that a
later file set:

```text
sous.config.jsonc     _vars.machineRole = "laptop"
conf.d/610-browser    reads machineRole
conf.d/700-ci         _vars.machineRole = "ci"
```

Here `610-browser` must see the value from `700-ci`, and the result must not depend on which file ran last.

## Decision

1. **Patches apply in sorted order, and a re-run keeps its patch in place.** (Agent decision made while the user
   was away; the user approved the design on 2026-10-30, see below.)
2. **A contributor may declare `applyOrder`**, a whole number from 0 to 99999. Patches apply from the lowest
   number to the highest, then by id. Any other value is refused when the contributor is registered.
3. **`before` and `after` still win over a number.** A contributor declared `after` another moves to one past it,
   and one declared `before` moves to one less, cascading. Each move is logged at the `debug` level, and
   `sous config show --layers` shows each contributor's number and where it was moved.
4. **The default is 2000** (it was 0), so a plugin can apply before a contributor that declares none, and a
   `before` still stops at 0.
5. **The user's files use numbers, not `"*"`.** `sous.config.*` and its patch files apply at 89900. Each `conf.d`
   file applies at 90000 plus the number its name starts with, and 90500 when its name has none. A `conf.d` file
   no longer declares `after` the `sous.config.*` contributors. The number at the start of a name counts as at
   most 9999, and a `debug` report names the file, the number read and the number used. `"*"` still works for
   other contributors.
6. **Two config files in one directory that share a base name (the name without its final extension) fail the
   build** with a `ConfigError` naming both files. This was already so for `conf.d` and now also holds for two
   main config files in `.sous/`. A main config file and a `conf.d` file may share a base name, since they sit in
   different directories.

Rulings by Luke Chavers in an agent session (2026-10-30). On going ahead with the design:

> "yes, do it"
>
>   -- **Luke Chavers** in an agent session (2026-10-30)

On the number for `sous.config.*`:

> "3, but give it 89900"
>
>   -- **Luke Chavers** in an agent session (2026-10-30)

On a long number at the start of a `conf.d` file name:

> "option 1"
>
>   -- **Luke Chavers** in an agent session (2026-10-30)

On the default:

> "2"
>
>   -- **Luke Chavers** in an agent session (2026-10-30)

On two files that share a base name:

> "we should fail if two files in the same _directory_ have the same base name."
>
>   -- **Luke Chavers** in an agent session (2026-10-30)

## Consequences

- `conf.d` files now apply by number, so `2-a.json` applies before `10-b.json` (bytewise, `10-` came first).
  The user ruled that `conf.d` numbers do not differ in length, so real projects keep their order.
- Putting `sous.config.*` below every `conf.d` number makes its `after` declaration unnecessary, and the cap of
  9999 keeps every file inside the number range.
- Two main config files in `.sous/` with the same base name used to warn and read the first; they now fail.
