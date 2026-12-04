# S2: Building the Config

**Status:** Accepted on 2026-10-29. From now on, a
change to this specification is recorded under "Changes".

**Serves:** G1 (encapsulation), G3 (versatility, always), G4 (predictable and
observable), G6 (testability), G9 (very fast).

**Related:** S1 (the engine), S5 (config expressions), S6 (concerns, owners and the plugin list).

**Shaped by:** L1 (one owner per concern), L2 (one implementation), L3 (services never print,
prompt or exit), L5 (everything timed).

## What This Specifies

How the config is built: one loop over contributors, which config files, plugins and the
environment all take part in. The loop also loads plugins, downloads what subscribed recipes need,
and evaluates config expressions. The engine runs it before any intent, and again after a series
chain that changed the config (S1).

## Why

Before the refactor, config resolution is spread over six places:

1. Discovery, the list of config files and the env files: `BaseCommand.init`, `config-discovery.ts`,
   `env-local.ts`.
2. The merge: a separate child process, `config-kernel.mjs`, started through `spawnSync` on every
   load (first under plain Node, then again under tsx so user configs may use TypeScript). It reads
   and deep-merges each file in order, passes every layer through a JSON round-trip, and keeps its own
   smaller copy of the auto-vars list.
3. Recipe config files: read and filtered to an allowlist in `repos/recipe-config-layers.ts`, before
   the merge.
4. Built-in entries: the `sous-recipes` repository and the `core` subscription are added after the
   merge, in `repos/defaults.ts`, then validated.
5. Variables: resolved later, on demand, once per caller, by `resolveRootScope`, which also pulls in
   recipe answers.
6. A second path to the subscriptions: `subscription-service.ts` re-reads
   `conf.d/510-subscriptions.jsonc` from disk and spreads it over the merged config.

`settings.ts` alone does nine jobs: re-exports, config shape types, loading, substitution, scope
resolution, aliases, tools, compilation and watch.

Under this specification, every one of those becomes a contributor, or a service a contributor uses,
owned by one plugin (S6).

## Contributors

A contributor is anything that adds to the config. Each config file is a contributor, and so is each
plugin that changes the config.

```ts
sous.config.contribute({
    id: "diagrams",

    contribute(config) {
        if (config.atPath("diagrams.enabled").valueOr(true)) {
            config.atPath("compilation.targets").appendValue({
                id: "diagrams",
                entryGlob: "${diagrams.sourceGlob}",
                outputs: [{ destinationDir: "${projectRoot}/docs/diagrams" }],
            });
        }
    },
});
```

A plugin's defaults for its own keys live in the schema it registers for them, never in a patch (see
"No `setDefault`"):

```ts
sous.entities.add("config-key", {
    id: "diagrams",
    schema: z.object({
        enabled: z.boolean().default(true),
        sourceGlob: z.string().default("docs/**/*.mmd"),
    }),
});
```

Config files are contributors too. `sous-plugin-config-files` finds `sous.config.*` and adds a
contributor for it. `sous-plugin-confd` finds the `conf.d` files and adds one contributor per file, named
after the file (`confd/610-mac.jsonc`). Recipe config files, the built-in entries and the environment
come in the same way, from the plugins that own them (S6).

## The Builder

> "I think config contributors should basically return a "patch" to the config, not the modified
> config itself. If a contributor comes up in the loop again, it should be provided the config
> _without its previous modifications_, but it may have access to its previous patches, if it needs
> them. I'm trying to make it so that each contributor does not need to manage idempotency, itself."
>
>   -- **Luke Chavers** in an agent session (2026-10-25)

1. A contributor never edits the config. It is given a builder object, and every change it makes
   through the builder is recorded as its patch, with its name.
2. The builder has operations for arrays as well as values, such as `appendValue`, so a contributor
   never has to replace a whole array to add one item.
3. A contributor is given the config made from every other contributor's latest patch, without its
   own. It may also read its own previous patches. So no contributor has to make itself idempotent.
4. Every read through the builder is recorded: each config key read, with the value it saw, and each
   entity list or entity read, with which entries existed (their ids, the plugin or contributor
   that added them, and a hash of each entry's fields that are not functions). Methods are left
   out of the hash, since they never compare equal across runs, so an entity must carry as data
   everything its methods depend on; an entity whose data lives only in its methods' closures reads
   the same when it is replaced, and its readers never run again.
5. A contributor adds the entities the config creates through the builder (`config.addEntity`).
   They are part of its patch, so they are removed and re-added when it re-runs (S1, "Entities").
6. During config building, contributors read entities through the builder (`config.entities(kind)`,
   `config.entity(kind, id)`), never through `sous.entities`, or changes to them would not re-run
   the contributor. Sous warns when a contributor reads `sous.entities` directly.

7. Applying a config file is one merge at the root (`config.root().merge(data)`). A merge reads
   what is already at every key it touches, so the builder records a read of the whole tree, and the
   contributor monitors the whole config automatically. A contributor that wants to watch more than
   it reads may say so with `monitors`, which stays available, though no built-in plugin needs it.

    ```ts
    // sous-plugin-confd: one contributor per file
    contribute: (config) => config.root().merge(file.data),   // reads the root, so monitors everything
    ```

8. The builder is built on sous's document-editing package (see "The Document-Editing Package"), so
   a contributor can change the config in every way that package can change a file.

```ts
contribute(config) {
    const outputs = config.atPath("recipes.skills.outputs");     // recorded as a read

    if (outputs.isArray()) {
        outputs.appendValue("${projectRoot}/.codex/skills");      // recorded in this patch
    }

    for (const target of config.entities("skill-target")) {      // recorded as a read of the list
        config.atPath("compilation.targets").appendValue({ /* ... */ });
    }
}
```

## The Loop

```ts
async function buildConfig(engine: Engine): Promise<SousConfig> {
    const patches = new Map<ContributorId, Patch>();
    const reads = new Map<ContributorId, Read[]>();

    for (let pass = 1; pass <= MAX_PASSES; pass++) {
        const contributors = engine.contributors.sorted();      // re-sorted every pass

        const toRun = contributors.filter((c) =>
            !patches.has(c.id)                                  // new this pass
            || reads.get(c.id)!.some((read) => read.changed()), // something it read changed
        );

        if (toRun.length === 0 && !engine.plugins.loadedNewOnes()) {
            return validate(applyInOrder(contributors, patches));
        }

        for (const contributor of toRun) {
            const view = new BuilderView(applyInOrder(contributors, patches, { without: contributor }));

            await contributor.contribute(view);

            patches.set(contributor.id, view.patch);
            reads.set(contributor.id, view.reads);
        }

        await engine.plugins.loadFrom(applyInOrder(contributors, patches).plugins);
    }

    throw new ConfigError("The config did not settle", /* the reads that kept changing */);
}
```

Rules:

1. Contributors run, and their patches apply, in apply order: each contributor's actual apply
   order (its `applyOrder`, moved where its `before` and `after` require), then its id (see "Order
   and stages"). The list is re-sorted every pass, so a contributor found partway through takes its
   sorted place, not the end of the list.
2. Each pass starts from an empty config and applies the stored patches in the order of rule 1
   (earlier stages first), each contributor's latest patch once, so an array append is never
   doubled. A contributor that re-runs keeps its place: re-running replaces its patch, and never
   moves it.
3. The user's files win because they apply last: the `sous.config.*` contributor has apply order
   89900 and each `conf.d` contributor 90000 plus the number its file name starts with, higher than
   any plugin's contributor uses, so their patches apply after every plugin's. They monitor the
   whole config, so any change in a pass re-runs them, and they see it (see "Order and stages").
4. A contributor re-runs only when a key or entity it read has changed since its last run. The
   others keep their stored patches.
5. A patch that replaces a value (a scalar, or an object whole) hides an earlier patch's value for
   that key. A patch that only adds keys beside it hides nothing.
6. The loop ends when nothing anyone read has changed, and no new contributor or plugin appeared.
7. The number of passes has a limit (10, for example). Going over it is an error naming the values
   that kept changing, the contributors they came from and the values they alternated between.
8. A contributor must give the same result for the same input.
9. Validation runs last, after values resolve, so a value built from a variable is checked.
10. Every pass and every contributor run is timed (L5).
11. No events fire while the config is being built (S1).

```text
pass 1:  contributors [config-files:sous.config.jsonc, sous-plugin-recipes, skills]
         skills reads skill-target entities: [claude-code]
         sous-plugin-recipes loads sous-plugin-codex, which adds skill-target "codex"
pass 2:  contributors [config-files:sous.config.jsonc, sous-plugin-recipes, sous-plugin-codex, skills]
         skills re-runs: the skill-target list it read changed
pass 3:  nothing anyone read changed → done
```

### Order and stages

**`applyOrder`** is a whole number from 0 to 99999 on a contributor, default `2000`, so a plugin can apply before (a lower number) or after (a higher
one) a contributor that declares none. Within a stage,
patches apply from the lowest number to the highest, so when two contributors set the same key,
the one with the higher number applies after the other and wins, however often either re-runs.
Contributors with the same number apply in id order (bytewise). Any other value is refused when
the contributor is registered.

**`before` and `after`** sit on contributors too. A plugin may declare them as well, as the
default for every contributor it adds. A name in either list may be a plugin (all its
contributors), a contributor id, or a wildcard. They make a contributor run, and its patch apply,
before or after the ones it names; running a contributor after the ones it reads also saves a pass.

When a number and a `before` or `after` disagree, `before` and `after` win. Each contributor has an
**actual apply order**, worked out from its `applyOrder`, `before` and `after` together:

1. A contributor declared `after` one that would otherwise apply after it moves to one past it.
   One declared `before` one that would otherwise apply before it moves to one less than it, never
   less than 0.
2. Moves cascade: what must apply after a moved contributor moves after it too, and what must
   apply before one moved earlier moves earlier too. When a `before` cannot go lower than 0, the
   contributor it names moves after it instead.
3. The actual apply order is not capped: it may pass 99999.
4. Sous logs each move at the `debug` level (S1, "Log levels"), naming both contributors and both
   numbers:

    ```text
    Apply order of "fixups" moves from 10 to 51, after "late" (50), because "fixups" declares after "late".
    ```

5. Declarations that form a cycle are still broken by name order, and sous warns once, naming them.

Patches apply sorted by one key: the actual apply order padded with zeros to six digits, followed
by the contributor id, compared bytewise (`089900config-files.main`, `090610confd/610-mac.jsonc`,
`100000late-fixups`). Six digits leave room for an actual apply order past 99999.

**`"*"`** in `after` means every contributor that does not itself declare `after: ["*"]`, so a
contributor declaring it applies after all of those, in its stage. Among the contributors that
declare it, their other declarations, numbers and ids decide. A contributor that names one of them
explicitly keeps its own declaration. `before: ["*"]` is the mirror image. Sous's own files no
longer use `"*"`; it stays for any plugin that needs it.

```ts
export default definePlugin({
    name: "sous-plugin-claude-code",
    after: ["sous-plugin-skills"],                    // default for every contributor this plugin adds

    register(sous) {
        sous.config.contribute({
            id: "claude-code/defaults",          // inherits: after sous-plugin-skills
            contribute(config) {
                // ...
            },
        });

        sous.config.contribute({
            id: "claude-code/late-fixups",
            after: ["confd/*"],                  // its own: after every conf.d file, so it moves
            contribute(config) {                 // to one past the last one's number
                // ...
            },
        });
    },
});
```

**The user's files apply last.** `sous-plugin-config-files` adds a contributor for `sous.config.*`, with
apply order 89900, and one for each patch file beside it, with the same number (their ids,
`config-files/<file name>`, sort after `config-files.main`). `sous-plugin-confd` adds one contributor per
`conf.d` file, with apply order 90000 plus the number the file's name starts with
(`500-repos.jsonc` applies at 90500, `610-browser.jsonc` at 90610); a name that starts with no
number gets 90500, and a number above 9999 counts as 9999 (apply order 99999), with a `debug` report
naming the file, the number read and the number used. A `conf.d` contributor declares no `after`:
its number alone puts it after `sous.config.*` (89900), even for a `000-` file. Plugins use
lower numbers, so the user's patches apply after theirs. Each applies its file as one merge at the
root, so each monitors the whole config automatically (rule 7 of "The Builder"). Any change in a
pass, by any plugin, re-runs them, so they see it. Re-running costs little, since the files are
already parsed, and it stops on its own: a file that re-runs and produces the same patch changes
nothing, so nothing is triggered again.

Among themselves, the files keep today's order through their numbers: Luke ruled that the numbers
in `conf.d` file names do not differ in length, so ordering by number gives the same order as the
bytewise file-name order of today, and files with the same number apply in id order
(`confd/<file name>`), bytewise.

```ts
// sous-plugin-confd
for (const file of listConfdFiles(project)) {
    sous.config.contribute({
        id: `confd/${file.name}`,
        applyOrder: confdApplyOrder(file.name),        // 90000 + leading number (at most 9999), or 90500
        contribute: (config) => config.root().merge(file.data),
    });
}
```

```text
each pass:  plugins (0…89899) → sous.config.* (89900) → confd/500-repos (90500)
            → confd/510-subscriptions (90510) → confd/610-mac (90610)
```

Worked through with a real file. `sous-plugin-acme-standards`, shipped in a recipe, turns source
comments on; the project's `sous.config.js` turns them off:

```ts
// sous-plugin-acme-standards
contribute(config) {
    config.atPath("compilation.includeSourceComments").setValue(true);
}
```

```js
// .sous/sous.config.js (excerpt)
compilation: {
    includeSourceComments: false,
},
```

```text
acme's contributor sets includeSourceComments = true, which changes the config
→ the sous.config.* contributor re-runs; it applies after acme (89900 against 2000), so its merge wins: false
result: false. In a project whose files don't set it: true.
```

```text
pass 1:  sous-plugin-skills        adds compilation targets for .claude/skills
         confd/610-mac        patch applied last
         sous-plugin-recipes       loads sous-plugin-codex, which adds skill-target "codex"
pass 2:  sous-plugin-skills        re-runs: the skill-target list changed; adds a target for .codex/skills
         confd/610-mac        re-runs: the config changed; it still applies last, so its patch still wins
pass 3:  nothing changed → done
```

**Stages.** A contributor may declare a stage: any number, default `0`. The goal is to keep
everything in stage 0, but adding stages is cheap.

```ts
sous.config.contribute({
    id: "team-policy",
    stage: 7,
    contribute(config) {
        config.atPath("compilation.overwriteUntracked").setValue(false);
    },
});
```

1. Stages run from the lowest number to the highest. Each runs the loop above until nothing changes;
   then the next stage starts from the config the earlier stages produced.
2. A finished stage never runs again.
3. A plugin loaded during stage N has every stage it declares shifted by N: its stage-0 contributors
   run in stage N, its stage-2 contributors in stage N + 2. This nests, so no contributor lands in a
   stage that has already finished.
4. Contributors of finished stages stay watched. When something one of them monitors changes, sous
   logs, at the `debug` level (S1, "Log levels"), that it would have re-run and why it did not:

    ```text
    plugin-x, running in config stage 7, changed recipes.skills.outputs, which would have made
    plugin-y re-run, but plugin-y is in stage 0, so it didn't.
    ```

The user's ruling on what a later stage is for:

> "the whole point of putting something in a later stage is specifically to have it process after
> everything else. [...] At some point, people have to learn how the engine works."
>
>   -- **Luke Chavers** in an agent session (2026-10-29)

Sous's own use of a later stage: the compiler lists every file a build writes (`compilation.files`)
and applies `compilation.varOverrides` in stage 1, because both must see every target that stage 0
adds (S6, "Compiler"). A target added in a later stage is never listed, and a build says so.

### Plugins load inside the loop

The plugins to load are an ordinary config key (`plugins`, S1). After each pass, the engine loads
the plugins the config now lists, and their contributors join the next pass. A plugin removed from
the list in a later pass stays in memory, since its code cannot be unloaded, but its contributors no
longer run and their patches are dropped.

### Downloads

> "there will be a plugin called `plugin-recipes` (or whatever); it will download whatever it needs,
> do whatever it needs to do, then the loop continues."
>
>   -- **Luke Chavers** in an agent session (2026-10-25)

`sous-plugin-recipes` is a contributor that downloads the subscribed recipes the config needs, so their
config files, plugins and content can join the loop. Downloads are cached, so later passes find them
already there. On a machine with no network and nothing downloaded yet, building the config fails
and says what it could not download.

### The project's own recipes

The contributor `recipes.project` runs before `recipes.fetch`. It reads every recipe that
`projectRecipes.paths` covers (`.sous/recipes/*` by default) from the project's working tree, through
the `recipes.finder` service, and adds each one not left out by `projectRecipes.exclude` as an
`active-recipe` entity with `source: "project"` and the reserved repository name `project`. Nothing is
downloaded or locked for them; every build reads them again. Their config layers, plugins, handlers and
contents then join the loop as any active recipe's do. `recipes.fetch` reads those entities to skip a
subscribed recipe of the same key and to reach what they need from other repositories; that is locked
with the project recipe's key as its holder. Following law L8, `recipes.project` also adds the
project's own `sous.repo.yaml` as `recipes.repository` and every `sous.namespace.yaml` the search
passed as `recipes.namespaces` (S12).

### The built-in entries

The contributor `recipes.core` (`sous-plugin-recipes`) runs before the user's config files and merges
three entries into the config, each exactly as a person could have written it, marked
`addedBy: "sous"`:

- `repos.sous`: `https://github.com/sous-io/sous`, the sous repository, which publishes only the
  `core` namespace (S17, tags only);
- `repos.the-pantry`: `https://github.com/sous-io/the-pantry`, the official recipe repository;
- `subscriptions.core`: the range is exactly the running sous version.

Neither repository entry names a `provider`: the URL says which host reads it, so a project that sets
only `repos.the-pantry.url` (a mirror, a local copy) gets the host that URL needs. The user's files
merge over these entries field by field, so each opt-out is one field:
`subscriptions: { core: { enabled: false } }` drops `core` (the only way to), and
`repos: { "the-pantry": { enabled: false } }` stops trusting the official recipe repository. The `sous`
repository cannot be switched off: the `repos` key's validation refuses `repos.sous.enabled: false`,
naming the `core` setting instead. A `repos` entry holding only `enabled: false` needs no `url`, so an
entry that switches off a repository sous no longer provides (`sous-recipes`) stays valid and names
nothing.

### Speed

> "every "build config" step should be fast as fuck... with exceptions when something is missing."
>
>   -- **Luke Chavers** in an agent session (2026-10-25)

A config whose contributors read nothing that later changes settles in one pass. Re-running only
the contributors whose reads changed keeps later passes short.

### One build per harness

The loop above is one build. The engine runs it once with no harness, then once more for every
registered harness, and merges the results into the config intents read (S8, one config build per
harness). Each build is complete and independent: its own passes, plugins and validation.
Contributors read the build's harness as `config.harness.id` (`""` with none).

### "What if" builds

The engine can build a separate config on request, with extra contributors, without replacing the
real one: for previewing a recipe update, or trying another value for a variable. It gets its own
`config`-lifetime services (S1).

```ts
const preview = await ctx.engine.buildConfig({
    extraContributors: [pinRecipeVersion("workflow/github-projects", "1.3.0")],
});
```

## Config Files

### No child process

`sous-plugin-config-files` and `sous-plugin-confd` load every file in-process. `config-kernel.mjs` goes away.

- `.json`, `.jsonc` and `.yaml` files are parsed; `.js` and `.ts` files are imported in the main
  process.
- A `.js` or `.ts` file exports `configure(config)`, and is given the builder, like any contributor.
  It runs again whenever it re-runs, and must give the same result for the same input.
- Node cannot unload an imported ES module, so when a `.js` file changes on disk, it is imported again
  under a new URL, and the old copy stays in memory. This small leak per reload only affects watch
  mode and long-running processes.
- A file is read from disk once per build; re-running its contributor in a later pass reuses what was
  read.

### Config expressions are part of the same loop

Config expressions (S5) are evaluated inside each file's contributor, before its values go into its
patch, so an expression never meets a merge. Before this specification, a separate loop re-evaluated
each file and repeated until no expression read a variable whose value then changed. That loop is
now this one: every variable an expression reads is recorded as a read, and the file's contributor
re-runs when that variable's resolved value changes.

1. An expression sees the variables resolved from the other contributors' latest patches, plus its
   own file's plain `_vars`.
2. LiquidJS lists the variables an expression reads without running it, so sous knows which reads to
   record.
3. A variable unknown during a pass is `undefined`. If it is still unknown when the config settles,
   that is an error naming it.

Example: a subscription switched off on a Mac only.

```jsonc
// conf.d/510-subscriptions.jsonc (sous writes this)
{
    "subscriptions": {
        "tool-usage/automated-browser-tasks": {
            "range": "^2.1.0",
            "prerelease": false,
            "alwaysPull": true,
            "addedAt": "2026-10-12T14:03:00Z",
            "addedBy": "user"
        }
    }
}
```

```jsonc
// conf.d/610-mac.jsonc (the user writes this)
{
    "subscriptions": {
        "tool-usage/automated-browser-tasks": {
            "enabled": {
                "$if": {
                    "expr": "host.platform == 'darwin'",
                    "then": false
                }
            }
        }
    }
}
```

```text
Mac      610 evaluates to { enabled: false }; applied key by key, every 510 field survives
Linux    610's condition is false and there is no $else, so enabled is undefined and dropped;
         610 contributes {} and the subscription stays on
```

Example: a variable set in a later file.

```text
Files: sous.config (machineRole: laptop) → 610-browser ($if machineRole == 'laptop') → 700-ci (machineRole: ci)

Pass 1   610-browser reads machineRole → "laptop" → enabled: true; 700-ci then sets "ci"
Pass 2   610-browser re-runs: machineRole now resolves to "ci" → enabled: false
Pass 3   nothing it read changed → done
```

### Variable scopes

`_vars` may be set at four levels, each inheriting the levels above it, inner values winning:

```text
root _vars
└── compilation._vars
    └── compilation.targets[]._vars
        └── targets[].outputs[]._vars
```

An expression sees the `_vars` of every level that contains it, and no others. An expression under
`subscriptions`, `repos` or any other top-level key sees only the root `_vars`. Recipe outputs also
get a scope per recipe, holding that recipe's answers.

When a file renders, the `_vars` of every `compilation.varOverrides` rule whose pattern matches its
path are laid over the output's scope, so a rule wins over the output's own `_vars`. They are set on
the file's entry in `compilation.files` in config stage 1, so no expression reads them.

### Recipe answers

No expression under `subscriptions` or `repos` may read a recipe's answers: which recipes are pinned
depends on the subscriptions, so switching a subscription off would remove the answer that switched
it off. Doing so is an error:

```text
Error: subscriptions."workflow/github-projects".enabled reads githubProjectId,
which is an answer to a recipe. An expression that decides which recipes are
subscribed or pinned (anything under "subscriptions" or "repos") cannot read
recipe answers.
  in conf.d/610-team.jsonc
```

Everywhere else, expressions may read recipe answers.

## Rulings That Still Hold

### Sous always reads the built config

> "510 is not special outside of how it affects config loading and outside of the fact that Sous
> generally manages the 5?? files. Because Sous' config can be very complex, very very complex, Sous
> should _always_ rebuild the shared config when pulling information from it. Assuming that 510 is a
> special source of subscription info is a party foul, outright!"
>
>   -- **Luke Chavers** in an agent session

No code treats one config file as special. An intent that writes a managed file is part of a series
chain, and the engine rebuilds the config after it (S1); nothing re-reads the file itself.

### Sous's edits to the files it manages are surgical

> "user edits to the 500 files should _generally_ be preserved. Even though Sous owns those files,
> its edits should be surgical. Each edit Sous makes to those files should precisely follow Sous'
> intent. [...] If we add a command (and we should, btw) that was `sous subscription disable <ref>`
> then I would expect Sous to overwrite my condition. Same with `enable`. However, if I add another
> subscription, I would expect Sous to keep that line as-is; only adding the new sub."
>
>   -- **Luke Chavers** in an agent session

Managed files are edited key by key, by intents, never by contributors. `sous subscription disable
<ref>` and `enable <ref>` are added.

### The robustness principle

> "We want to apply the robustness principle: we will accept _many_ different forms of the same
> thing."
>
>   -- **Luke Chavers** in an agent session (2026-10-18)

Sous accepts many forms when reading config, and writes one form.

### Plugins add config keys

The keys the config may hold are `config-key` entities. A plugin adds the keys it owns, with their
schema, and validation rejects unknown keys:

```ts
sous.entities.add("config-key", {
    id: "diagrams",
    schema: z.object({
        enabled: z.boolean().default(true),
        sourceGlob: z.string(),
        outputDir: z.string(),
    }),
});
```

### Where a value came from

Every change goes through the builder, which records which contributor made it, so errors name the
file or plugin, and `sous config get --layers` lists every change to a key, in order, with its author
(G4).

### Plain JSON data

The config is always plain JSON data, so `sous config show` can print it exactly, `sous mcp` can
send it, and a cache can store it. A value put into a patch passes through a JSON round-trip: a
`RegExp`, a function or a `Date` is dropped, and a regular expression is written as a string
`/.../`. Config expressions rely on `undefined` values being dropped. Entities are not config data:
they hold functions, and live beside the config.

### Where the other settings go

Aliases, tools, compilation and watch settings belong to the plugins that use them (S6). Each adds
its own `config-key` entities and reads the built config.

## What `sous config show` and `get` Print

`config show` and `config get` are intents, run after the config is built.

- `show` and `get` print evaluated values: what sous will do on this machine.
- `--layers` shows each contributor's change to the value, in order: for a config file, the
  expression as written, what it evaluated to and the values it read; then the result and the number
  of passes.
- `--raw` prints each config file as written, in order.
- `--harness <id>` prints that harness's own config build instead of the merged config (S8). Once
  any change came from a harness's build, `--layers` names the build of every change.

```text
$ sous config get subscriptions."tool-usage/automated-browser-tasks".enabled --layers
conf.d/510-subscriptions.jsonc   (not set)
conf.d/610-mac.jsonc             {
                                   "$if": {
                                     "expr": "host.platform == 'darwin'",
                                     "then": false
                                   }
                                 }
                                 → false   (host.platform = "darwin")
result                           false     (settled after 1 pass)
```

Each layer is named in full, wrapping onto a second line when the column is too narrow for it, and each
value is pretty-printed JSON, never cut short.

## Patches

1. Every operation a contributor performs through the builder ends up as primitive operations. One
   primitive is a `Patch`. The primitives:

    | `op` | What it does |
    | --- | --- |
    | `setKey` | sets one key of an object |
    | `deleteKey` | deletes one key of an object |
    | `renameKey` | renames one key of an object |
    | `setIndex` | sets one item of an array |
    | `insertAt` | inserts one item into an array |
    | `removeIndex` | removes one item from an array |

2. Every other operation is a helper built on the primitives. Reading through the builder records
   the read; the helper then looks at the current value and emits primitives. `removeWhere` finds
   each matching item and emits one `removeIndex` per match, from the highest index down, so earlier
   removals do not shift later ones. Plugins may write helpers of their own (L7).

    ```ts
    config.atPath("compilation.targets").removeWhere((target) => target.id === "diagrams");
    // compilation.targets is now monitored; the item at index 7 matches, so the helper records:
    // { "op": "removeIndex", "path": "compilation.targets", "index": 7 }
    ```

3. An index a helper computed never goes stale: the contributor read the array to compute it, so
   if anyone changes that array, the contributor re-runs and computes it again.
4. A `PatchSet` holds `Patch`es and other `PatchSet`s. A helper's work is a named `PatchSet` of its
   primitives, and one contributor run produces one `PatchSet`. The engine keeps an outer list of
   contributors' `PatchSet`s, in the apply order of the contributors, and applies it to an empty
   config on every pass. A re-run replaces that contributor's `PatchSet` in its place.
5. Since every `Patch` is a primitive over plain JSON values, any `PatchSet` serializes to JSON and
   back. A `PatchSet` can be saved, sent over MCP or to a web front end, previewed, and applied
   later.
6. `sous config show --layers` shows both levels:

    ```text
    confd/620-no-diagrams.js
      removeWhere compilation.targets                  ← a PatchSet
        removeIndex compilation.targets[7]             ← a Patch
    ```

### Patch files

`sous-plugin-config-files` and `sous-plugin-confd` also read files of raw patches, such as
`conf.d/720-my-special-thing.patch.json` and `conf.d/721-my-list-of-things.patch.jsonl`. Such a file
is a contributor whose operations come from the file instead of being computed.

1. A `.patch.json` file holds one patch, unless its top-level object has a single key, `$patches`,
   holding an array: then each item is a patch.
2. A `.patch.jsonl` file holds one patch per line, so a tool or an agent can add a line without
   parsing the file.
3. An index written by hand is never recomputed: `removeIndex 7` removes whatever is at index 7 at
   that point in the pass. Key and path operations have no such edge. Patch files are for people who
   know how the engine works.

```jsonc
// .sous/conf.d/720-my-special-thing.patch.json: several patches, so a single $patches key
{
    "$patches": [
        { "op": "setKey", "path": "compilation", "key": "overwriteUntracked", "value": false },
        { "op": "deleteKey", "path": "tools", "key": "codex" }
    ]
}
```

```jsonc
// .sous/conf.d/722-one-thing.patch.json: one patch
{ "op": "setKey", "path": "_vars", "key": "machineRole", "value": "laptop" }
```

```jsonl
// .sous/conf.d/721-my-list-of-things.patch.jsonl: one patch per line
{"op": "insertAt", "path": "compilation.targets", "index": 0, "value": {"id": "first", "entryPoint": "a.tpl.md"}}
{"op": "setKey", "path": "_vars", "key": "machineRole", "value": "laptop"}
```

The user's ruling on patch files and their edge:

> "if a user is diving that deep, they need to understand the engine. I just wanted to grab this
> freebie."
>
>   -- **Luke Chavers** in an agent session (2026-10-29)

## No `setDefault`

The builder has no `setDefault`. Two things already cover every case found:

1. A plugin's defaults for its own keys live in the schema it registers (`.default(...)`), and are
   filled in when the finished config is checked. A plugin never writes to its own part of the
   config just to supply a default.
2. A plugin that suggests a value for a key someone else owns uses an ordinary set. The user's files
   apply after every plugin and re-run after any change, so the user's value wins whenever there
   is one.

The only case `setDefault` would add is two plugins setting one key, with one meant to give way to
the other. No real case was found; it can be added later if one appears.

## The Document-Editing Package

Plugins must be able to change the config surgically, in many different ways. The same need exists
for files outside the config: sous plans to edit JSON and YAML files other tools own, such as Claude
Code's settings files, and already edits its own managed `conf.d` files key by key, keeping the
user's comments and formatting (see "Sous's edits to the files it manages are surgical").

So one package, `sous-lib-documents` (S6), edits a JSON, JSONC or YAML document, or the YAML frontmatter of a
Markdown file, surgically: an edit changes only the values it was told to change, and leaves every
other byte of the file as it was. It also edits a plain text file, such as `.gitignore`, as a list
of lines, and keeps named blocks in it between marker lines. `formatForPath(path)` says which of
these a file is. The config builder is that package plus read recording and patches. The managed
`conf.d` edits, and any plugin editing another tool's file, use the package directly, through a
service.

The operations it needs, at least:

```ts
const node = doc.atPath("compilation.targets");

// Inspecting
node.exists();
node.type();                   // "object" | "array" | "string" | "number" | "boolean" | "null"
node.isArray();
node.isObject();
node.get();
node.valueOr(fallback);

// Objects and values
node.set(value);
node.delete();
node.rename("newKey");
node.merge(object);            // key by key; arrays joined
node.replace(object);          // whole
doc.atPath("tools").keys();

// Arrays
node.append(item);
node.prepend(item);
node.insertAt(2, item);
node.removeAt(2);
node.removeWhere((target) => target.id === "diagrams");
node.upsertWhere((target) => target.id === "diagrams", item);   // replace the match, or append
node.findWhere((target) => target.id === "diagrams");           // a node for the match, to edit in place
node.atIndex(0);
node.move(from, to);
node.dedupe();

// Comparing structurally, adding only what is missing, ordering
node.includes(item);           // also indexOf, equals, indexWhere, findAll
node.insertAtIfMissing(0, item);   // also appendIfMissing, prependIfMissing
node.removeValues([item]);
node.sort();
doc.root().moveKeyBefore("env", "permissions");   // also moveKeyAfter, moveKeyFirst, moveKeyLast, sortKeys

// Putting a key in a given place, and a removed key or item back where it was
doc.root().insertKey("mode", "loose", { after: "name" });   // or { before: "x" }, { index: 2 }
const entry = doc.atPath("mode").entrySource();   // its exact text, comments included, and its place
doc.atPath("mode").restoreEntrySource("loose", entry);   // after the key that was before it, byte for byte
doc.atPath("single").valueSource();   // a value's exact text, to put back with restoreValueSource

// The whole document
doc.root().merge(data);
doc.toString();                // the edited text: every untouched byte as it was
```

The comment attached to a key or list item, in JSONC, YAML and Markdown frontmatter (plain JSON has
none, and refuses): the comment lines directly above it, and the comment ending its line. A comment
is not a value, so these edit the text directly and make no `Patch`:

```ts
doc.setComment("model", "before", "Chosen by the platform team");   // add or replace; several lines allowed
doc.setComment("tools[1]", "after", "dangerous");                    // one line
doc.comment("model", "before");                                      // "Chosen by the platform team"
doc.removeComment("model", "after");
doc.commentSource("model", "before");    // the exact bytes, to put back with restoreCommentSource
```

Those comments belong to their key or item. A key or item that starts its line is an entry block:
its comment lines above, its own lines and the comment ending them. Removing, moving or reordering
it carries the whole block; blank lines (and comments that belong to no entry) are in no block, so
they stay between the same places. Inserting a key puts its lines between its neighbours' blocks,
rewriting no other key.

A YAML file holding several documents separated by `---` lines, which `parseDocument` refuses:

```ts
const stream = parseYamlStream(text);

stream.count();
stream.document(1).atPath("spec.replicas").set(3);   // a document like any other
stream.toString();                                   // the other documents byte for byte
```

A plain text file, as lines:

```ts
const file = parseLines(text, { comment: commentStyleForPath(".gitignore") });

file.includes("dist/");
file.insert("dist/", { after: "# build output" });   // "start", "end", { before }, { line: n }
file.remove("dist/");
file.setBlock("session-files", ["docs/context/.kw-session-*"]);
file.removeBlock("session-files");
```

Inside a contributor, every read is recorded as a read, and every change ends up as primitive
`Patch`es (see "Patches"). The same `Patch`es can describe an edit to any file, so a file edit can be
previewed or dry-run before it is written.

## Open Questions

None.

## Changes

### 2026-12-03: Two built-in repositories

"The built-in entries" is new. `recipes.core` adds the repositories `sous` and `the-pantry`, in place
of the one official repository `sous-recipes`, which is no longer built in; `sous` cannot be switched
off, and an entry that only switches a repository off needs no `url`. Luke's rulings (2026-12-03):

> "There will be no way to turn off the new, core, repo. But you can disable it via `{ "subscriptions": {
> "core": { "enabled": false } } }`. Nothing else will "automatically" disable the core recipe
> subscription(s)."
>
>   -- **Luke Chavers** in an agent session (2026-12-03)

The built-in entries naming no `provider` is the agent's choice; not yet reviewed by Luke.

### 2026-12-03: The project's own recipes

"The project's own recipes" is new: the contributor `recipes.project`, before `recipes.fetch`, adds
the project's own recipes as active recipes read from the working tree. From gh-47 ("A project uses its own recipes from the paths its config names, `.sous/recipes/*` by default").

### 2026-11-20: An entity read records a hash of the entity's data

"The Builder", rule 4, now says what core already did: an entity read records a
hash of the entry's fields that are not functions, and so an entity must carry as data everything
its methods depend on. The `recipe-answers` variable source kept its definitions only in its
methods, so a recipe manifest condition reading an answer never saw it (#266); it now carries them
as `definitions`.

### 2026-11-18: Keys and items carry their comment lines; a key can go back where it was

"The Document-Editing Package" now knows which comment lines belong to which key, using the
definition of the comment "before" a node: the comment lines directly above it at its indentation,
with no blank line between. A key or list item that starts its line is removed, moved and reordered
with those lines and the comment ending its line, in JSONC and YAML (and so in Markdown
frontmatter); `sort`, `sortKeys` and the key moves swap whole entries in place. Blank lines are not
part of any entry and stay between the same places, so sorting and sorting back restores the text
byte for byte. New node methods: `insertKey(key, value, { before | after | index }, source?)` adds
a key without rewriting the keys after it; `entrySource()` and `restoreEntrySource(value, entry)`
record a key's or item's exact text and place (the key before it, its index, the blank lines
between) and put it back there; `valueSource()` and `restoreValueSource(value, source)` do the same
for a value's layout. A document with no text gets the same key order through primitives, and every
change is still recorded as the primitives that make it. What changes for `sous config set` and
the managed `conf.d` edits: removing a key now also removes the comment lines directly above it.
Built for the editor's exact undo (S9), under Luke's ruling that every edit is surgical; the
blank-line rule is the agent's choice, not yet reviewed by Luke.

### 2026-11-18: Comments, and a YAML file holding several documents

"The Document-Editing Package" gains the two things the editor's comment operations and
`selectDocument` (S9) need, from the operation list Luke accepted, under his ruling that every edit
is surgical:

- Reading, setting and removing the comment before or after a key or list item, in JSONC (`//` and
  `/* */`), YAML and Markdown frontmatter. Only the comment's bytes change, in the file's line
  endings; new comment lines take the node's indentation; a replaced `/* */` stays a block. An edit
  that would change a value, a value sharing its line with others, and plain JSON are refused.
- `parseYamlStream`: one document of a YAML file holding several, by index, written back with the
  others byte for byte. What `parseDocument` does with such a file is unchanged: it refuses it
  ("Source contains multiple documents").

The API shape is the agent's; not yet reviewed by Luke.

### 2026-11-18: One build per harness

"One build per harness" added, and `--layers` names the build of each change
(`ConfigLayer.build`, `Contribution.build`); `sous config show` and `get` take `--harness <id>` to
print one harness's own build. From Luke's accepted design (S8): "I accept your recommendations"
(2026-11-16). A "what if" build runs the harness builds too.

### 2026-11-20: `config get --layers` shows names and values whole

**What changed.** The example under "Inspecting": each layer is named in full (wrapped, never cut) and
each value is pretty-printed JSON, never cut short.

**Why.** A long contributor name was cut in the middle (`memori…argets`) and a value was cut at 80
characters. The user chose, on gh-230 item 5 (2026-11-20), the option that shows layer names in full and
values as pretty-printed JSON, never cut.

### 2026-11-18: Every document edit is surgical; Markdown frontmatter and plain text lines

Rulings by Luke while deciding how Sous edits other tools' files (2026-11-17). On YAML, which was
reprinted whole after any edit:

> "yes, all document edits should be surgical."

On the frontmatter of Markdown files, such as an agent file's `model`:

> "Front matter in markdown files should be supported."

On TOML: "add toml as its own issue, keep it out of this work." On a plugin adding a format: "Yes,
but not now."

**What changed.** "The Document-Editing Package". The agreed meaning of surgical: an edit changes
only the values it was told to change, and leaves every other byte of the file as it was.

- YAML is edited in its text, at the places the parse gives for each node, as JSONC already was.
  Every line an edit does not touch stays byte for byte: comments, key order, indentation, quoting
  style, blank lines, block and flow style, line endings. A new value is written like the one it
  replaces; new keys and items take their neighbors' indentation; new strings are quoted the way
  most strings in the file are.
- Each YAML edit is read back and compared with the value asked for. When an edit cannot be made
  in place (a key written with `?`, a list item whose value starts below its dash), the document is
  reprinted whole, as before, keeping comments, and the document reports it. An edit to a value a
  YAML anchor shares with its aliases is refused with an error, since it would change every copy;
  before, it changed them silently.
- A new format, `markdown`: the document is the YAML frontmatter at the top of a Markdown file. The
  body is never changed. A file with no frontmatter gets one when a value is set, and an edit that
  empties the frontmatter removes the block.
- A new format, `lines`: a plain text file as a list of lines, with the operations to test for a
  line, add one (at the end, the start, after or before a line, or at a line number), remove one,
  and keep a named block between the marker lines `>>> sous managed: <name> (do not edit between
  these markers)` and `<<< sous managed: <name>`, in the file type's comment style. A damaged block
  is an error, never a guess.
- `formatForPath(path)` chooses the format from a path; `commentStyleForPath(path)` the comment
  style. TOML has no format yet.
- New node operations for the declared edits to build on: structural comparison (`includes`,
  `indexOf`, `equals`, `indexWhere`, `findAll`), adding a list item only when it is missing
  (`appendIfMissing`, `prependIfMissing`, `insertAtIfMissing`), `removeValues`, `sort`, and moving
  keys (`moveKeyBefore`, `moveKeyAfter`, `moveKeyFirst`, `moveKeyLast`, `sortKeys`). They are made
  of the six existing primitives; a key or item moved this way keeps its old text and comments.

**Why.** Sous is to edit files that people and other programs also write (`.claude/settings.json`,
CI files, agent files' frontmatter, `.gitignore`), and a committed file should show only the line
that changed. The operations that state what must be true (`ensureIncludes`, `ensureLine` and the
rest) belong to the editor plugin that composes them from these.

### 2026-11-18: The compiler lists output files in stage 1; variables by output path

Approved by Luke in agent sessions, 2026-11-16 to 2026-11-18:

> "So issue 2 should include moving the glob expansion out to a contributor, with glob-based variable
> overrides becoming a little added bonus."

**What changed.** "Order and stages" names Sous's first use of a later stage: the compiler's
`compiler.files` and `compiler.var-overrides` contributors run in stage 1, after every target is
added (S6, "Compiler"). In stage 0 the listing ran on every pass in which a target changed, and its
result made the user's config files, which watch the whole config, run again; in stage 1 it runs
once. "Variable scopes" adds the level `compilation.varOverrides` sets, which wins over an output's
own `_vars`. Config building now reads the disk for each glob target, which it did not before. Both
contributors are timed as every contributor is (L5); on Sous's own repository the listing takes about
30 ms of the 100 ms a contributor may take, and on a project with 1000 files under one glob about
35 ms (G9).

### 2026-10-30: Walk of apply order; same base name fails in one directory

Rulings by Luke in an agent session (2026-10-30).

On the number for `sous.config.*`:

> "3, but give it 89900"

On a long number at the start of a `conf.d` file name:

> "option 1"

On the default `applyOrder`:

> "2"

On two files that share a base name:

> "we should fail if two files in the same _directory_ have the same base name."

**What changed.** `sous.config.*` and its patch files apply at 89900 (was 90000). A `conf.d` file
no longer declares `after` the `sous.config.*` contributors; its number alone (90000 plus the
number its name starts with, 90500 with none) orders it, and `confd.files` stays at 90000. The
number at the start of a `conf.d` file name counts as at most 9999 (apply order 99999), and a
`debug` report names the file, the number read and the number used. The default `applyOrder` is
2000 (was 0), so a plugin can apply before a contributor that declares none; a `before` still stops
at 0. Two config files in one directory that share a base name (the name without its final
extension) fail the build with a `ConfigError` naming both files: this covers `conf.d` files
(unchanged) and now also two main config files in `.sous/` (was a warning that read the first). A
main config file and a `conf.d` file may share a base name, since they sit in different
directories.

**Why.** Putting `sous.config.*` below every `conf.d` number makes the `after` declaration
unnecessary, and a cap keeps every file inside the number range. A default of 2000 leaves room
below it for contributors that must apply before the plugins that declare none.

### 2026-10-30: Contributors declare an apply order; the user's files use numbers instead of `"*"`

Approved by Luke after agreeing to the design: "yes, do it" (2026-10-30). He then ruled how the
user's files get their numbers: `sous.config.*` 90000, each `conf.d` file 90000 plus the number its
name starts with, 90500 for a name with none.

**What changed.** Rules 1 to 3 of "The Loop", and "Order and stages". A contributor may declare
`applyOrder`, a whole number from 0 to 99999 (default 0); within a stage, patches apply from the
lowest number to the highest, then by id, sorted by the actual apply order padded to six digits
followed by the id. `before` and `after` still win: each contributor's actual apply order is moved
to one past (or one less than) the contributor it must apply after (or before), cascading, may
pass 99999, and each move is logged at the `debug` level. The user's files no longer declare
`after: ["*"]` or the file-to-file `after` chain: `sous.config.*` and its patch files apply at
90000, each `conf.d` file at 90000 plus its leading number (90500 without one), and a `conf.d` file
still declares `after` the `sous.config.*` contributors so a `000-` file applies after them.
`"*"` still works for other contributors. `sous config show --layers` shows each contributor's
apply order, and the one it moved to.

**Why.** A number says plainly where a contributor's patch applies, and lets a plugin apply after
other plugins without naming them, where `"*"` was a special case only the user's files could use
well. One change in behavior: `conf.d` files now apply by number, so `2-a.json` applies before
`10-b.json` (bytewise, `10-` came first). Luke ruled that `conf.d` numbers do not differ in length,
so real projects keep their order.

### 2026-10-29: Patches apply in the sorted order, and a re-run no longer moves a patch

Made by the agent while the user was away; needs Luke's review.

**What changed.** Rules 2 and 3 of "The Loop", and "Order and stages". Patches used to apply in the
order their contributors last ran, and a contributor that re-ran moved its patch to the end; the
user's files won because they re-ran last. Now patches apply in the sorted order (names,
`before` and `after`, stages), and a re-run keeps a patch in its place. The user's files apply last,
and win, because they declare `after: ["*"]`, which sorts them after every contributor that is not
one of the user's files, and then their own file-order chain. `"*"` is new. (On 2026-10-30, apply
orders replaced `"*"` for the user's files; see above.)

**Why.** With every file monitoring the whole config, the old rule never settled when a file read
a variable that a later file set. The example in "Config expressions are part of the same loop":

```text
sous.config.jsonc     _vars.machineRole = "laptop"
conf.d/610-browser    reads machineRole
conf.d/700-ci         _vars.machineRole = "ci"
```

Every change re-ran all three files. Whichever of `sous.config.*` and `700-ci` re-ran last moved to
the end and won, so `machineRole` flipped between "laptop" and "ci" on every pass, `610-browser`
re-ran each time, and the build stopped at the pass limit. With a stable order, `700-ci` always
applies after `sous.config.*`: `610-browser` sees "ci" in pass 2 and the build settles in pass 3.
The outcome the user asked for is the same (the user's files win, in file order); it is now
deterministic and always settles.
