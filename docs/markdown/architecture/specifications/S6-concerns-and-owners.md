# S6: Concerns and Owners

**Status:** Accepted on 2026-10-29. From now on, a
change to this specification is recorded under "Changes".

**Serves:** G1 (strong encapsulation), G2 (a plugin system), G3 (versatility, always), G5
(obvious, enforceable boundaries), G6 (testability), G7 (any combination of sous's parts
inside the monorepo), G8 (works without any one agent tool).

**Shaped by:** L1 (one owner per concern), L2 (one implementation per concern), L3 (services never
print, prompt or exit), L4 (every prompt has a flag), L5 (everything is timed).

## What This Specifies

Every concern sous handles, the one owner of each, and the package the owner lives in. Sous is a
small engine, `core`, and a set of plugins; nearly every concern lives in a plugin. For each plugin
this specification names the services, intents, entities and events it defines, and the plugins it
depends on. It also says where each concern's code lives before the refactor, so the refactor,
done in one sweep (S3, packaging and releases), knows what each owner replaces, and how the new boundaries remove the import cycles
and misfiled modules the code has today.

## What Is Settled and What Is Not

Ruled by the user:

- Core holds only the engine (see "Core"). The CLI, MCP, skills, recipes, repositories, package
  managers and Claude Code are all plugins (2026-10-28).
- The rules for owners below (2026-10-25). Rule 7 (a user-facing operation is written once) was
  restated on 2026-10-28 to be about intents, since an intent is written once and every front end
  calls it.
- Every package is kept, one per concern (2026-10-25).
- Today's `src/lib/vars/` becomes two packages, `sous-plugin-variables` and `sous-plugin-recipe-answers`
  (2026-10-25).
- The one definition of the project root, with no override (2026-10-25).
- Pointer files come from plugins, and each file is written once (2026-10-25).
- Only `sous-plugin-compiler` writes build outputs; it overwrites by default and takes ownership, and
  `compilation.overwriteUntracked: false` opts out (2026-10-29). Before it overwrites or removes a
  file it did not write, or an output edited by hand since it wrote it (its content no longer
  matches the recorded `destHash`), it copies the file to
  `<sousDir>/backups/<YYYY-MM-DD>/<HHMM-SS>/<path relative to the project root>`, one timestamp
  folder per run and `outside-project/<absolute path>` for a file outside the project, and reports
  each backup (2026-11-15).
- One `harness` entity per tool, a `memory-target` entity with an optional `filter()` and
  `format()`, and a `skill-target` entity (2026-10-29).
- What removing a repository deletes is read from the compiler's state file (2026-10-29).

The agents doing the refactor may rename an owner or move a small concern without asking, and record
each change under "Changes". Everything else marked "agent suggestion" waits for a ruling.

## Words Used Here

- **Concern**: one thing sous has to get right, such as "what the lockfile says" or "how a `${var}`
  is replaced".
- **Owner**: the one service, intent or entity kind that handles a concern. Other code asks the
  owner; it never redoes the work or reads the owner's files itself.
- **Contributor, intent, event, service, entity**: the five kinds of things the engine knows (S1, the engine):
  - a **contributor** changes the config while it is built;
  - an **intent** is a step a user or another plugin asks for, with a typed input and a result;
  - an **event** lets plugins react to anything;
  - a **service** is a shared object that does work;
  - an **entity** is a thing sous knows about, of a kind a plugin defines.
- **Depends on**: a plugin's `dependsOn`, the plugins that must be loaded for it to work.

## Names

Ruled 2026-10-29:

```text
services   <plugin>.<thing>        git.runner   variables.resolver
intents    <plugin>.<verb>         diagrams.render   subscription.add   mcp.serve
events     <intent>.before/.after/.error, or <plugin>.<past tense>     build.after   compiler.wrote
entities   a kind in kebab case    harness   skill-target   memory-target
```

- The first part names the plugin that owns it.
- Custom events use the past tense, so an event is never confused with an intent.
- A name starting with another plugin's prefix is allowed; sous warns once, naming both plugins.

In the tables below, a plugin's prefix is its package name without `plugin-` (`compiler.state` is
owned by `sous-plugin-compiler`). A few intents keep the name users already type, such as `build` and
`subscription.add`.

## Rules for Owners

Accepted by the user (2026-10-25). Rules 1 to 3 (how owners are registered, typed and defined) and
rule 7 (one intent per operation) were later restated for the engine:

1. **Owners are registered through the engine.** A service is registered with `sous.services.add`
   and a lifetime (`singleton`, `config` or `factory`; see S1, the engine); `core` may build its service registry on
   Inversify. An intent is registered with `sous.intents.add`, and an entity kind with
   `sous.entities.define`.
2. **Each plugin declares its own types.** A plugin adds its services, intents, events and entity
   kinds to the empty interfaces in `@sous-io/sous-plugin-api`, in its own package's `types` entry. A
   plugin that uses them imports those types only, and lists the owner in `dependsOn`. This is what
   lets `sous-plugin-compiler` use a namespace resolver that `sous-plugin-recipes` implements, without either
   importing the other's code.
3. **The plugin that owns a concept defines its entity kind.** Any plugin may add entities of that
   kind; contributors read them through the config builder (S1, the engine).
4. **A sub-concern lives in its parent's package**, unless another package uses it on its own. Then
   it moves down to a package both can depend on.
5. **No plugin depends on a tool-specific or host-specific plugin** (G8, works without any one
   agent tool). A fact about Claude Code,
   GitHub, GitLab, npm, pnpm or Yarn lives only in that plugin, reached through an entity.
6. **Services never print, prompt, exit or read `process.env` or `process.cwd()` directly.** They
   report through a `Reporter`, ask through a `Prompter`, read the environment through `ctx.env`
   and the project through `ctx.project`.
7. **A user-facing operation is written once, as an intent.** `sous-plugin-cli` generates its commands
   and flags from each intent's input schema, and `sous-plugin-mcp` its tools, so neither holds the
   operation itself.

```ts
// sous-plugin-recipes: registers its owners through the engine
export default definePlugin({
    name: "@sous-io/sous-plugin-recipes",
    dependsOn: {
        "@sous-io/sous-plugin-config-files": "^1.0.0",
        "@sous-io/sous-plugin-refs": "^1.0.0",
    },

    register(sous) {
        sous.services.add("recipes.lock", (config) => new LockService(config), { lifetime: "config" });

        // Implements a service type sous-plugin-compiler declares; neither imports the other's code.
        sous.services.add("compiler.namespace-resolver", (config) => new LockedNamespaceResolver(config), {
            lifetime: "config",
        });

        sous.entities.define("repository-host", repositoryHostSchema);

        sous.intents.add({
            intent: "subscription.add",
            summary: "Subscribe the project to a recipe",
            input: z.object({ ref: z.string() }),
            handle: async (input, ctx) => { /* ... */ },
        });
    },
});
```

## Packages

Four packages are not plugins. Every other package is a built-in plugin, private and bundled into
`@sous-io/sous` (S3, packaging and releases). Agent suggestions are marked.

| Package | Holds |
| --- | --- |
| `sous-lib-core` | the engine (see "Core") |
| `sous-lib-documents` | surgical editing of JSON, JSONC and YAML documents, keeping comments, key order and formatting (see "The Document-Editing Package" in S2, config building); the config builder is built on it, and plugins reach it through the `documents.editor` service |
| `sous-plugin-api` | `definePlugin`, the empty `SousServices`, `SousIntents`, `SousEvents` and `SousEntities` interfaces, the `Reporter` and `Prompter` interfaces, the error classes |
| `sous` | the published package: the bin, the hand-off to a project's own sous, finding the project, the list of built-in plugins, the bundle |
| `sous-plugin-host` (agent decision, which the user may overrule) | the machine sous runs on: running processes, HTTP, globs and paths, sous home, sous's own self-describing directories, the sous block in `.gitignore`, package identity |
| `sous-plugin-git` | the one git runner |
| `sous-plugin-refs` | parsing and resolving refs, picking among matches, `#` names, repository locations and identity |
| `sous-plugin-formats` | one parser per on-disk format, where a repository's manifest and published data are, release tag names and the `Sous-Hash` line of a tag message, and the recipe content hash |
| `sous-plugin-variables` | `${var}` substitution, `_vars` resolution, auto-variables (`projectRoot` among them), variable names, which values are secret |
| `sous-plugin-liquid` | building a configured LiquidJS engine, and the Liquid tags and filters plugins add |
| `sous-plugin-expressions` | config expressions (S5, config expressions) and the expression languages plugins add |
| `sous-plugin-config-files` | `sous.config.*` as a contributor, setting one value from the command line, the `.env` files |
| `sous-plugin-confd` | the `conf.d` files, one contributor per file, and surgical edits to the managed `conf.d/5xx` files |
| `sous-plugin-recipes` | repositories, trust, subscriptions, the version settings in effect for each recipe (`recipes.versions`) and the `setting` entities for them, the lockfile, the store, the index cache, freshness, links and checkouts, the core recipe, the catalog, downloading during config building, recipe config layers, loading plugins recipes ship |
| `sous-plugin-settings` | `sous set`, `sous get` and `sous unset`, and the `setting` entity through which plugins offer settings to them |
| `sous-plugin-recipe-answers` | recipe variable definitions, the answer ladder, asking for answers, answer files, variable mappings |
| `sous-plugin-compiler` | compiling templates, includes, aliases, compilation settings, the built-in tags and filters, the state file, writing every build output, pruning |
| `sous-plugin-build` | the `build`, `prune` and `clear` intents, preparing for a build, watch mode, the PID file, the runtime context file |
| `sous-plugin-skills` | skills: where they come from, the `skill-target` entity, the compilation targets for them |
| `sous-plugin-memories` | memories: selecting them, the `memory-target` entity, the compilation targets for them, the `#memories` name |
| `sous-plugin-handlers` | handlers: the `handler` entity, `recipes.handlers`, the helpers a handler receives, `handlers.system`, the intents that run each purpose, when `migrate`, `uninstall` and `check` on subscribing run (S13) |
| `sous-plugin-harnesses` | the `harness` entity, launching a harness, headless runs, the `tools` settings |
| `sous-plugin-authoring` | releasing, submitting and contributing to recipe repositories, scaffolding one |
| `sous-plugin-init` | setting a project up for sous (`sous init`): importing its existing agent files, scaffolding its `.sous/` |
| `sous-plugin-update` | updating sous itself, installing plugins a recipe requires, the `package-manager` entity, scanning for installed plugins |
| `sous-plugin-inspect` (agent decision, which the user may overrule) | showing the engine's state: `config show`, `config get`, `plugins show`, timings |
| `sous-plugin-cli` | the CLI front end: commands generated from intents, terminal output and prompts, error messages and exit codes |
| `sous-plugin-mcp` | the `sous mcp` front end: tools generated from intents, MCP logging and elicitation |
| `sous-plugin-npm`, `sous-plugin-pnpm`, `sous-plugin-yarn`, `sous-plugin-bun` | a `package-manager` entity each |
| `sous-plugin-github`, `sous-plugin-gitlab`, `sous-plugin-local` | a `repository-host` entity each |
| `sous-plugin-claude-code` | everything sous knows about Claude Code: its `harness`, `skill-target` and `memory-target` entities |
| `sous-plugin-codex` | everything sous knows about Codex: its `harness`, `skill-target` and `memory-target` entities, added only while a project turns Codex on (S16) |

Every other agent tool is a separately installed plugin. A web front end, such as the
one `sous serve` would start, is a plugin of the same shape as `sous-plugin-mcp` (see "Front ends" in S1, the engine).

`sous-plugin-claude-code` is the Sous plugin that teaches sous about Claude Code. It is not the
Sous-provided Claude Code plugin that S3 (packaging and releases) describes, which is a Claude Code plugin that defers to the
installed `sous`.

## Dependency Direction

Plugins reach each other only through the engine, by name; at compile time they import each other's
types only. What orders them is `dependsOn`, which sous checks at load (S1, the engine). The `dependsOn` graph
has no cycles: a plugin depends only on plugins on lower rows (agent suggestion):

```text
top      sous-plugin-claude-code   sous-plugin-codex   sous-plugin-github  sous-plugin-gitlab  sous-plugin-local   sous-plugin-npm  sous-plugin-pnpm  sous-plugin-yarn  sous-plugin-bun
           │
         sous-plugin-cli   sous-plugin-mcp   sous-plugin-inspect   sous-plugin-settings   (depend on nothing: they use intents and entities by name)
           │
         sous-plugin-authoring                                  (runs init after scaffolding a repository)
           │
         sous-plugin-init   sous-plugin-harnesses
           │
         sous-plugin-build   sous-plugin-update
           │
         sous-plugin-skills   sous-plugin-memories
           │
         sous-plugin-compiler   sous-plugin-recipe-answers
           │
         sous-plugin-recipes
           │
         sous-plugin-config-files   sous-plugin-confd
           │
         sous-plugin-expressions   sous-plugin-formats
           │
         sous-plugin-liquid   sous-plugin-variables   sous-plugin-refs   sous-plugin-git
           │
         sous-plugin-host
           │
         sous-plugin-api   sous-lib-core   sous   (not plugins; every plugin uses sous-plugin-api's types)
           │
         sous-lib-documents         (not a plugin; the engine's config builder is built on it)
```

| Plugin | Depends on |
| --- | --- |
| `sous-plugin-host` | nothing |
| `sous-plugin-git`, `sous-plugin-refs`, `sous-plugin-variables`, `sous-plugin-liquid` | `sous-plugin-host` |
| `sous-plugin-formats` | `sous-plugin-refs` |
| `sous-plugin-expressions` | `sous-plugin-liquid`, `sous-plugin-variables` |
| `sous-plugin-config-files` | `sous-plugin-expressions`, `sous-plugin-variables`, `sous-plugin-host` |
| `sous-plugin-confd` | `sous-plugin-expressions`, `sous-plugin-variables`, `sous-plugin-host` |
| `sous-plugin-recipes` | `sous-plugin-confd`, `sous-plugin-formats`, `sous-plugin-refs`, `sous-plugin-variables`, `sous-plugin-git` |
| `sous-plugin-recipe-answers` | `sous-plugin-recipes`, `sous-plugin-confd`, `sous-plugin-formats`, `sous-plugin-refs`, `sous-plugin-variables` |
| `sous-plugin-compiler` | `sous-plugin-liquid`, `sous-plugin-refs`, `sous-plugin-variables`, `sous-plugin-host` |
| `sous-plugin-skills` | `sous-plugin-compiler`, `sous-plugin-recipes` |
| `sous-plugin-memories` | `sous-plugin-compiler`, `sous-plugin-recipes`, `sous-plugin-refs` |
| `sous-plugin-handlers` | `sous-plugin-host`, `sous-plugin-recipes` |
| `sous-plugin-build` | `sous-plugin-compiler`, `sous-plugin-recipes`, `sous-plugin-recipe-answers`, `sous-plugin-git` |
| `sous-plugin-harnesses` | `sous-plugin-build`, `sous-plugin-host` |
| `sous-plugin-authoring` | `sous-plugin-recipes`, `sous-plugin-formats`, `sous-plugin-refs`, `sous-plugin-variables`, `sous-plugin-git`, `sous-plugin-init`, `sous-plugin-config-files` |
| `sous-plugin-init` | `sous-plugin-build`, `sous-plugin-config-files`, `sous-plugin-formats`, `sous-plugin-host`, `sous-plugin-update` |
| `sous-plugin-update` | `sous-plugin-host` |
| `sous-plugin-cli`, `sous-plugin-mcp`, `sous-plugin-inspect`, `sous-plugin-settings` | nothing |
| `sous-plugin-npm`, `sous-plugin-pnpm`, `sous-plugin-yarn`, `sous-plugin-bun` | `sous-plugin-update` |
| `sous-plugin-github`, `sous-plugin-gitlab`, `sous-plugin-local` | `sous-plugin-recipes` |
| `sous-plugin-claude-code` | `sous-plugin-skills`, `sous-plugin-memories`, `sous-plugin-harnesses` |
| `sous-plugin-codex` | `sous-plugin-skills`, `sous-plugin-memories`, `sous-plugin-harnesses`, `sous-plugin-host` |

Reading the diagram:

- `sous-plugin-compiler` does not depend on `sous-plugin-recipes`, `sous-plugin-recipe-answers` or
  `sous-plugin-config-files`. It compiles whatever compilation targets the config holds, with a scope and
  a namespace resolver, so a front end can render with it alone (G7, any combination of sous's parts
  inside the monorepo).
- `sous-plugin-config-files` does not depend on the features above it. They change the config through
  their own contributors, and add their keys as `config-key` entities.
- `sous-plugin-refs` depends on nothing but `sous-plugin-host`.
- `sous-plugin-recipe-answers` depends on `sous-plugin-recipes`, never the other way.
- `sous-plugin-skills` and `sous-plugin-memories` only add compilation targets; they write nothing.
- `sous-plugin-claude-code` and `sous-plugin-codex` sit on top: nothing depends on them (G8, works without any one agent tool).

A test in the workspace checks `dependsOn` against the type imports on every run, so an undeclared
dependency fails the build (G5, obvious, enforceable boundaries).

## The Concerns

Grouped by package. Each table names the owner of each concern and its kind (service, intent,
entity kind, or a contributor). Intents shown are examples of the full set, which follows from
today's commands.

### The engine: `sous-lib-core`

Ruled 2026-10-28: core holds only the engine. The details of each part are in S1 (the engine).

| Concern | Owner |
| --- | --- |
| Loading plugins, as part of the config-building loop; `dependsOn` checks | the plugin loader |
| Building the config: contributors, the builder, patches, re-running only what changed, "what if" builds | the config builder |
| Checking the built config against every `config-key` entity (core defines the `config-key` kind, since it runs the check; agent decision, which the user may overrule) | the config builder |
| Running chains: series by default, parallel when declared, background intents | the chain scheduler |
| Events: `on`, `once`, `off`, `emit`, wildcards, regular expressions, priorities | the event bus |
| Services: lifetimes, wrapping, replacing, and `services.replace` | the service registry |
| Entities: defining kinds, adding entries, reads through the builder | the entity registry |
| Finding loops, and the time budgets (L5, everything is timed) | the engine's monitors |
| What each plugin registered, wrapped or replaced, for `plugins show` | the ledger |
| The project and the environment, handed to every `ctx` | `ctx.project`, `ctx.env` |

When two plugins replace the same service, sous stops with an error unless the config picks one
(ruled 2026-10-28):

```text
Error: two plugins replace "git.runner": sous-plugin-fast-git and sous-plugin-git-lfs.
  Choose one in the config:  services.replace."git.runner": "sous-plugin-fast-git"
```

The user's warning about that escape hatch: picking one "will likely have unintended side-effects",
so sous warns on every run that the other plugin may not work as expected.

### The published package: `sous`

| Concern | Owner | Kind |
| --- | --- | --- |
| Handing off to the project's own installed sous | `ProjectInstallHandoff` | runs in the bin, before the engine starts |
| Finding the project's config file, and the project root | `ProjectLocator` | runs in the bin; the result becomes `ctx.project` |
| The list of built-in plugins | the bin | |

The project root has one definition (ruled 2026-10-25): **the directory that holds the `.sous/`
directory the config file was found in.** When `--config` names a file outside any `.sous/`, the
root is the parent of the directory holding that file, as `sousDir` is defined today.

- A project cannot set its root anywhere else.
- `ctx.project` carries `root`, `sousDir`, `configPath` and `confDir`.
- `sous-plugin-variables` publishes the root as the auto-variable `projectRoot`, so a config no longer
  writes `projectRoot: "${sousDir}/.."` by hand, and every existing `${projectRoot}` keeps working.
- Setting `projectRoot` in any `_vars` is an error saying that sous sets it.

### `sous-plugin-api`

| Concern | Owner |
| --- | --- |
| Declaring a plugin | `definePlugin` |
| The interfaces plugins add their types to | `SousServices`, `SousIntents`, `SousEvents`, `SousEntities` |
| Reporting every message, as a level and a style (L3, services never print, prompt or exit) | `BaseReporter`, and the `Reporter` type derived from it |
| Asking a question (L3, services never print, prompt or exit; L4, every prompt has a flag) | the `Prompter` interface |
| The error classes every plugin throws | `SousError`, `ConfigError`, `NonInteractiveError` |
| Reading a yes-or-no value from text (a flag's value, an answer, an environment variable) | `indicatesEnabled`, with `BOOLEAN_SPELLINGS` for messages |
| Whether sous runs in continuous integration (`CI` set, not empty, not a "no" spelling): no prompts, and no always-pull moves | `inContinuousIntegration` |

```ts
// Every reporting method is defined once, in BaseReporter; Reporter is its public members.
export abstract class BaseReporter {
    log(level: LogLevel, message: string, details?: ReportDetails, style?: ReportEntryStyle): void;
    info(message: string, details?: ReportDetails, style?: ReportEntryStyle): void;   // one per level
    operationStart(operationName: string, level?: LogLevel): void;                     // one or more per style
    protected abstract write(level: LogLevel, message: string, details: ReportDetails | undefined, style: ReportEntryStyle): void;
}

export type Reporter = { [K in keyof BaseReporter]: BaseReporter[K] };

export interface Prompter {
    // Each question names the flag or argument that answers it without a prompt (L4: every prompt has a flag).
    // A prompter that cannot ask throws NonInteractiveError naming that flag.
    askValue(question: ValueQuestion): Promise<string>;
    askChoice<T>(question: ChoiceQuestion<T>): Promise<T>;
    confirm(question: ConfirmQuestion): Promise<boolean>;
}
```

A front end hands its own `Reporter` and `Prompter` over with each chain it submits (S1, the engine).

### The machine: `sous-plugin-host`

Agent suggestion: these small services have one shared reason to exist, the machine sous runs on,
so they share one plugin rather than one each.

| Concern | Owner | Kind |
| --- | --- | --- |
| Running a subprocess, timed | `host.processes` | service, singleton |
| HTTP requests, timed | `host.http` | service, singleton |
| Globs and paths: matching, the static base of a pattern, bytewise order, "is this path inside that one" | `host.globs` | service, singleton |
| Sous home: where machine-wide data lives (`SOUS_HOME`, the store, global repos, global links) | `host.sous-home` | service, singleton |
| Creating the self-describing directories sous makes | `host.directories` | service, singleton |
| The names of the pointer files written into those directories | `pointer-file` | entity kind |
| The sous-managed block in a `.gitignore` file | `host.gitignore` | service, singleton |
| Package identity: where the installed sous is, and its version | `host.package` | service, singleton |

Pointer files (ruled 2026-10-25): in each directory it creates, `host.directories` writes only a
`README.md` of its own. Every pointer file (a one-line file such as `CLAUDE.md` or `AGENTS.md` that
tells an agent to read the README) comes from a `pointer-file` entity another plugin adds. Several
plugins may name the same file; sous writes each file once. A file that already exists is never
overwritten.

Agent decision, which the user may overrule: `sous-plugin-memories` adds a `pointer-file` entity for every `memory-target` whose
harness reads it in any directory, so a harness plugin declares its memory file once:

```ts
// sous-plugin-memories, in its config contributor
for (const target of config.entities("memory-target")) {
    if (target.readIn === "any-directory") {
        config.addEntity("pointer-file", { id: target.id, fileName: target.fileName });
    }
}

// With sous-plugin-claude-code (CLAUDE.md, read in any directory), host.directories writes
// README.md and CLAUDE.md, each once. sous-plugin-codex's AGENTS.override.md is read at the
// project root only, so it makes no pointer file.
```

### Shared building blocks

| Concern | Owner | Package | Kind |
| --- | --- | --- | --- |
| Running git, one runner for every caller, including every command that reaches a remote as a clone does (`download`) | `git.runner` | `sous-plugin-git` | service, singleton |
| Parsing a written ref into every reading it could have | `refs.parser` | `sous-plugin-refs` | service; readings come from `ref-splitter` entities |
| Which readings count in each place a ref is written | `refs.resolver` | `sous-plugin-refs` | service; uses `ref-pruner` and `ref-lookup` entities |
| Settling which of several matches a run proceeds with | `refs.picker` | `sous-plugin-refs` | service; asks through the chain's `Prompter` |
| `#` names (`#project`, `#memories`) and what each stands for | `hash-name` | `sous-plugin-refs` | entity kind |
| Repository locations (`github://...`) and canonical identity | `refs.locations` | `sous-plugin-refs` | service; reads `repository-host` entities |
| One parser per on-disk format: lockfile, recipe manifest, repo manifest (which also writes one whole), namespace manifest, index file, links map, store entry, variable definition | `formats.<name>` | `sous-plugin-formats` | service each, singleton |
| Reading a manifest file from disk | `formats.manifests` | `sous-plugin-formats` | service, singleton |
| Where a repository's manifest is (the root, then `.sous/`), every path a client tries for it in order (`candidates()`), and where its published data is (embedded, a file, tags, or nothing yet), on disk or in another tree through a file probe | `formats.repo-location` | `sous-plugin-formats` | service, singleton |
| Release tag names (`namespace/recipe@version`) and the `Sous-Hash: sha256-...` line of an annotated tag's message | `formats.tags` | `sous-plugin-formats` | service, singleton |
| The content hash a release writes and the store checks | `formats.recipe-hash` | `sous-plugin-formats` | service, singleton |
| `${var}` substitution, the `_vars` loop, the four scope levels, auto-variables | `variables.resolver` | `sous-plugin-variables` | service, config |
| Extra sources of variables, such as recipe answers | `variable-source` | `sous-plugin-variables` | entity kind |
| Variable names and their spellings (`bareName`) | `variables.names` | `sous-plugin-variables` | service, singleton |
| Which values are secret, and hiding them | `variables.secrets` | `sous-plugin-variables` | service, config |
| Building a LiquidJS engine with every tag and filter | `liquid.engine` | `sous-plugin-liquid` | service, factory |
| Liquid tags and filters plugins add | `liquid-tag`, `liquid-filter` | `sous-plugin-liquid` | entity kinds |
| Which expression languages exist, Liquid first (S5, config expressions) | `expression-language` | `sous-plugin-expressions` | entity kind |
| Evaluating config expressions inside each layer, before it merges (S2, config building; S5, config expressions) | `expressions.evaluator` | `sous-plugin-expressions` | service, used by the config-file contributors |

`variables.resolver` is used by the config files (S2, config building) and by the compiler (per-target and per-output
scopes), so it lives below both. `sous-plugin-recipe-answers` adds the recipe answers as a
`variable-source` entity, so config expressions can read answers (see "Recipe answers" in S2, config building) without
`sous-plugin-variables` knowing recipes exist.

Ruled 2026-10-29: config expressions can use every `liquid-filter` entity plugins add. S5 (config
expressions), "Expression Languages", says how a filter that is not loaded yet is handled.

### Config files: `sous-plugin-config-files` and `sous-plugin-confd`

| Concern | Owner | Plugin | Kind |
| --- | --- | --- | --- |
| Finding `sous.config.*` | `config-files.main` | `sous-plugin-config-files` | contributor |
| Reading one config file (`.json`, `.jsonc`, `.yaml` parsed; `.js`, `.ts` imported) | `config-files.loader` | `sous-plugin-config-files` | service, singleton |
| Setting one value from the command line | `config.set` | `sous-plugin-config-files` | intent |
| Reading and writing `.sous/.env` and `.sous/.env.local` | `config-files.env` | `sous-plugin-config-files` | service, singleton; adds to `ctx.env` |
| Finding the `conf.d` files, one contributor per file (`confd/<file name>`) | `confd.files` | `sous-plugin-confd` | contributor per file |
| Reading patch files (`.patch.json`, `.patch.jsonl`) as contributors, in `conf.d` and beside `sous.config.*` (see "Patch files" in S2, config building) | `confd.files`, `config-files.main` | `sous-plugin-confd`, `sous-plugin-config-files` | contributor per file |
| Surgical edits to the managed `conf.d/5xx` files (S2, config building) | `confd.managed` | `sous-plugin-confd` | service, config |

The `sous.config.*` contributor and each `conf.d` contributor apply their file as one merge at the
root, so each monitors the whole config automatically; any change in a pass re-runs them. Their
apply orders put their patches after every plugin's: `sous.config.*` at 89900, each `conf.d` file at
90000 plus the number its name starts with (90500 without one), so the files keep today's order (see "Order and stages" in S2, config building). `sous-plugin-confd` uses `sous-plugin-config-files`' loader to read each
file.

### Recipes: `sous-plugin-recipes`

The name is an agent decision, which the user may overrule; the concern is everything about getting recipes into a project.

| Concern | Owner | Kind |
| --- | --- | --- |
| Hosts of recipe repositories, each with its read strategies, token sources (S4, private GitLab and switched-off subscriptions) and tags source (`tags`: listing a repository's tags and fetching what a reader asks for at them, shared through `sous-lib-repository-hosts`) | `repository-host` | entity kind |
| Adding and removing repositories (`conf.d/500`) | `repo.add`, `repo.remove` | intents |
| Trust: which repositories the project accepts recipes from; nothing inside an untrusted repository runs | `recipes.trust` | service, config; `repo.trust` intent |
| Subscriptions (`conf.d/510`) | `subscription.add`, `.remove`, `.enable`, `.disable`, `.list` | intents |
| Which recipes are active on this machine: reached from the subscriptions in force (S4, private GitLab and switched-off subscriptions) | `recipes.active` | service, config |
| Each active recipe's manifest added to the config (law L8): `contents` groups to the `recipes.contents` key, `edits` to `editor.edits`, expressions evaluated (S12) | `recipes.manifests` | contributor |
| The kinds of content a manifest may publish; `skills`, `memories`, `prompts`, `config` registered here, others by plugins; an unregistered kind is an error once the config is built | `content-kind` | entity kind |
| Which files a recipe publishes: a reader of the `recipes.contents` key, each file with the base of the include pattern that matched it; plugins that consume a content kind (skills, memories) ask here and never read a manifest themselves | `recipes.contents` | service, singleton |
| Resolving subscriptions to versions, and keeping only what is reachable | `recipes.resolver` | service, config |
| The version settings in effect for any recipe (always-pull, range, prerelease) and where each came from: the recipe's own subscription or `versions` entry, its namespace's, a recipe that brings it in and always pulls (always-pull only), its repository's; read by the build, the resolver, `sous get` and the list commands | `recipes.versions` | service, config |
| The settings `always-pull`, `range`, `prerelease` and `enabled`, written to `conf.d/500`, `510` or `530` | `setting` entities | entities of `sous-plugin-settings`'s kind |
| The lockfile | `recipes.lock` | service, config; `lock.rebuild` intent |
| Downloading what subscribed recipes need, during config building, cached | `recipes.fetch` | contributor |
| The project's own recipes, read from its working tree on every build as active recipes of the reserved repository `project`; the project's `sous.repo.yaml` and `sous.namespace.yaml` files added to the config as `recipes.repository` and `recipes.namespaces` (law L8) | `recipes.project` | contributor, before `recipes.fetch` |
| Expanding recipe paths (folders or globs) into recipe folders, and working out a recipe's namespace when its manifest names none, in any tree it is handed (a working tree, or a commit in the git object store); used for the project's own recipes, linked checkouts, and a repository's `recipes` list wherever `recipes.published` reads one | `recipes.finder` | service, singleton |
| The machine-wide recipe store | `recipes.store` | service, singleton |
| Cached repository indexes (each with the file it was read from), reading what a repository publishes (`sous.repo.yaml` first, then the embedded index, the index file, or the index built from the tags, kept in the tag cache), when to look upstream, reading an index upstream without caching it, making sure a pinned recipe version is in the store, and the dry-run mode (for code running inside an intent run with `dryRun: true`, found through `sous.intents.running()`, or in the config built before an intent the command line plans as one: indexes read upstream are kept in memory, downloads go to a temporary directory instead of the store, nothing under the sous home is written; a run beside it writes as usual) | `recipes.index-cache` | service, singleton |
| The built-in repositories `sous` and `the-pantry` and the `core` subscription (S2, "The built-in entries"), the core recipe that ships in the package, and seeding it | `recipes.core` | contributor |
| Moving a project off `sous-recipes`, which is no longer built in (S11), and reading a lockfile the move has not rewritten yet as before | `recipes/move-off-sous-recipes` | migration; its table of moved repositories is also read by `recipes.fetch` and `recipes.lock` |
| Recipe config layers, filtered to the keys a recipe may set | `recipes.config-layers` | contributor |
| Loading the plugins recipes ship (one bundled file each; types copied to `.sous/types/`) | `recipes.plugins` | contributor |
| Links: the project and machine-wide links maps; editable checkouts | `repo.link`, `repo.unlink` | intents; `recipes.links` service |
| How one recipe brings in another (`depends`, `subscribes`) | `recipes.declarations` | service, singleton |
| The facts a repository publishes about each version (its dependencies with their ranges, its declared lists, its settled recommendations, its variables), the replacements of retired recipes, settling dependencies written several ways, reading a repository from one tree (a working tree, or a commit in the git object store), and reading what a repository publishes at a location (`readIndex`, manifest first) | `recipes.published` | service, config; `sous repo release` and every client reading a repository use it |
| Recommendations (`recommends`): reading them from manifests and the index, offering them on `subscription.add` and `recipe.update`, the `--accept-recommendations` and `--decline-recommendations` switches, and recording declines | `subscription.add`, `recipe.update` | intents |
| The `~` sigil: which directory an include of a pinned recipe means | `compiler.namespace-resolver` | service, config; type declared by `sous-plugin-compiler` |
| Index and lockfile lookups for refs | `ref-lookup` entities | entities |
| Browsing namespaces and recipes | `catalog.list`, `catalog.show` | intents |
| Planning an update of pinned versions | `recipe.update` | intent |
| The config keys `repos`, `subscriptions`, `versions`, `declinedRecommendations`, `store`, `projectRecipes`, `recipes.repository`, `recipes.namespaces` | `config-key` entities | entities |

Removing a repository reports what it deletes from the compiler's state file (ruled 2026-10-29):

```ts
// sous-plugin-recipes, in its "repo.remove" intent
const files = ctx.services.get("compiler.state").filesFrom({ repository: input.repository });

ctx.reporter.warn(`Removing ${input.repository} deletes ${files.length} built files.`);
```

### Recipe answers: `sous-plugin-recipe-answers`

| Concern | Owner | Kind |
| --- | --- | --- |
| Which variables the active recipes define | `recipe-answers.definitions` | service, config |
| The answer ladder: where an answer comes from, in order | `recipe-answers.ladder` | service, config |
| The answers a build uses, per recipe | `recipe-answers.answers` | service, config; adds a `variable-source` entity |
| Asking for missing answers | `vars.ask` | intent; asks through the chain's `Prompter` |
| Answers given up front, by file or flag (L4, every prompt has a flag) | `recipe-answers.preanswers` | service, factory |
| Variable mapping records (`conf.d/520`) | `vars.map` | intent; `recipe-answers.mappings` service |
| Checking an answer against its definition, with a time-limited regex | `recipe-answers.validator` | service, singleton |
| Ref lookups over variables | `ref-lookup` entities | entities |

### Compiler: `sous-plugin-compiler`

Ruled 2026-10-29: among the built-in plugins, only the compiler writes build outputs. Other plugins
add compilation targets to the config. Changed 2026-11-18: the compiler writes the files Sous owns;
the editor (below) edits files Sous does not own. See "Changes".

| Concern | Owner | Kind |
| --- | --- | --- |
| Compiling every target's templates into outputs | `compiler.compile` | intent, internal |
| Listing every file a build writes (`compilation.files`), the one place a target's `entryGlob` is matched against the disk | `compiler.files` | contributor, config stage 1 |
| Variables by output path (`compilation.varOverrides`), set on the listed files | `compiler.var-overrides` | contributor, config stage 1 |
| Include resolution: include lines and `{% render %}` paths, `@`, `~` and `#` | `compiler.includes` | service, config |
| Aliases | `compiler.aliases` | service, config |
| Compilation settings: targets, entry globs, `content` targets, outputs, runtime context | the `compilation` config key | `config-key` entity |
| The built-in tags (`showVars`, `exportScalarVarsJs`, `getFiles`, `listFiles`) and filter (`bulletList`) | `liquid-tag`, `liquid-filter` entities | entities |
| The state file: every file sous wrote, and which recipe it came from | `compiler.state` | service, config |
| Writing outputs: overwrite and take ownership, unless `compilation.overwriteUntracked` is `false`; back up content sous did not produce before overwriting or removing it | `compiler.writer` | service, config |
| Pruning outputs no target produces any more | `compiler.prune` | intent, internal |
| The namespace resolver the `~` sigil uses | `compiler.namespace-resolver` | service type, implemented by `sous-plugin-recipes` |
| Announcing what a compile wrote | `compiler.wrote` | event |

A compilation target may give its source as `content`, a template string, instead of `entryGlob` or
`entryPoint`. Such a target needs an `id`, which names the source in errors (ruled 2026-10-29).

```jsonc
// What `sous config show compilation.targets` prints for a target sous-plugin-memories added
{
    "id": "memories/claude-code",
    "content": "@/home/luke/.sous/cache/.../workflow/github-projects/memories/board.md\n\n@...",
    "outputs": [{ "destinationFile": "/home/luke/code/acme/CLAUDE.md" }]
}
```

The project's own targets win. When a target from the project's config writes a file that a plugin's
target or a recipe's target would also write, the other target's output for that file is dropped,
so two targets never write one file in turn. A plugin's target yields silently, because yielding is
what it is for: a project that builds its own `CLAUDE.md` replaces the Claude Code memory target's.
A recipe's output yields with a warning, so a project skill that shadows a recipe skill of the same
name is never silent ([ADR 0024](../../adrs/0024-init-imports-agent-files.md)).

```text
/home/luke/code/acme/.claude/skills/review/SKILL.md is written by this project's own target, so the copy from the recipe workflow/review is not written.
```

### The editor: `sous-plugin-editor`

Edits to files Sous does not own: surgical, recorded, undone when no longer declared, and checked by
assertions (S9, the editor).

| Concern | Owner | Kind |
| --- | --- | --- |
| The master list of edits and where the history is kept | the `editor` config key (`editor.edits`) | `config-key` entity |
| Applying the list, undoing what is no longer declared, the assertions | `editor.apply` | intent, internal; run by `build` after the compiler |
| Editing one file directly | `editor` | service, config |
| The record of applied edits | `.sous/sous.edits.json` | file, git-ignored |
Every output file is its own entry in the config (law L8, goal G10). The `compiler.files` contributor
runs in config stage 1, after stage 0 has added every target, matches each target's `entryGlob`
against the disk, and sets `compilation.files`: one entry per output of each source, with its source
and its destination from before any transform. The compiler compiles those entries and never matches a
glob itself. The targets stay in the config as written. What listing found wrong (a variable no one
sets, a glob that matches nothing) is kept under `compilation.listing` and reported when a build runs,
not on every command. A target a later stage adds has no entries, and the build reports it as never
listed.

```jsonc
// sous config get compilation.files (excerpt)
[
    {
        "target": "projectSkills",
        "targetIndex": 0,
        "source": "/home/luke/code/acme/.sous/skills/review/SKILL.tpl.md",
        "output": 0,
        "destination": "/home/luke/code/acme/.claude/skills/review/SKILL.md",
        "_vars": { "tool": "claude" }
    }
]
```

The `compiler.var-overrides` contributor then applies `compilation.varOverrides`: each rule's `match`
and `exclude` (one entry or a list; a glob, or a regular expression written between two slashes, as
`recipes.memories.first` takes them) is matched against each entry's destination, and the matching
rules' `_vars` are set on the entry, a later rule winning for a name both set. The compiler lays an
entry's `_vars` over the output's own scope, so a rule wins over the output's `_vars`. Matching a glob
or a regular expression list is one implementation, in `sous-plugin-host` (`compilePatternList`), used here
and by `sous-plugin-memories`.

While a template renders, it reads `sousOutputPath` and `sousOutputDir` (the output's destination and
its directory, from before any transform; a file included into the output sees the same),
`host.platform`, and `harness.id` (the output's `harness`, or `""`). An output's `_if` is removed in
favor of config expressions. A file that is not a template and includes nothing is copied byte for
byte, and an executable source gives an executable output, templated or not.

### Build: `sous-plugin-build`

| Concern | Owner | Kind |
| --- | --- | --- |
| The one build path, used by `build`, `compile`, `launch`, `init` and every front end | `build` | intent |
| Compiling without recipes (`sous compile`) | `compile` | intent |
| Preparing for a build: seed core, lock new subscriptions, restore, check upstream (every index first with `--latest`; no always-pull move in CI) | `build.prepare` | intent, internal |
| Prune and clear | `prune`, `clear` | intents |
| Watch mode | `build.watch` | intent, background; submits a `build` chain for each change |
| The watch settings | the `watch` config key | `config-key` entity |
| The PID file | `build.pid` | service, singleton |
| The runtime context file (git branch, task file) | `build.runtime-context` | service, config |

### Skills: `sous-plugin-skills`

| Concern | Owner | Kind |
| --- | --- | --- |
| Places a harness reads skills from | `skill-target` | entity kind |
| Where skills come from: active recipes, and the user's own | `skills.sources` | service, config |
| Turning skill targets into compilation targets, with each target's optional `transform` | `skills.targets` | contributor |
| The user's own destinations (`recipes.skills.outputs`) | `config-key` entity | entity |

With no `skill-target` and no configured destination, skills go nowhere, and the build says why and
how to fix it. Core has no default destination (ruled 2026-10-25, to serve G8, works
without any one agent tool):

```text
Skipped the skills of 3 recipes: nothing says where skills go.
  Set recipes.skills.outputs in the config, or enable an agent plugin (sous-plugin-claude-code).
```

### Memories: `sous-plugin-memories`

| Concern | Owner | Kind |
| --- | --- | --- |
| Files a harness reads into every session | `memory-target` | entity kind |
| Which memories go where: the active recipes' memories, then the config's selection (`memories.first`, `memories.exclude`) | `memories.selection` | service, config |
| Turning memory targets into compilation targets | `memories.targets` | contributor |
| The `#memories` name | `hash-name` entity | entity |
| Pointer files for memory targets read in any directory (agent decision, which the user may overrule) | `pointer-file` entities | entities |

Ruled 2026-10-29: a memory target has an id, its harness, its file name, where the harness reads it,
an optional `filter(memory, ctx)` and an optional `format(memories, ctx)`. The order is: the active
recipes' memories, the config's selection, the target's `filter()`, then its `format()`. The default
`format()` writes one compiler `@` include line per memory, so the compiler pulls each memory in.
Sous does not report what a filter left out; a plugin that wants the user to know says so itself.

```ts
// sous-plugin-memories, in its config contributor
contribute(config) {
    for (const target of config.entities("memory-target")) {
        const memories = selectMemories(config).filter((m) => target.filter?.(m) ?? true);
        const content = target.format
            ? target.format(memories)
            : memories.map((m) => `@${m.path}`).join("\n\n");

        config.atPath("compilation.targets").appendValue({
            id: `memories/${target.id}`,
            content,
            outputs: [{ destinationFile: "${projectRoot}/" + target.fileName }],
        });
    }
}
```

### Harnesses: `sous-plugin-harnesses`

| Concern | Owner | Kind |
| --- | --- | --- |
| A harness: the program that wraps a model, used interactively, headless, or both | `harness` | entity kind |
| Launching a harness after a build | `launch` | intent |
| Running a harness with no person at the keyboard, and reading its transcript | `harness.run-headless` | intent |
| The `tools` settings, and a `harness` entity for each tool written there with no plugin | the `tools` config key; `harnesses.tools` contributor | entity, contributor |

Ruled 2026-10-29: one `harness` entity per tool, with `launch`, `runHeadless` and `readTranscript`
each optional. Anything that depends on the config, such as a user's launch arguments, is read by
the method when it runs:

```ts
// sous-plugin-claude-code
sous.entities.add("harness", {
    id: "claude-code",
    launch: (args, ctx) => {
        const settings = ctx.config.get("tools.claude-code");

        return spawnInteractive(settings?.command ?? "claude", [...(settings?.args ?? []), ...args], ctx);
    },
    runHeadless: (prompt, ctx) => sdkQuery(prompt, ctx),
    readTranscript: (result) => toTranscript(result),
});
```

A tool written under `tools` in the config launches with no plugin at all (G8, works without any one agent tool).

### Authoring: `sous-plugin-authoring`

| Concern | Owner | Kind |
| --- | --- | --- |
| Releasing a recipe repository: validate, plan, tag, bump, changelog, build the published data and write it where the repository manifest keeps it (embedded, an index file, or nowhere for tags alone), and the files a first release needs (the repository manifest, a first version, a namespace file, a private dependency listed) | `repo.release` | intent; reads the repository and describes each version through `recipes.published` |
| Proposing changes to a recipe repository, checking the published data where the manifest keeps it | `repo.submit` | intent |
| Contributing: link, submit and unlink in one go | `repo.contribute` | intent; runs `repo.link`, `repo.submit`, `repo.unlink` |
| Scaffolding a recipe repository (`sous repo init`), then setting it up as a sous project; or writing a project's `sous.repo.yaml` (`--for-project`) | `repo.init` | intent; runs `init` (not with `--for-project`) |

The CI workflow a scaffold writes comes from the `repository-host` entity (GitHub writes a GitHub
Actions workflow, GitLab its own), so nothing host-specific lives outside the host plugins.

After the scaffold, `repo.init` runs `init` in the same directory, passing its answers through, so a
recipe repository is also a sous project; a directory that already holds a sous config keeps it, and
`init` is not run ([ADR 0024](../../adrs/0024-init-imports-agent-files.md)).

The scaffold never replaces a file that exists unless `--overwrite` is given: a whole file is
skipped and named, and `.gitignore` (and, with `--for-project`, `README.md`) gets a named block
through `sous-lib-documents`' lines editor. The manifest is written with the formats plugin's
`stringifyRepoManifest`, with nothing about where the published data lives, so the first release
embeds it.

### Project setup and updates: `sous-plugin-init`, `sous-plugin-update`

| Concern | Owner | Package | Kind |
| --- | --- | --- | --- |
| Setting a project up: importing its existing agent files, scaffolding its `.sous/`, the first build | `init` | `sous-plugin-init` | intent |
| Writing the setup that gets each new checkout its dependencies and Sous's output: the worktree script, the git hooks, `core.hooksPath`, the after-install package script, the Claude Code settings layer (`sous init hooks`, S14) | `init.hooks` | `sous-plugin-init` | intent; asks `package-manager` which manager owns the project and the script it runs after an install |
| Upgrading sous itself (`sous upgrade`) | `upgrade` | `sous-plugin-update` | intent |
| Installing a plugin a recipe requires (`--install-plugins`) | `plugins.install` | `sous-plugin-update` | intent |
| Package managers: detecting one, listing installed packages, installing, a project's install command and the script run after it | `package-manager` | `sous-plugin-update` | entity kind |
| Scanning installed packages for plugins, when the config asks for it | `update.scan` | `sous-plugin-update` | contributor; adds to the `plugins` key |

### Showing the engine's state: `sous-plugin-inspect`

Agent suggestion: these intents show what the engine built, rather than any one plugin's data, so
they share one plugin.

| Concern | Owner | Kind |
| --- | --- | --- |
| Printing the built config, and each contributor's changes (`--layers`, `--raw`) | `config.show`, `config.get` | intents |
| Every plugin, and what it registered, wrapped or replaced | `plugins.show` | intent |
| Every timing of the last run | `timings.show` | intent |

### Changing and showing settings: `sous-plugin-settings`

The user ruled that settings are changed with one top-level `sous set <setting> <ref> <value>`.
Agent decision, which the user may overrule: the commands know no setting by name; each plugin offers
its settings as `setting` entities, each with what it accepts, how a change is made and where the
value in effect comes from.

| Concern | Owner | Kind |
| --- | --- | --- |
| A setting the commands below can change and show | `setting` | entity kind |
| Changing a setting on the refs named, or on every target (`--all`); the words `default`, `inherit`, `null` and `unset` clear it | `set`, `unset` | intents |
| Showing a setting in effect, and where its value comes from: one setting for some refs, every setting for one ref, or one setting for everything the project holds | `get` | intent |

### Front ends: `sous-plugin-cli`, `sous-plugin-mcp`

| Concern | Owner | Package | Kind |
| --- | --- | --- | --- |
| Turning argv into an intent: the command tree, groups, aliases, flags, `--help`, completion and "did you mean", generated from every intent's declaration, on Node's `util.parseArgs` (S1, the engine) | `cli.commands` | `sous-plugin-cli` | service, config |
| Arguments every command accepts, and command groups' help | `cli-global-argument`, `cli-group` | `sous-plugin-cli` | entity kinds |
| `--debug` and `--log-level <level>` | `cli-global-argument` entities | `sous-plugin-cli` | entities |
| `--yes` and `--skip-failed-migrations` on every command, and running the waiting migrations before it (S11) | `cli-global-argument` entities and a `*.before` listener | `sous-plugin-migrations` | entities, listener |
| Whether a prompt is possible in this run | `cli.interactivity` | `sous-plugin-cli` | service, singleton |
| Terminal output: how each message, payload and result looks (colors, wrapping, tables); results to standard output, everything else to standard error | `TerminalReporter` | `sous-plugin-cli` | a `Reporter` |
| Terminal prompts | `TerminalPrompter` | `sous-plugin-cli` | a `Prompter` |
| Turning an error into a message and an exit code | `cli.errors` | `sous-plugin-cli` | service, singleton |
| `sous --version` | `version` | `sous-plugin-cli` | intent |
| The MCP server: tools generated from every intent's input schema | `mcp.serve` | `sous-plugin-mcp` | intent, background |
| MCP output and questions | `McpReporter`, `ElicitationPrompter` | `sous-plugin-mcp` | a `Reporter` and a `Prompter` |

Every front end can do anything another can, because they all submit the same intents (ruled
2026-10-28). How a result is shown belongs to the plugin that owns it: its intent returns `IntentOutputs` built
from its data (a `Table` for the catalog), and each front end draws them (S1, "What an intent
returns"). The CLI knows no domain.

```ts
// sous-plugin-mcp
sous.intents.add({
    intent: "mcp.serve",
    background: true,
    async handle(input, ctx) {
        const server = new McpServer();

        server.onToolCall((call, client) =>
            ctx.engine.submit(intentFromToolCall(call), {
                reporter: new McpReporter(client),
                prompter: new ElicitationPrompter(client),
            }),
        );

        await server.runUntilClosed();
    },
});
```

The `sous mcp` server answers MCP elicitation with `ElicitationPrompter`, so `sous vars ask` works the
same in a terminal and in an agent session. `sous mcp` is new: nothing like it exists before the
refactor.

### Host and package-manager plugins

| Plugin | Adds |
| --- | --- |
| `sous-plugin-npm` | a `package-manager` entity: detect npm, list installed packages, install |
| `sous-plugin-pnpm` | a `package-manager` entity: the same for pnpm |
| `sous-plugin-yarn` | a `package-manager` entity: the same for Yarn, plus Yarn Plug'n'Play's resolver for plugin lookup |
| `sous-plugin-github` | a `repository-host` entity: reading a repository's files and tags, the token (`GITHUB_TOKEN`, then `gh`), proposing changes, the CI workflow for a scaffold |
| `sous-plugin-gitlab` | a `repository-host` entity: the same for GitLab, with the fixes S4 (private GitLab and switched-off subscriptions) makes to the index address and the token |
| `sous-plugin-local` | a `repository-host` entity: a repository on disk |
| `sous-plugin-claude-code` | a `harness` (`claude`), a `skill-target` (`.claude/skills`) and a `memory-target` (`CLAUDE.md`) |

## Where Each Setting Goes

S2 (config building) leaves open where aliases, tools, compilation and watch settings are resolved once they leave the
config files. Each is a `config-key` entity added by the plugin that uses it, which reads the built
config through `ctx.config`. None of them reads a config file.

| Settings | Owner | Package |
| --- | --- | --- |
| Aliases | `compiler.aliases` | `sous-plugin-compiler` |
| Compilation (targets, outputs, runtime context, `overwriteUntracked`) | the `compilation` key | `sous-plugin-compiler` |
| Tools | the `tools` key | `sous-plugin-harnesses` |
| Watch (poll interval, extra paths) | the `watch` key | `sous-plugin-build` |
| Skill destinations | `recipes.skills.outputs` | `sous-plugin-skills` |
| Memory selection | `recipes.memories` | `sous-plugin-memories` |

## Where Each Concern Lives Before the Refactor

What each owner replaces. Every file named here is removed or emptied by the refactor (L2, one implementation per concern); none of
these code paths survives beside its new owner.

| Concern | Files before the refactor |
| --- | --- |
| Startup, the project-install hand-off | `bin/run.js`, `src/lib/project-install.mjs` |
| Finding the config, the layers and the env files | `src/base-command.ts` (`init`), `src/lib/config-discovery.ts`, `src/lib/env-local.ts` |
| Loading and merging the config | `src/lib/config-kernel.mjs` (a child process), `src/lib/settings.ts` (`loadSettings`, `loadSettingsWithLayers`) |
| The config schema | `src/lib/config-schema.ts` (one strict literal of every key) |
| Built-in config entries, recipe config layers | `src/lib/repos/defaults.ts`, `src/lib/repos/recipe-config-layers.ts` |
| Managed layers | `src/lib/repos/managed-layer.ts` |
| Reading a value by path | `src/lib/config-inspect.ts` |
| Env files | `src/lib/env-local.ts` (reads), `src/lib/env-file.ts` (writes) |
| `${var}` and `_vars` | `src/lib/settings.ts` (`substituteVars`, `substituteVarsStrict`, `findUnresolvedVars`, `normalizeConfigPath`, `resolveScope`, `buildAutoVars`, `resolveEnvScope`, `resolveRootScope`), `src/lib/include-resolver.ts` (a second `substituteVars`), `src/lib/config-kernel.mjs` (a second auto-vars list) |
| Aliases, tools, compilation, watch settings | `src/lib/settings.ts` (`buildBuiltInAliases`, `resolveAliases`, `resolveTools`, `resolveCompilation`, `resolveWatchConfig`) |
| The project root | `_vars.projectRoot` written by hand (and by `src/lib/project-scaffold/templates.ts`), `ProjectHashName` in `src/services/ref-resolver/hash-names.ts`, `projectRootFor` in `src/lib/repos/recipe-targets.ts`, `projectLabel` in `src/base-command.ts`, the `process.cwd()` fallback in `src/commands/launch.ts`, the `process.cwd()` default in `src/lib/state.ts`, the project lookup in `src/lib/self-update/installs.ts` |
| Sous home | `src/lib/sous-home.ts` |
| The sous-directory helper | `src/utils/sous-directory.ts` |
| Package identity | `src/lib/package-info.ts`, re-exported by `src/lib/settings.ts` |
| Errors | `src/lib/errors.ts`, `NonInteractiveError` in `src/lib/interactive.ts`, `src/utils/command-errors.ts` |
| Interactivity | `src/lib/interactive.ts` |
| Printing | `src/utils/formatting.ts`, `src/utils/table.ts`, and direct `console` and `process.stderr` calls in `src/lib/settings.ts`, `src/lib/build-service.ts`, `src/lib/repos/recipe-memories.ts`, `src/lib/self-update/run.ts` |
| Prompting | `src/utils/prompts.ts`, `src/utils/value-prompt.ts`, `src/utils/choice-prompt.ts`, `src/utils/confirm-prompt.ts`, called from `src/lib/repos/trust.ts`, `src/lib/repos/subscription-service.ts`, `src/lib/repos/release/submit-questions.ts`, `src/lib/vars/ask.ts`, `src/lib/self-update/run.ts`, `src/services/ref-resolver/ref-picker-service.ts`, and `@inquirer/prompts` directly in `src/commands/clear.ts` |
| Running processes | `spawnSync` in `src/lib/settings.ts` and `src/commands/launch.ts`, `execFileSync` in `src/lib/markdown-compiler.ts`, `spawn` in `src/lib/self-update/run.ts`, `spawnCommand` in `src/lib/repos/providers/git.ts` |
| Git | two runners: `src/lib/repos/providers/git.ts` (async, `CommandRunner`, used by providers and releases) and `src/lib/repos/git-clone.ts` (sync, `GitRunner`, used by `repo link`); both export a `runGit` with different signatures |
| HTTP | `src/lib/repos/providers/http.ts` |
| Globs and paths | `src/services/ref-resolver/glob.ts`, `inferGlobBase` in `src/lib/markdown-compiler.ts`, `realPathInside` in `src/lib/include-resolver.ts` |
| Refs, `#` names | `src/services/ref-resolver/` |
| Repository identity | `src/lib/repos/identity.ts` |
| Formats | `src/lib/repos/formats/`, `src/lib/repos/load-manifest.ts`, `src/lib/repos/store/hash.ts` |
| Repository providers | `src/lib/repos/providers/{provider,base,index,github,gitlab,local}.ts` |
| Trust | `src/lib/repos/trust.ts` |
| Subscriptions | `src/lib/repos/subscription-service.ts` (3,859 lines, with nine sections marked inside it), `src/lib/repos/catalog-inputs.ts` |
| Active recipes | `src/lib/repos/locked-recipes.ts`, `src/lib/repos/locked-recipe-lookup.ts` |
| Resolving versions | `src/lib/repos/resolver.ts` |
| The lockfile | `src/lib/repos/lock-service.ts`, and the pipeline `src/commands/lock/rebuild.ts` runs by hand |
| The store | `src/lib/repos/store/` |
| The index cache, freshness | `src/lib/repos/providers/index-cache.ts`, `src/lib/repos/freshness.ts` |
| The core recipe | `src/lib/repos/core-recipe.ts`, `src/lib/repos/seed.ts` |
| Links and checkouts | `src/lib/repos/links.ts`, `src/lib/repos/git-clone.ts`, and the rules inside `src/commands/repo/link.ts` and `src/commands/repo/unlink.ts` |
| Recipe declarations | `src/lib/repos/declarations.ts` |
| The `~` sigil | `src/lib/repos/namespace-resolver.ts` (the contract), `src/lib/repos/locked-namespace-resolver.ts` (the implementation) |
| Recipe memories | `src/lib/repos/recipe-memories.ts`, `src/lib/repos/memories-hash-name.ts`, `src/lib/repos/recipe-key-matcher.ts` |
| The catalog | `src/lib/repos/catalog.ts`, `src/lib/repos/ref-search.ts` |
| Update plans | `src/lib/repos/update-plan.ts` |
| Variable definitions | `src/lib/vars/definition-source.ts`, and the list `SubscriptionService` builds by hand |
| The answer ladder | `src/lib/vars/ladder.ts` |
| Answers for a build | `src/lib/vars/answers.ts`, `resolveProjectAnswers` in `src/lib/build-service.ts` |
| Asking | `src/lib/vars/ask.ts`, `src/lib/vars/preanswers.ts` |
| Variable mappings | `src/lib/vars/mappings.ts` |
| Validating answers | `src/lib/vars/validate.ts`, `src/lib/vars/safe-regex.ts` |
| Variable names, secrets | `src/lib/vars/names.ts`, `src/lib/vars/secrets.ts`, `src/templating/lib/secret-scope.ts` |
| Compiling | `src/lib/markdown-compiler.ts` (`CompilationService`) |
| Include resolution | `src/lib/include-resolver.ts` |
| The Liquid engine, tags and filters | `src/templating/init-liquid-engine.ts`, `src/templating/tags/`, `src/templating/filters/`, `src/templating/lib/` (two fixed lists of static imports, with no way for a plugin to add a tag or filter) |
| The one build path | `src/lib/build-service.ts` (`runProjectBuild`, `BuildService`); `src/commands/compile.ts` builds its own `CompilationService` and namespace resolver instead |
| Preparing for a build | `src/lib/build-preparation.ts` |
| Recipe targets | `src/lib/repos/recipe-targets.ts` |
| The state file | `src/lib/state.ts` |
| Prune and clear | `BuildService.prune` in `src/lib/build-service.ts`, `src/commands/clear.ts` |
| Watch | `src/lib/watch-service.ts`, `src/lib/watch-loop.ts`, and watch wiring repeated in `src/commands/build.ts` and `src/commands/compile.ts` |
| The PID file | `src/lib/pid-service.ts` |
| The runtime context file | `generateRuntimeSessionContext` in `src/lib/markdown-compiler.ts` |
| Launch | `src/commands/launch.ts` |
| Releasing, submitting, contributing | `src/lib/repos/release/`, `src/lib/repos/contribute.ts`, and the rules inside `src/commands/repo/release.ts` (`assertFlagsAgree`, `readExistingIndex`) |
| Scaffolding a recipe repository | `src/lib/repos/scaffold/` |
| Scaffolding a project | `src/lib/project-scaffold/` |
| Updating sous | `src/lib/self-update/` (its `managers.ts` holds the npm, pnpm and Yarn logic) |
| The CLI front end | `src/base-command.ts`, `src/config-command.ts`, `src/commands/`, `src/utils/flags.ts`, `src/utils/command-help.ts` |
| `sous --version` | `src/lib/version-report.ts` |
| Views of domain data | `src/lib/repos/catalog-display.ts`, `src/lib/repos/update-plan.ts`, `src/services/ref-resolver/ref-report.ts`, `src/lib/vars/display.ts`, `src/lib/vars/report.ts`, `src/lib/vars/question-plan.ts`, the reporting half of `src/lib/build-preparation.ts`, `colorizeJson` and `renderJson` in `src/lib/config-inspect.ts` |

### Duplicate implementations today

Each is two implementations of one concern (L2, one implementation per concern). The refactor keeps one.

| Concern | The copies |
| --- | --- |
| `${var}` substitution | `substituteVars` in `src/lib/settings.ts` and in `src/lib/include-resolver.ts` |
| The auto-vars list | `buildAutoVars` in `src/lib/settings.ts`, and a smaller list in `src/lib/config-kernel.mjs` |
| Parsing `.env` files | `parseEnvLocal` in `src/lib/env-local.ts`, `parseEnvFile` in `src/lib/env-file.ts` |
| Running git | `src/lib/repos/providers/git.ts`, `src/lib/repos/git-clone.ts` |
| The project root | the seven places in the table above |
| Assembling what to compile | `runProjectBuild` in `src/lib/build-service.ts`, and the copy in `src/commands/compile.ts` |
| Reading subscriptions | the merged config, and `SubscriptionService` re-reading `conf.d/510-subscriptions.jsonc` (S2, config building; S4, private GitLab and switched-off subscriptions) |
| Variable definitions | the definition sources in `src/lib/vars/definition-source.ts`, and the list `SubscriptionService` builds by hand |

## Import Cycles Before the Refactor, and How the Plugins Break Them

Found by building the import graph of every non-test module in `src/`. Three cycles between
features, and several more between a feature and the layer below it. The headings name today's
folders; the "After" text names the plugins.

### vars and refs

Today:

- refs imports vars: `src/services/ref-resolver/lookups/env-var-lookup.ts` imports
  `variableCandidates` from `src/lib/vars/ladder.ts`, `bareName` from `src/lib/vars/names.ts` and the
  `DefinedVariable` type from `src/lib/vars/definition-source.ts`;
  `src/services/ref-resolver/lookups/variable-lookup.ts` imports `DefinedVariable`.
- vars imports refs: `src/lib/vars/ask.ts` (`refKey`, `variableRefOf`) and
  `src/lib/vars/mappings.ts` (`parseNamedRef`, `formatRef` and others).
- The cycle already breaks loading: `src/services/ref-resolver/index.ts` leaves `EnvVarLookup` out of
  its exports, because the ladder reaches config discovery, which reaches back into refs through the
  recipe formats.

After: the two variable lookups are lookups over variables, so they move to `sous-plugin-recipe-answers`
and are added as `ref-lookup` entities. `sous-plugin-refs` knows nothing of variables or answers;
`sous-plugin-recipe-answers` depends on `sous-plugin-refs`, one way.

### vars and repos

Today:

- vars imports repos: `src/lib/vars/definition-source.ts` (`listLockedRecipes`,
  `readProjectLockfile`, `readRecipeManifestIn`, `loadManifestFile`, the manifest schema),
  `src/lib/vars/preanswers.ts` (`loadManifestFile`), `src/lib/vars/mappings.ts`
  (`updateManagedLayer`).
- repos imports vars: `src/lib/repos/catalog-display.ts` (`renderFacts`),
  `src/lib/repos/update-plan.ts` (`formatQuestionPlan`), `src/lib/repos/subscription-service.ts` (the
  whole vars barrel, to ask the new recipes' questions after subscribing).

After:

- Reading manifests moves to `sous-plugin-formats` (`formats.manifests`); managed layers move to
  `sous-plugin-confd` (`confd.managed`). `sous-plugin-recipe-answers` reads active recipes from
  `sous-plugin-recipes`, one way.
- `renderFacts`, `formatQuestionPlan` and the update plan become the outputs of the intents that
  own their data.
- Subscribing no longer asks anything itself. The `subscription.add` intent has
  `recipe-answers.asking` ask its recipes' questions before it writes anything, holding the answers
  in memory, then writes the subscription and the answers together and runs `build` through
  `ctx.run`. Every front end calls the same intent.

### repos and the compiler

Today:

- repos imports the compiler: `src/lib/repos/recipe-targets.ts` (`CompilationTarget`,
  `inferGlobBase`), `src/lib/repos/recipe-memories.ts` (`inferGlobBase`, `realPathInside`),
  `src/lib/repos/subscription-service.ts` (`resolveOutputPath`, to report what removing a repository
  deletes).
- the compiler imports repos: `src/lib/include-resolver.ts`, `src/lib/markdown-compiler.ts` and
  `src/templating/init-liquid-engine.ts` import the `NamespaceResolver` contract and
  `formatNamespaceProblem` from `src/lib/repos/namespace-resolver.ts`.

After:

- Recipe targets become contributors in `sous-plugin-skills` and `sous-plugin-memories`, which add
  compilation targets to the config.
- `inferGlobBase` and `realPathInside` move to `sous-plugin-host` (`host.globs`).
- `sous-plugin-compiler` declares the `compiler.namespace-resolver` service type and
  `formatNamespaceProblem`, which describes a failed include; `sous-plugin-recipes` registers the
  implementation.
- What removing a repository deletes is read from the compiler's state file, which records every
  file each recipe's outputs wrote, instead of recomputing output paths in `sous-plugin-recipes`.

### refs and repos

Today:

- refs imports repos: `src/services/ref-resolver/container.ts` (`builtInProviders`,
  `MemoriesHashName`), `location.ts` (`repoIdentity`, the providers), `format.ts`,
  `parser/location-splitter.ts`, `pruners/manifest-pruner.ts` (`providerById`), `types.ts`
  (`ProviderId`), `lookups/fetched-index-lookup.ts`.
- repos imports refs from twelve modules, among them `resolver.ts`, `lock-service.ts`,
  `locked-recipes.ts` and `subscription-service.ts`.

After: `sous-plugin-refs` reads the `repository-host` entities, a kind `sous-plugin-recipes` defines;
`ProviderId`, a closed list of three hosts today, becomes an entity's string id. Repository identity
moves into `sous-plugin-refs` with locations. The index lookups move to `sous-plugin-recipes`, added as
`ref-lookup` entities, and `sous-plugin-memories` adds the `#memories` name. `sous-plugin-refs` depends on
neither.

Agent suggestion: reading `repository-host` entities defined by a plugin above it is fine, because an
entity read needs no dependency: if no plugin defines the kind, the list is empty.

### refs, formats and repos

Today:

- `src/lib/repos/formats/recipe-manifest.ts` (`sharedRefResolver`) and
  `src/lib/repos/formats/index-file.ts` (`namespaceOfKey`) import `refs`, while the ref lookups import
  `formats/index-file.ts` and `formats/common.ts`.
- `src/lib/repos/formats/lockfile.ts` imports `repoIdentity` and `requireProvider` from repos, to
  work out a missing identity while parsing.

After: the lookups have moved to `sous-plugin-recipes`, so `sous-plugin-formats` uses `sous-plugin-refs` one way.
Parsing a lockfile never works out an identity; `recipes.lock` does that after parsing, so
`sous-plugin-formats` stays pure.

### config and the features above it

Today the config code imports the features that depend on it:

- `src/lib/config-discovery.ts` imports `src/lib/repos/recipe-config-layers.ts`.
- `src/lib/config-schema.ts` imports `src/lib/repos/recipe-key-matcher.ts` and
  `src/lib/repos/formats/common.ts` and `patterns.ts`.
- `src/lib/settings.ts` imports `src/lib/repos/defaults.ts`, `src/lib/vars/answers.ts`,
  `src/lib/markdown-compiler.ts`, `src/lib/include-resolver.ts` and the ref resolver's `#` names.

After: `sous-plugin-recipes` adds its layers through its own contributors and its keys as `config-key`
entities; `sous-plugin-recipe-answers` adds recipe answers as a `variable-source` entity; compilation,
aliases, tools and watch settings move to their plugins. `sous-plugin-config-files` depends on none of
them.

### The compiler and the build

Today `src/lib/markdown-compiler.ts` imports `StateService`, `hashContent` and `recordDirCreation`
from `src/lib/state.ts`, so the compiler writes the build's state file itself, while `build` imports
the compiler.

After: the compiler owns the state file and every write (ruled 2026-10-29), and the build plugin
only runs intents. Neither imports the other's code.

### Presentation and services

Today services import presentation, and presentation imports services: about twenty modules under
`src/lib/` and `src/services/` import `src/utils/formatting.ts` or `src/utils/prompts.ts`, while
`src/utils/sous-directory.ts` imports `src/lib/sous-home.ts` and `src/utils/command-errors.ts`
imports the error classes.

After: presentation lives only in the front-end plugins. Services report through the chain's
`Reporter` and ask through its `Prompter` (L3, services never print, prompt or exit). The sous-directory helper moves to `sous-plugin-host`.

### repos and authoring

Today `src/lib/repos/contribute.ts` imports `FORK_REMOTE` from
`src/lib/repos/release/submit-service.ts`, and the `src/lib/repos/index.ts` barrel exports the
recipe-repository scaffold, though nothing outside its own test imports the barrel.

After: contributing moves to `sous-plugin-authoring` (the `repo.contribute` intent), which depends on
`sous-plugin-recipes`. The barrel goes.

## Misfiled Modules

| Module | What it is | Where it goes |
| --- | --- | --- |
| `src/lib/repos/recipe-targets.ts` | turning recipe content into compilation targets | `sous-plugin-skills` and `sous-plugin-memories`, as contributors |
| `src/lib/repos/catalog-display.ts` | a view | the outputs of the intents that own the data (`sous-plugin-recipes`, `sous-plugin-recipe-answers`) |
| `src/lib/repos/update-plan.ts` | a view (it says so: "It is pure: it formats what it is handed") | the outputs of the intents that own the data (`sous-plugin-recipes`, `sous-plugin-recipe-answers`) |
| `src/services/ref-resolver/ref-report.ts` | a view | `sous-plugin-refs` reports it; `sous-plugin-cli` draws it |
| `src/lib/vars/display.ts`, `report.ts`, `question-plan.ts` | views | the outputs of the intents that own the data (`sous-plugin-recipes`, `sous-plugin-recipe-answers`) |
| `src/lib/version-report.ts` | a view | the `version` intent's outputs (`sous-plugin-cli`) |
| The reporting half of `src/lib/build-preparation.ts` | a view | `sous-plugin-build`: `build.prepare` reports events |
| `colorizeJson`, `renderJson` in `src/lib/config-inspect.ts` | a view | `sous-plugin-cli` |
| `src/utils/sous-directory.ts` | a file-system service, not presentation | `sous-plugin-host`, `host.directories` |
| `src/lib/repos/managed-layer.ts` | a `conf.d` concern | `sous-plugin-confd`, `confd.managed` |
| `src/lib/repos/providers/index-cache.ts` | the index cache, filed with the providers | `sous-plugin-recipes`, `recipes.index-cache` |
| `src/lib/repos/providers/{github,gitlab,local}.ts` | host-specific code | `sous-plugin-github`, `sous-plugin-gitlab`, `sous-plugin-local` |
| `src/lib/self-update/managers.ts` | package-manager-specific code | `sous-plugin-npm`, `sous-plugin-pnpm`, `sous-plugin-yarn`, `sous-plugin-bun` |
| The GitHub Actions workflow in `src/lib/repos/scaffold/templates.ts` | host-specific | `sous-plugin-github` |
| The `.claude/skills` default in `src/lib/repos/recipe-targets.ts` | tool-specific | `sous-plugin-claude-code`, as a `skill-target` entity |
| The `CLAUDE.md` and `AGENTS.md` pointer files in `src/utils/sous-directory.ts` | tool-specific | `pointer-file` entities, from memory targets |
| The contract half of `src/lib/repos/namespace-resolver.ts` | an interface the compiler consumes | `sous-plugin-compiler`'s types; its test-only `StaticNamespaceResolver` goes to the test helpers |
| `generateRuntimeSessionContext` in `src/lib/markdown-compiler.ts` | a product feature inside the compiler | `sous-plugin-build`, `build.runtime-context` |
| `resolveAliases`, `resolveCompilation`, `resolveTools`, `resolveWatchConfig` in `src/lib/settings.ts` | feature code in the config module | `sous-plugin-compiler`, `sous-plugin-harnesses`, `sous-plugin-build` |
| The domain rules in `src/commands/repo/release.ts`, `repo/link.ts`, `repo/unlink.ts`, `lock/rebuild.ts` | rules living in commands | the `repo.release`, `repo.link`, `repo.unlink` and `lock.rebuild` intents |

## Open Questions

None.

## Changes

### 2026-12-05: Deciding whether sous runs in CI; `build --update` runs the `update` intent

A new row in sous-plugin-api: whether sous runs in continuous integration is decided by
`inContinuousIntegration`, which the terminal prompter and `build.prepare` both call, instead of the
prompter reading `CI` itself. `build` gains `--latest` (`build.prepare` reads every index upstream
first) and `--update`, which runs the `update` intent of `sous-plugin-recipes` by name, with no
second way of updating, and takes its answering flags from that plugin's exported schema
(`updateAnswerFlags`). In CI, `build.prepare` moves no pin because of always-pull. Rulings by Luke
in an agent session (2026-12-05), recorded in ADR 0053:

> "sous build --update would do the same as plain sous update. I'll have it call the update command
> rather than add a second way of updating. Its --yes, --answer and recommendation flags would then
> need to work on build --update too, because the update can ask questions. <- agreed"

### 2026-12-05: The index cache owns the dry-run mode

The `recipes.index-cache` row adds the dry-run mode: one place every command's `--dry-run` gets its
"read upstream when the real run would, write nothing" behavior from. Code is in it while it runs inside an intent
run whose input has `dryRun: true` (`sous.intents.running()`, S1), so a real command running beside a
dry run in one process writes as usual; the owning run's `*.after` and `*.error` listeners end it. The
store reads the mode to send downloads to the dry run's temporary directory. Design agreed by Luke in an agent session (2026-12-05). In the same change, the browsing
commands read an index the way a build does (refreshing one older than `store.freshnessSeconds`), and
`--latest` caches what it reads. Ruling by Luke in an agent session (2026-12-05), then "recommendation
accepted":

> "`sous search` is meant to search upstream repos. 300 seconds is good enough to be "basically
> current", so its fine, but if users dont see something they added to a repo, they'll be confused,
> and needing to add `--latest` to the search is unintuitive."

### 2026-12-05: `sous-plugin-settings`, and the version settings in `sous-plugin-recipes`

`sous set`, `sous get` and `sous unset` change and show a repository's, a namespace's or a recipe's
settings. The user ruled that settings are changed with one top-level `sous set <setting> <ref>
<value>`, not one command per topic. The commands live in a new plugin, `sous-plugin-settings`, which
owns the `setting` entity and knows no setting by name (agent decision, which the user may overrule):
`sous-plugin-recipes` registers `always-pull`, `range`, `prerelease` and `enabled` as `setting`
entities, and owns `recipes.versions`, which works out each recipe's always-pull, range and
prerelease in effect and where each came from, for the build, the resolver, `sous get` and the list
commands alike. `sous-plugin-settings` depends on nothing, as the CLI does, and `sous-plugin-recipes`
imports only its types. The design is recorded in ADR 0049 (version settings).

### 2026-12-05: `init.hooks` writes the worktree setup

The `init.hooks` row now names what the intent writes since the Husky design was replaced (S14,
"Changes", 2026-12-05; ADR 0047). It still asks the `package-manager` entities which manager owns the
project and which script runs after an install, and no longer asks for the install command.
`sous-plugin-bun` joins the package-manager plugins, so the worktree script can be generated for Bun.

### 2026-12-03: Clients read `sous.repo.yaml` first, and a repository's tags

The rows for `recipes.index-cache`, `recipes.published`, `formats.repo-location`, `git.runner` and
`repository-host` now name what a client reads: the repository manifest first (`candidates()`), then
the embedded index, an index file or the index built from the release tags, through each host's `tags`
source and the tag cache.

### 2026-12-03: Release writes the published data where the manifest keeps it

`recipes.finder` reads through a tree reader (`findIn`), so `recipes.published` expands a repository's
`recipes` globs and works out missing namespaces with the code a project uses for its own recipes, in a
working tree and at a tag alike. `repo.release` writes the published data embedded, to an index file or
nowhere (`index: tags`), creates the repository manifest and lists private dependencies when asked, and
writes first versions and namespace files; `repo.submit` checks the published data in the form the
manifest chose. No owner changes. From gh-207 ("The sous repository publishes its own recipes, and any project can easily be a recipe repository").

### 2026-12-03: Two built-in repositories, and the move off `sous-recipes`

`recipes.core` adds the repositories `sous` and `the-pantry` in place of `sous-recipes`, and a row is added
for the migration that moves a project off `sous-recipes` (S2, S11, S17). Decided by Luke.

### 2026-12-03: The project's own recipes

sous-plugin-recipes gains the contributor `recipes.project`, the service `recipes.finder`, and the
config keys `projectRecipes`, `recipes.repository` and `recipes.namespaces`. From gh-47 ("A project uses its own recipes from the paths its config names, `.sous/recipes/*` by default").

### 2026-12-03: The migrations plugin adds `--yes` and `--skip-failed-migrations`

The row for them is added: the migrations plugin adds both as `cli-global-argument` entities and runs the
waiting migrations before every command (S11, "When they run"), replacing its one-line notice.

### 2026-11-18: The built-in plugins are `@sous-io/sous-plugin-*`; their old names still work

Luke's ruling (2026-11-17): "We will rename the package syntax to `@sous-io/sous-plugin-*` and the
folders to `sous-plugin-*`." Every built-in plugin moved from `@sous-io/plugin-<name>` in
`packages/plugin-<name>` to `@sous-io/sous-plugin-<name>` in `packages/sous-plugin-<name>`.
The plugin interface moved too, to `@sous-io/sous-plugin-api` (S3, 2026-11-19). Because a project's config names
built-in plugins, core reads the old name as the new one in `plugins.options` (the new name wins
when both are written), `plugins.disabled`, `services.replace` and `intents.replace`. The agent's
choice of how old names keep working, in the finishing pass.

### 2026-11-18: Codex is a built-in plugin

`sous-plugin-codex` is a new built-in plugin (S16), loaded right after `sous-plugin-claude-code`. This
replaces the line "Codex, and every other agent tool, is a separately installed plugin": Luke ruled
that the Codex work "will be done as part of this body of work" (2026-11-17), and the brief for the
build made it built in. It adds nothing until a project turns Codex on, so a project that does not
use Codex pays nothing for it. Every other agent tool is still a separately installed plugin.

### 2026-11-18: Claude Code owns its kinds, its memories file and its migrations

Built from Luke's rulings of 2026-11-15 to 2026-11-18; the design is S15.

- `sous-plugin-claude-code` now owns, besides its `harness` (id `claude-code`, was `claude`) and `skill-target`: the
  `memory-target` for `.claude/rules/SOUS-MEMORIES.md` (its `memoriesOutputPath` option), the `CLAUDE.md`
  `pointer-file` entity, the content kinds `claude-code-plugin` and `claude-code-agent` with the contributor that
  turns them into compilation targets, the `/reload-plugins` line, and the two 1.1.0 migrations (`tools.claude`
  renamed, the memories file moved or kept). Luke: "its better to be overly verbose than regret inspecificity
  later."
- It therefore depends on `sous-plugin-recipes` (`recipes.contents`, the `content-kind` kind), `sous-plugin-compiler`
  (types, the events it listens to), `sous-plugin-migrations` (`sous.migrations`), and, for types only,
  `sous-plugin-build`, `sous-plugin-config-files` and `sous-plugin-confd`. It still sits on top: nothing depends on it.
- `sous-plugin-memories` no longer chooses which memories a file takes or formats them: the `memory-target` entity is
  now `{ id, harness?, outputPath, prependWith?, backupExisting? }`, the file's content comes from
  `.sous/MEMORIES.tpl.md` or the default source, and the `pointer-file` it used to add for `readIn:
  "any-directory"` moves to `sous-plugin-claude-code`.
- `sous-plugin-skills` and `sous-plugin-memories` mark each output with the harness of the entity it was written for.
- The compiler gains `backupExisting` on an output, and stops counting an output a transform left out as
  produced, so the prune removes an earlier copy.

### 2026-11-18: Handlers

`sous-plugin-handlers` is a new built-in plugin, owning handlers (S13): functions a recipe or plugin
provides for a purpose. It sits above `sous-plugin-host` and `sous-plugin-recipes`, and loads after
`sous-plugin-memories`, before `sous-plugin-build`. Approved by Luke with the handlers design (2026-11-17 and
2026-11-18).

### 2026-11-18: The compiler is not the only built-in plugin that writes to the project

The ruling of 2026-10-29, "among the built-in plugins, only the compiler writes build outputs",
described the build as it was and was never meant as a rule for all time:

> "The compiler is the only thing that builds outputs, today, and we have intentionally pushed in
> that direction. However, I don't recall deciding that the compiler should be the _only_ thing
> that outputs, forever."
>
>   -- **Luke Chavers** in an agent session (2026-11-17)

The new built-in `sous-plugin-editor` edits files Sous does not own (S9, the editor). The line
between the two is ownership: the compiler writes the files Sous owns, overwriting them and deleting
one nothing produces any more; the editor changes only the values it was told to change in a file
the project or another tool owns, and undoes exactly that. Other plugins still add compilation
targets for files Sous owns, and add entries to `editor.edits` for files it does not. Approved by
Luke on 2026-11-17, when he agreed a separate plugin carries out declared edits.

### 2026-11-18: Outputs are config entries; variables by output path; what templates read

Approved by Luke in agent sessions, 2026-11-16 to 2026-11-18.

> "So issue 2 should include moving the glob expansion out to a contributor, with glob-based variable
> overrides becoming a little added bonus."
>
>   -- **Luke Chavers** in an agent session (2026-11-16)

> "I'm definitely wanting to drop that `_if` logic in favor of conditionals"
>
>   -- **Luke Chavers** in an agent session (2026-11-18)

**What changed.** The compiler gains two contributors, `compiler.files` and `compiler.var-overrides`,
both in config stage 1. Matching a target's `entryGlob` moves from the compile to config building
(the concern keeps its owner, L1; only the time changes), so every output file is an entry under
`compilation.files` and the compiler compiles those entries. `compilation.varOverrides` sets variables
by output path; a rule wins over the output's own `_vars`, and a later rule wins over an earlier one.
The glob-or-regular-expression list matcher moves from `sous-plugin-memories` to `sous-plugin-host`, so both
plugins use one implementation. An output may carry `harness`; templates read `harness.id`,
`host.platform`, `sousOutputPath` and `sousOutputDir`. An output's `_if` is removed. Files that need no
rendering are copied as bytes, and an executable source stays executable. In watch mode, a file added
to or removed from a glob target's folder rebuilds the config.

**Why stage 1.** Listing must see every target, and in stage 0 it ran on every pass in which a target
changed (three times on this repository) and its result made the user's config files, which watch the
whole config, run again. In stage 1 it runs once.

### 2026-11-18: `init.hooks`; `sous-plugin-init` depends on `sous-plugin-update`

`sous-plugin-init` gains the `init.hooks` intent (`sous init hooks`, S14), which asks the
`package-manager` entities which manager owns the project, through `sous-plugin-update`'s `ownerOf`, and
for the install command and the script run after an install, two new members of the entity. So
`sous-plugin-init` depends on `sous-plugin-update`, which moves a row down. Approved with S14, from Luke's
ruling: "I want a new command: `sous init hooks` that all of this is packaged in."

### 2026-11-18: Manifests as config

The `recipes.manifests` contributor and the `content-kind` entity kind join sous-plugin-recipes, and the
`recipes.contents` service becomes a reader of the `recipes.contents` config key (S12). Reason: law
L8, "manifests as config", ruled by Luke on 2026-11-16 ("One plugin, perhaps `sous-plugin-recipes`, adds
every manifest to the config. Then, another plugin ... responds to those new entries.").

### 2026-11-15: Init imports agent files; the project's targets win over recipes'

`init` now imports a project's existing agent files before its first build, and `repo.init` runs
`init` after its scaffold, so `sous-plugin-authoring` depends on `sous-plugin-init` and sits above it. A
recipe's output now yields to a target from the project's config that writes the same file, as a
plugin's already did, with a warning (ADR 0024).

### 2026-10-30: No views; intents return outputs

The views of domain data no longer belong to `sous-plugin-cli`: each intent returns `IntentOutputs`
built from its data, and `TerminalReporter` draws them (ADR 0022).

### 2026-10-30: Reporting is a level and a style

The `Reporter` interface became `BaseReporter` and the `Reporter` type derived from it; `note()` (a
notice) is gone, and `note()` now reports the Note style. The views show results through the
reporter instead of building text. Details in S1 (the engine), "Reporting: levels and styles".

