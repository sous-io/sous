---
summary: Intents read one config merged from the per-harness builds; running each intent once per harness was pinned as a possible later design, not rejected.
extends: ["0040"]
packages: ["sous-lib-core"]
---

# ADR 0070: Intents read one merged config; running each intent once per harness is pinned

ADR 0040 decides that sous builds the config once with no harness and once per harness, then merges the builds.
This record keeps how the merge was chosen over the other ways for intents to act on several configs, and the
one it set aside without rejecting.

## Context

With one config build per harness, intents needed a rule for which config they read. Luke listed three ways:
each intent names the build it wants; each intent runs once per build; or the builds are merged ("which seems
like the best bet, but that would also merge variable values").

## Decision

1. **The builds are merged, and intents read the merged config.** Variables are left unmerged.
2. **Each intent naming its build is rejected:** most intents have nothing to do with a harness (`config get`,
   subscription and repository commands), and `build` wants every build at once.
3. **Each intent running once per build is pinned, not rejected.** Luke and the agent agreed it could be made to
   work with more decisions, and set it aside. Its pieces were: the contributors that generate outputs add only
   the build's harness's outputs; a project may put harness conditions on its own targets; something in the
   compiler avoids writing a file twice, "giving preference to the `no-harness` version", and on a real conflict
   "it makes sense that the `harness` variable becomes undefined and maybe emits a warning". It would still need
   a rule for what is not tied to a harness (for example, only the run with no harness handles it).

## Consequences

- Both approaches cost the same where it matters: each builds one full config per harness. They differ only in
  what happens after the builds finish, so the pinned design can still be taken up later.
- The first two pieces of the pinned design (outputs added per harness, harness conditions on a project's
  targets) work with the merge too.
