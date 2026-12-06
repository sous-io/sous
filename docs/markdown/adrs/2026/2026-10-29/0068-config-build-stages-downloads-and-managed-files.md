---
summary: The config build may run later stages, downloads what it needs inside the loop, stays fast, is always read whole instead of from one file, edits the files sous manages key by key, and accepts raw patch files for people who know the engine.
related: ["0015", "0058", "0029", "0025"]
packages: ["sous-lib-core", "sous-plugin-recipes", "sous-plugin-config-files", "sous-plugin-confd"]
---

# ADR 0068: Config build stages, downloads, speed and the files sous manages

ADR 0015 decides that contributors build the config in one loop. This record keeps Luke's rulings on the parts
of that loop no other record holds. The user pages are [Layers and Merging](../../../config-layers.md) and
[Configuration](../../../configuration.md); the build itself is in `packages/sous-lib-core/src/config/build.ts`.

## Context

The loop needed rules for contributors that must run after everything else, for recipes that are not yet on the
machine, for how fast a build must be, for how intents read subscription information, and for how sous edits the
config files it writes itself.

## Decision

1. **A contributor may declare a stage** (a number, `0` by default). Stages run from the lowest to the highest,
   each until nothing changes; a finished stage never runs again; a plugin loaded during stage N has every stage
   it declares shifted by N; contributors of a finished stage stay watched, and a change that would have re-run
   one is logged at the `debug` level instead. The goal is to keep everything in stage 0. Luke, on what a later
   stage is for:

   > "the whole point of putting something in a later stage is specifically to have it process after
   > everything else. [...] At some point, people have to learn how the engine works."
   >
   >   -- **Luke Chavers** in an agent session (2026-10-29)

   The compiler uses stage 1 to list every file a build writes and to apply `compilation.varOverrides`, because
   both must see every target stage 0 adds.

2. **Downloads happen inside the loop.**

   > "there will be a plugin called `plugin-recipes` (or whatever); it will download whatever it needs,
   > do whatever it needs to do, then the loop continues."
   >
   >   -- **Luke Chavers** in an agent session (2026-10-25)

   On a machine with no network and nothing downloaded yet, building the config fails and says what it could
   not download. ADR 0065 later limited which commands download.

3. **Speed.**

   > "every "build config" step should be fast as fuck... with exceptions when something is missing."
   >
   >   -- **Luke Chavers** in an agent session (2026-10-25)

4. **Sous always reads the built config.** No code treats one config file as special; after an intent writes a
   managed file, the engine rebuilds the config instead of anything re-reading the file.

   > "510 is not special outside of how it affects config loading and outside of the fact that Sous
   > generally manages the 5?? files. Because Sous' config can be very complex, very very complex, Sous
   > should _always_ rebuild the shared config when pulling information from it. Assuming that 510 is a
   > special source of subscription info is a party foul, outright!"
   >
   >   -- **Luke Chavers** in an agent session

5. **Sous's edits to the files it manages are surgical.** Managed files are edited key by key, by intents,
   never by contributors, and `sous subscription disable <ref>` and `enable <ref>` exist for this.

   > "user edits to the 500 files should _generally_ be preserved. Even though Sous owns those files,
   > its edits should be surgical. Each edit Sous makes to those files should precisely follow Sous'
   > intent. [...] If we add a command (and we should, btw) that was `sous subscription disable <ref>`
   > then I would expect Sous to overwrite my condition. Same with `enable`. However, if I add another
   > subscription, I would expect Sous to keep that line as-is; only adding the new sub."
   >
   >   -- **Luke Chavers** in an agent session

6. **Patch files.** `sous-plugin-config-files` and `sous-plugin-confd` also read files of raw patches:
   `.patch.json` holds one patch, or several under a single `$patches` key, and `.patch.jsonl` holds one per
   line. An index written by hand is never recomputed: `removeIndex 7` removes whatever is at index 7 at that
   point in the pass. Luke, on that edge:

   > "if a user is diving that deep, they need to understand the engine. I just wanted to grab this
   > freebie."
   >
   >   -- **Luke Chavers** in an agent session (2026-10-29)

## Consequences

- A target added in a stage after the compiler's is never listed as a file the build writes, and the build says
  so.
- A hand-edited condition in a managed file survives every intent except one that changes that exact key.
- A patch file that removes by index can remove the wrong item when an earlier layer changes the list; that is
  accepted.
