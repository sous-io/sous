# Test Changes

Every old test that changed during the refactor, grouped by package. Each entry gives the test, its
old file (and new file when it moved), what it expected before, what it expects now, and why.
"Old" means the code before the refactor (commit `6845d0c`), where everything lived under `src/`.

## sous-plugin-liquid

### "should register the bulletList filter…" and "should register the showVars tag…"

- **File:** `src/templating/init-liquid-engine.spec.ts` → `packages/sous-plugin-liquid/test/engine.test.ts`
- **Before:** `createLiquidEngine([])` had `bulletList` and `showVars` built in.
- **Now:** the test adds stand-in `liquid-filter` and `liquid-tag` entities and expects the engine to
  register them. The `showVars` stand-in prints its own simple JSON, so the test checks the dump, not
  the exact `# Sous Debug` heading (that output is tested in sous-plugin-compiler).
- **Why:** the `bulletList` filter and the `showVars` tag now belong to sous-plugin-compiler, which adds
  them as entities. sous-plugin-liquid only registers the filters and tags that entities add.

### "should set engine.options.root…", "should return a Liquid instance", "should not throw when roots is an empty array"

- **File:** same as above.
- **Before / now:** unchanged, except they create the engine through `liquid.engine`'s
  `create({ root })`.

## sous-plugin-skills

All from `src/lib/repos/recipe-targets.spec.ts`, ported to `packages/sous-plugin-skills`.

### "destinationsFor() should default skills to the project's .claude/skills directory"

- **Before:** with nothing configured, skills went to `[<project>/.claude/skills]`.
- **Now:** no destination (`skillDestinations([], [])` is `[]`), no compilation target, and a compile
  warning saying why (`test/plugin.test.ts`, "should add no target and say why when skills go
  nowhere").
- **Why:** the engine no longer has a default skills folder, because no core feature may depend on
  one agent tool. The Claude Code plugin adds `.claude/skills` through its `skill-target` entity.

### "destinationsFor() should substitute variables in configured destinations"

- **Before:** `${root}` was replaced from a scope.
- **Now:** `${var}` is kept as written in `destinationDir` (`outputDir()`), and relative paths are
  placed under `${projectRoot}`.
- **Why:** replacing `${var}` is sous-plugin-variables' job, and this code runs before variables are
  resolved.

### "buildRecipeTargets() should warn once about prompts and copy no memories"

- **Before:** one warning about prompts.
- **Now:** only checks that memories and prompts are not treated as skills (`sources.spec.ts`).
- **Why:** prompts are not sous-plugin-skills' concern; the warning belongs to whichever plugin handles
  prompts.

### "buildRecipeTargets() should report a linked recipe's directory for watching"

- **Now:** dropped.
- **Why:** which directories watch mode follows is sous-plugin-build's `build.watch`, which can read linked
  recipes from the `active-recipe` entities.

### "buildRecipeTargets() should produce one target per contributed file"

- **Before:** each target had a `rootInputPath`.
- **Now:** the field is `entryPoint`, and the destination is `${projectRoot}/...` from a configured
  output or a skill target. Otherwise the same: one target per file, with `globBase` the include's
  static base.

## sous-plugin-formats

### "should derive a missing identity from a hosted repository url" and "... from a local path"

- **File:** `src/lib/repos/formats/lockfile.spec.ts`
- **Before:** the lockfile parser filled in a missing `identity` through a provider.
- **Now:** renamed "should leave a missing identity missing" and "should accept a local path url with
  no identity"; the identity is left missing.
- **Why:** parsing a lockfile never works out an identity; `recipes.lock` does that after parsing.

### The four dependency-ref tests (consumer-side qualifier, local locator, bad ref, range on a namespace)

- **File:** `src/lib/repos/formats/recipe-manifest.spec.ts`
- **Before:** used the real ref parser inside the schema.
- **Now:** pass a stand-in `DependencyRefChecker` to `parseRecipeManifest`.
- **Why:** sous-plugin-formats now receives the ref check from `refs.resolver` instead of importing the
  ref resolver.

### `hash.spec.ts`

- **File:** `src/lib/repos/store/hash.spec.ts`
- **Before / now:** old cases unchanged. New cases cover case-insensitive `equal` and `isHash`.
- **Why:** `hashesEqual` now ignores case, as the `formats.recipe-hash` service promises.

**Only imports changed:** the other formats specs and `load-manifest.spec.ts` (import paths and where
`isConfigError` comes from).

## sous-plugin-variables

From `src/lib/settings.spec.ts`, `src/lib/include-resolver.spec.ts`, `src/lib/vars/names.spec.ts` and
`src/lib/vars/secrets.spec.ts`, ported to `packages/sous-plugin-variables`.

### substituteVars(), findUnresolvedVars(), substituteVarsStrict()

- **File:** `src/lib/settings.spec.ts` and (for `substituteVars()`) `src/lib/include-resolver.spec.ts`
  → `src/substitute.spec.ts`, as `substitute`, `references` and `substituteStrict`.
- **Before:** two copies of the `substituteVars` tests, one per file. The strict error tests expected
  "raw value", the names in scope and `.sous/.env.local` in the error's `message`.
- **Now:** the two `substituteVars` tests are one. The strict error tests expect those in `message`
  plus `details`.
- **Why:** each feature now has one implementation, so its tests are not duplicated. Errors in the
  new plugin API carry the lines that tell you how to fix the problem as `details`.

### resolveScope(), and "should warn when a var uses the reserved sous* namespace"

- **File:** `src/lib/settings.spec.ts` → `src/resolve-block.spec.ts` (`resolveBlock`) and
  `test/plugin.test.ts`
- **Before:** the reserved-name test expected a `console.warn`.
- **Now:** `test/plugin.test.ts` expects a `warning` through the config builder's reporter. New: setting
  `projectRoot` (or any other auto-variable) is an error.
- **Why:** services never print; they report through the interfaces the command layer gives them.
  Sous sets `projectRoot` itself, so a user setting it is a mistake.

### buildAutoVars()

- **File:** `src/lib/settings.spec.ts` → `test/plugin.test.ts`, "auto-variables"
- **Before:** inside a project, the auto-variables were `sousHome`, `sousRootPath` and `sousVersion`,
  read from the real package.
- **Now:** inside a project, `projectRoot` and `sousConfDir` too; outside one, still only `sousHome`,
  `sousRootPath`, `sousVersion`. The values come from stand-ins of `host.package` and `host.sous-home`.
- **Why:** `projectRoot` is now an auto-variable. Knowing which sous package is running belongs to
  sous-plugin-host.

### resolveEnvScope()

- **File:** `src/lib/settings.spec.ts`
- **Before:** read from `process.env` (set with `vi.stubEnv`).
- **Now:** reads the engine's `env`.
- **Why:** services never read `process.env` directly; they use `ctx.env`.

### resolveRootScope() "should allow root _vars to reference env-mapped vars"

- **File:** `src/lib/settings.spec.ts`
- **Before:** set `_vars.projectRoot` from `${codeBase}`.
- **Now:** the same chain of references with other names ("should lay sources, _env and _vars over the
  auto-variables in order"); setting `projectRoot` is tested as an error.
- **Why:** sous sets `projectRoot` itself.

### names.spec "deriveEnvName()" and secrets.spec "isSecretVariable()"

- **File:** `src/lib/vars/names.spec.ts`, `src/lib/vars/secrets.spec.ts`
- **Before:** tested `deriveEnvName` and `isSecretVariable`.
- **Now:** test `sharedName` (the same function as `deriveEnvName`) and `isSecret`.
- **Why:** those are the names the `variables.names` and `variables.secrets` services give them.

## sous-plugin-build

Build, watch and PID tests, ported to `packages/sous-plugin-build`.

### The watch service tests

- **File:** `src/test/watch/watch-service.test.ts` → `src/watch/watcher.spec.ts`
- **Before:** a 300 ms debounce; several files changed in one window gave one call with only the most
  recent event. A test checked the ignored pattern passed to chokidar.
- **Now:** the window is `watch.debounceMs` (default 200), and the batch holds every file changed in
  it, each once. If any change needs a full rebuild, the whole batch is a full rebuild. The
  ignored-pattern test is gone: the state file and PID file are ignored by path (`classifyChange`),
  whatever the state file is called.
- **Why:** watch mode now submits one `build` chain per batch with `changedFiles`, so no change is
  dropped.

### The compile-watch tests

- **File:** `src/test/watch/compile-watch.test.ts` → `test/watch.test.ts`
- **Before:** expected `startConfigReloadWatch` to call `rebuild` and `reloadConfig`.
- **Now:** expects `build.watch` to submit `build`/`compile` chains, and a full rebuild to rebuild the
  engine's config (its `buildNumber` grows) and restart the watcher. A source that changes while a
  rebuild runs is no longer dropped; it is queued for the next chain.
- **Why:** watch mode is now an intent that runs in the background and submits chains, and the engine
  rebuilds the config.

### The PID service tests

- **File:** `src/test/integration/pid-service.test.ts` → `src/pid.spec.ts`
- **Before:** tested `acquire()` and `release()`.
- **Now:** test the `BuildPid` service (`read`, `isRunning`, `write`, `remove`), with the same path
  rules. The "already running" error is tested in `test/build.test.ts` and `test/watch.test.ts`.

### The build service tests

- **File:** `src/test/integration/build-service.test.ts` → `test/build.test.ts`
- **Before:** checked written files, the state file and pruning on disk; also tested
  `resolveStateFilePath()`.
- **Now:** sous-plugin-build's tests check that `build` runs the compiler's intents with the right input and
  in the right order, using compiler stand-ins. The on-disk checks moved to sous-plugin-compiler
  (`compiler.compile`, `compiler.prune`, `compiler.state`), and so did the `resolveStateFilePath()`
  tests, with the state file.

### "newer versions" report

- **File:** `src/lib/build-preparation.spec.ts` → `src/report.spec.ts`
- **Before:** a section with aligned variables.
- **Now:** one note, `Newer versions published:` followed by `  <key>: <to> (this project pins <from>)`
  lines. The wording is kept.
- **Why:** services do not lay out terminal output; that is the command layer's job.

### The real-chokidar test

- **File:** `src/test/e2e/watch-loop.test.ts` → `test/chokidar.test.ts`
- **Now:** checks `chokidarWatcher` itself: a change arrives, and nothing arrives after `close()`.

## sous-plugin-recipe-answers

From `src/lib/vars/*.spec.ts`, ported to `packages/sous-plugin-recipe-answers`.

### Every test in ladder.spec.ts

- **File:** `src/lib/vars/ladder.spec.ts`
- **Before:** an answer's `source.file` was `".env"` or `".env.local"`.
- **Now:** `"shared"` or `"local"`. `recordAnswerInContext` and `lookupEnvName` are now `Ladder.record`
  and `Ladder.lookup`, with the same expectations otherwise.
- **Why:** the service's `AnswerSourceFile` type is `"shell"` or an `EnvFileKind`; sous-plugin-config-files
  decides the file names.

### "parseAnswerPair()", "loadAnswersFile()", "applyProvidedAnswers()"

- **File:** `src/lib/vars/preanswers.spec.ts`
- **Before:** expected `ConfigError`s with the explanation in the message. The answers-file tests read
  YAML and JSONC. A relative answers file was resolved against the given directory.
- **Now:** expect `InputError`s (exit code 2) from `vars.ask`, with the same lines in `details`. The
  file tests read JSON (and a `.env` file). "should resolve a relative answers file against the given
  directory" resolves against `PWD`. `applyProvidedAnswers` is now `storeGivenAnswers`, with the same
  expectations, and a secret's value shows as `(hidden)` in the result.
- **Why:** `recipe-answers.preanswers` is defined to throw an `InputError` for a malformed or unknown
  answer. Parsing YAML and JSONC is sous-plugin-formats' `formats.manifests.readFile`, which is a stand-in
  here. Services never read `process.cwd()`.

### "StaticDefinitionSource", "loadProjectDefinitions()", "loadDefinitionsFile()"

- **File:** `src/lib/vars/definition-source.spec.ts`
- **Before:** definitions were read from the lockfile and the recipe store on disk; the definitions
  file was YAML.
- **Now:** `definitionsFromRecipes` reads the `active-recipe` entities sous-plugin-recipes adds. The
  definitions file is JSON (see above), and the invalid-definition test expects the stand-in parser's
  issue in `details`.
- **Why:** only active recipes count (those reached from subscriptions switched on on this machine),
  and reading the lockfile and store is sous-plugin-recipes' job.

### "writeMappingRecord()" (comments kept, the old `.json` layer migrated, an interrupted write, a missing file)

- **File:** `src/lib/vars/mappings.spec.ts`
- **Before:** tested writing the mappings file on disk.
- **Now:** dropped here. `MappingsService.set`/`remove` are tested against a stand-in `confd.managed`.
  Reading the old `520-var-mappings.json` name is not carried over.
- **Why:** careful, all-or-nothing edits to the `conf.d/5xx` files are sous-plugin-confd's job
  (`confd.managed`).

### "resolveRootScope() with recipe answers"

- **File:** `src/lib/vars/answers.spec.ts`
- **Before:** checked that `_vars` and `_env` win over answers; "should read answers from the project
  when none are handed in"; answers' `byRecipe` was a `Map`.
- **Now:** the `_vars`/`_env` test is dropped here; this plugin now gives the answers as a
  `variable-source` entity (tested in `test/plugin.test.ts`). "should read answers from the project
  when none are handed in" is now the engine test "should give a build its answers". The rest expect the
  same values, with `byRecipe` a plain object.
- **Why:** which value wins is sous-plugin-variables' scope resolution.

### "basicViewLines()", "questionHint()", "nameChoices()", "fileChoices() and committedFileWarning()"

- **File:** `src/lib/vars/ask.spec.ts`
- **Now:** dropped. "askLeadIn()" and "recipeOpeningLine()" are unchanged.
- **Why:** they test the terminal view and the Tab "advanced view". Views moved to sous-plugin-cli, and
  these cannot be expressed through the `Prompter` interface.

### Asking without a terminal (no old unit test; the behavior of `askForMissing`)

- **Before:** a `ConfigError` listing the environment variable names.
- **Now:** a `NonInteractiveError` (exit code 2) naming `--answer <name>=<value>`, with the same names
  in `details`.
- **Why:** anything sous asks at a prompt can also be answered with a flag, and front ends recognize
  the non-interactive error.

## sous-plugin-refs

From `src/services/ref-resolver/**/*.spec.ts` and `src/lib/repos/identity.spec.ts`, ported to
`packages/sous-plugin-refs`. Every case now runs against the `refs.*` services of a real build, with
stand-in `repository-host` entities for GitHub, GitLab and local (`test/fixtures.ts`) and a stand-in
catalog `ref-lookup` (`test/catalog-lookup.ts`, the old `CatalogMatcher`), instead of the Inversify
container and the built-in providers.

### "should raise an error that quotes the input and says why"

- **File:** `parser/ref-parser.spec.ts`
- **Before:** `parse()` threw.
- **Now:** `refs.parser.parse()` returns no readings, with the reasons. `parseError()` (used by
  `refs.resolver`) builds the same `Invalid ref '...': ...` message; the syntax reminder moved from the
  message into `details`.
- **Why:** the parser returns a `RefParseResult`; throwing is the resolver's job.

### Location messages naming the hosts

- **Before:** "sous ships these: github, gitlab".
- **Now:** "sous has these: github, gitlab".
- **Why:** hosts are `repository-host` entities that any plugin may add, so sous no longer ships a
  fixed list.

### `hash-names.spec.ts`

- **Before:** `ProjectHashName.bases({ projectRoot })`, and a `HashNameRegistry` that sorted names,
  refused a name registered twice and built an alias map.
- **Now:** `#project` is a `hash-name` entity whose bases are `ctx.project.root` (empty outside a
  project). An invalid name, or a name with both `bases` and `view`, fails the build through the entity
  kind's schema. Two plugins adding the same id follow the engine's rule (the later one wins). The alias
  and view maps belong to the compiler.
- **Why:** `#` names are now an entity kind, and the project root is defined in one place.

### `ref-picker-service.spec.ts`

- **Before:** the facts were written as aligned lines through `write`, and `choose` was called for
  several matches.
- **Now:** one `notice` through the chain's `Reporter`, whose message is the closing sentence and whose
  details are the facts. The choice is asked through the `Prompter` with `answeredBy: "--accept-first"`.
  When the prompter cannot ask, a `NonInteractiveError` names `--accept-first`, with the candidates in
  `details`.
- **Why:** services never print or prompt themselves, and every question can be answered with a flag.
  Laying out the facts is sous-plugin-cli's view (`ref-report.ts` moves there, with its spec).

### `ref-resolver-service.spec.ts`

- **Before:** lookups were passed as a `lookup` argument; results had `isUnique` and `first()` helpers;
  "should refuse a lookup that cannot answer synchronously" expected a throw; `inspect()` existed;
  "should name a place no pruner speaks for" used an empty container.
- **Now:** lookups are `ref-lookup` entities or the request's `extraLookups`. The result
  (`RefResolution`) is plain data with no helpers. A lookup without `findSync` is skipped by
  `resolveSync`. `inspect()` is gone; the same facts come from `resolveSync` with `refusedIsEmpty` and
  `lookups: false`. The "no pruner" test uses an unknown place name.
- **Why:** that is how the `refs.resolver` service is defined.

### `named-refs.spec.ts`

- **Now:** ported to `refs.format` (`parseNamedRef`, `splitRecipeKey`, `namespaceOfKey`,
  `namespaceRef`, `recipeRef`). The `withRepoName` and `isNamedRef` cases are dropped.
- **Why:** those two functions are not part of the service.

### `ref-helpers.spec.ts`

- **Now:** `isValidRef` and `getRefsInString` became `refs.resolver.isValid` and `findInString`. The
  `getFirstRef` and `pruneRefs` cases are dropped. The location cases moved to `refs.locations`
  (`fromUrl`, and `locationFor`, which now throws instead of returning `undefined`).
- **Why:** `getFirstRef` and `pruneRefs` are not part of the service.

### `glob.spec.ts`

- **Now:** only `isGlobName` and `splitSegments` are tested here.
- **Why:** `hasGlob` belongs to `host.globs`, and `matchName`/`matchNames` to the lookups in
  sous-plugin-recipes.

### `ref-search.spec.ts`

- **Now:** the repository and location cases are in `test/search.test.ts`. The variable and
  environment-variable cases moved with `VariableLookup` and `EnvVarLookup` to sous-plugin-recipe-answers.

### Not ported: `container.spec.ts`, `dependency.spec.ts`, and the lookup specs (`cached-index`, `fetched-index`, `recorded-dependency`, `chained-lookup`, `variable`, `env-var`)

- **Why:** there is no container any more, and the code of the others moved to sous-plugin-recipes and
  sous-plugin-recipe-answers as `ref-lookup` entities.

**Only imports changed:** `src/lib/repos/identity.spec.ts`, whose cases now test `repositoryIdentity`,
`identitySegments` and `shortNameFromIdentity` in `locations/identity.ts`.

## sous-plugin-config-files and sous-plugin-confd

Config discovery, the config kernel, env files and managed layers, ported to
`packages/sous-plugin-config-files` (`src/env/*.spec.ts`, `src/loader.spec.ts`, `test/main-config.test.ts`,
`test/config-set.test.ts`) and `packages/sous-plugin-confd` (`src/managed.spec.ts`,
`test/confd-files.test.ts`).

### "should throw ConfigError listing every file when multiple primaries exist"

- **File:** `config-discovery.spec.ts` → `test/main-config.test.ts`, "should warn when a .sous directory
  holds several main config files"
- **Before:** a `ConfigError`.
- **Now:** the first name in the search order is read, and sous warns.
- **Why:** sous reports a risky choice instead of forbidding it.

### "should throw when a conf.d layer's baseName collides…", "…differ only by extension", `assertUniqueLayerBaseNames()`

- **File:** `config-discovery.spec.ts` → `test/confd-files.test.ts`, "should refuse files that
  differ only in their extension, naming both"
- **Before:** a `ConfigError`.
- **Now:** a `ConfigError` again, with the old wording ("Duplicate config layer baseName"). For a
  while sous warned and read both instead; the switch-over brought the error back, because the old
  CLI tests (`config validate`, `build`) expect the build to stop.

### "should find sous.config.yaml (and CONFIG_FILE_NAMES lists yaml, not yml)"

- **File:** `config-discovery.spec.ts`
- **Before:** `.yml`, `.ts` and `.mts` were not main config names.
- **Now:** they are, tried in the order `ts, mts, js, mjs, jsonc, json, yaml, yml` (the order
  `packages/sous` uses).
- **Why:** `.ts` config files are now imported in the same process, and sous accepts the spellings
  people are likely to use.

### `candidateDirs`, `discoverConfig`, `resolveConfigFlag`, `expandHome`, `formatNotFoundMessage`

- **File:** `config-discovery.spec.ts`
- **Now:** not ported here.
- **Why:** finding the project is `packages/sous`' job (`findProject`).

### "runs a configure() export that mutates currentConfig by reference", and the other `configure(cfg, builder)` cases

- **File:** `config-kernel.test.ts`
- **Before / now:** same behavior. `configure` now gets the config builder; the old style still works,
  because the first argument also reads and writes a copy of the config, whose changes become patches.

### "supports builder.env()…"

- **File:** `config-kernel.test.ts`
- **Before:** set `process.env`.
- **Now:** passes the variable in the engine's environment.
- **Why:** services never read `process.env` directly.

### "validates the MERGED result… The primary config file is named in the message"

- **File:** `config-kernel.test.ts`
- **Before:** the message named the primary config file.
- **Now:** the message names the file that set the unknown key (`conf.d/20-typo.json`), taken from the
  builder's record of which file set each value.
- **Why:** the config builder now records where every value came from.

### "reports a .js configure() throw once, without the spurious tsx require-cycle artifact"

- **File:** `config-kernel.test.ts`
- **Now:** just expects one error naming the file.
- **Why:** config files are loaded in the same process now; there is no second attempt under tsx in a
  child process.

### Trace-mode snapshots

- **File:** `config-kernel.test.ts`
- **Now:** not ported.
- **Why:** the engine's `BuiltConfig.layers()` and `contributions()` replace the trace, and
  sous-plugin-inspect shows them.

### "loadSettings() flat-schema guard"

- **File:** `settings.spec.ts`
- **Before:** the migration steps were in the error message.
- **Now:** they are in the error's `details`; the message names the file.

### "should return an empty object when the layer does not exist"

- **File:** `managed-layer.spec.ts` → `src/managed.spec.ts`
- **Before:** an empty object.
- **Now:** `confd.managed.read()` gives `undefined`.
- **Why:** that is how `ConfdManaged.read` is defined.

### "should insert new keys in sorted position", and the sorted keys of `writeManagedLayer`

- **File:** `managed-layer.spec.ts`
- **Before:** new keys were inserted in sorted order.
- **Now:** dropped. A new key is added at the end of its object; the order a person wrote is still
  kept.
- **Why:** edits go through the documents package, whose `setKey` appends.

### "should treat removing a key from a layer that does not exist as done"

- **File:** `managed-layer.spec.ts`
- **Before:** the empty file was written with its header.
- **Now:** no file is written.
- **Why:** nothing changed, so there is nothing to write.

### "should honor an explicit conf.d directory", `removeManagedLayer`

- **File:** `managed-layer.spec.ts`
- **Now:** not ported.
- **Why:** the conf.d directory comes from `ProjectInfo.confDir`, and `confd.managed` has no remove.

### `config-inspect.spec.ts`

- **Now:** not ported.
- **Why:** path syntax is the documents package's `parsePath`; the JSON views belong to sous-plugin-cli and
  sous-plugin-inspect.

**Only imports changed:** `src/lib/env-local.spec.ts` and `src/lib/env-file.spec.ts` (`parseEnvLocal`
is now `parseEnv`; the environment type is `MutableEnvironment`, not `NodeJS.ProcessEnv`).

## sous-plugin-init

### The project scaffold tests

- **File:** `src/lib/project-scaffold/index.spec.ts` → `packages/sous-plugin-init/test/init.test.ts`, run
  through the `init` handler
- **Before:** the scaffolded config held `_vars.projectRoot` and `recipes.skills.outputs` with
  `.claude/skills`. The `json` format wrote `sous.config.json`. "should refuse to overwrite any file it
  would write" expected a refusal. Files were reported as relative paths, and the package.json outcomes
  were `present` / `added` / `absent`.
- **Now:**
  - "should write a config that loads through the real settings loader" reads the config back through
    `config-files.loader` and expects the starter target, no `_vars`, and no `.claude`.
  - The `json` format writes `sous.config.jsonc` (with comments), so its `$schema` case reads the
    commented file.
  - "should refuse to overwrite any file it would write" expects the existing file to be kept and
    listed in `kept`. The refusal stays only for a `.sous/` that already holds a main config.
  - Files are reported as absolute paths, and the package.json outcomes are `already-declared` /
    `added` / `no-package-json`.
  - The sous-managed `.gitignore` block comes from `host.gitignore`, and the sous directories get their
    READMEs from `host.directories`.
- **Why:** sous sets `projectRoot` itself (setting it is an error), and skill folders come from agent
  tool plugins, not from the starter config. The init result has a `kept` list.

## sous-plugin-update

### The registry tests

- **File:** `src/lib/self-update/registry.spec.ts` → `packages/sous-plugin-update/test/registry.test.ts`
- **Before:** used an injected `fetch`; failure messages held the hints; there was an abort-signal case.
- **Now:** the stand-in is an http service, since the fetch is `host.http.get`. Failure messages are
  the first line of the `ConfigError`, with the hints in `details` ("answered 404 Failed for <url>" with
  the registry hint in `details`; a failed request is "Could not read the list of published ...
  versions from <url>" with the reason in `details`). The abort-signal case is gone with the signal; the
  timeout is the `timeoutMs` passed to `host.http`.

### The plan tests

- **File:** `src/lib/self-update/plan.spec.ts` → `test/plan.test.ts`
- **Before:** installs carried a package manager's name. The Yarn Berry case asserted yarn's own flags.
  "unsupported-manager" carried a `manualCommand`, and its message named the manager.
- **Now:** installs carry a `package-manager` entity, so the commands in the expectations come from
  stand-in entities with the flags the real plugins use. The Yarn Berry case no longer checks yarn's
  flags (that is sous-plugin-yarn's test). "unsupported-manager" has no `manualCommand`, and its message does
  not name the manager.
- **Why:** each package manager is now its own plugin. When no plugin claims a project, sous does not
  know the manager's name or its `add` command.

### The installs tests

- **File:** `src/lib/self-update/installs.spec.ts` → `test/installs.test.ts`
- **Before:** used fake command runners and real lockfiles; tested `projectManager()`,
  `isWorkspaceRoot()`, `yarnLockVersion()` and the Plug'n'Play location cases.
- **Now:** the `findProjectInstallInfo` and `findGlobalInstalls` cases drive stand-in entities
  (`detect`, `installed`). The detection cases are not ported here. `declaredDependency()` and
  `classifyRunning()` are unchanged.
- **Why:** detecting the package manager moved to sous-plugin-npm, sous-plugin-pnpm and sous-plugin-yarn.

### The update command

- `commands/update.ts` had no spec; `test/update.test.ts` is new.

**Only formatting changed:** `src/lib/self-update/versions.spec.ts` → `test/versions.test.ts` (import
path and 4-space indentation).

## sous-plugin-github, sous-plugin-gitlab, sous-plugin-local

From `src/lib/repos/providers/*.spec.ts`, ported to `packages/sous-plugin-github`, `packages/sous-plugin-gitlab`,
`packages/sous-plugin-local` and `packages/sous-lib-repository-hosts`.

### GitlabProvider "should read the index from the instance's raw endpoint"

- **File:** → `sous-plugin-gitlab/src/host.spec.ts`, "should use the API address with the project path
  encoded"
- **Before:** `https://<host>/<group>/<repo>/-/raw/HEAD/sous.index.json`.
- **Now:** the API address with the whole project path encoded,
  `https://<host>/api/v4/projects/<group>%2F<sub>%2F<repo>/repository/files/sous.index.json/raw?ref=HEAD`.
- **Why:** for a private repository the raw address redirects to the sign-in page even with a valid
  token; the API address accepts the token.

### findGitlabToken() "should prefer GITLAB_TOKEN and fall back to the glab command line tool"

- **Before:** `glab auth token`, and any non-empty output was taken as the token.
- **Now:** `glab config get token --host <host>`, tried after `git credential fill`, only when glab is
  installed. Output is accepted only as one line with no whitespace, so help text printed with exit
  code 0 is refused.
- **Why:** glab 1.114.0 has no `auth token` subcommand; it prints its help and exits 0, so sous could
  take the help text as the token.

### findGithubToken() "should prefer GITHUB_TOKEN and fall back to the gh command line tool"

- **Before:** `gh auth token`.
- **Now:** `GITHUB_TOKEN`, then `GH_TOKEN`, then `git credential fill`, then
  `gh auth token --hostname <host>`, with the same one-line check.
- **Why:** sous now looks for a token in the same places for every host, and `GH_TOKEN` is the other
  variable gh itself reads.

### GithubProvider "should read the index from the raw host…" and "should send GITHUB_TOKEN as a bearer token"

- **Before:** the index was read from the raw host, with the token sent there when one was found.
- **Now:** with a token, sous asks the contents API
  (`api.github.com/repos/<o>/<r>/contents/sous.index.json?ref=HEAD`); the raw host is asked only with
  no token.
- **Why:** sous tries HTTP with a token first, then without. The API is the documented way to read a
  private file with a token, and it sends an ETag.

### GithubProvider / GitlabProvider "should raise a ConfigError when the host answers with an error"

- **Before:** a `ConfigError` from one fetch.
- **Now:** one `RepositoryReadError` that lists every way sous tried to read the repository, and the
  fixes.
- **Why:** sous now tries several ways in turn, and when all fail it reports each of them in one error.

### LocalProvider "should explain a directory that publishes no index"

- **Before:** one message about a directory with no index and no git.
- **Now:** the same facts come as the attempts of one read error
  (`working tree: the working tree has no sous.index.json`, `git: not a git repository …`).
- **Why:** the local host reads through the same list of attempts as every other host.

### ProviderBase write-path refusals ("should refuse every write-path call…", "providers without the proposals feature")

- **Before:** calling `fork` and the like on the local provider threw a `ConfigError`.
- **Now:** the local entity has no such methods (`proposeChange` is `undefined`).
- **Why:** the methods that write to a host are optional; only hosts with the `submit` or `proposals`
  feature have them.

### GitlabProvider features

- **Before:** `["fetch", "submit"]`.
- **Now:** `["fetch", "submit", "proposals"]`, using `glab mr list/view/update`.
- **Why:** sous-plugin-gitlab now supports merge requests as proposals.

### `requireProvider()`, `builtInProviders()`, `detectProvider()`, `assertLocalRepoDirectory()`

- **Now:** not ported. `looksLikeLocalPath()` and `resolveRepoArgument()` now take `cwd` and `home`
  instead of reading `process.cwd()` and the home directory.
- **Why:** choosing a host for a URL is `refs.locations` (sous-plugin-refs) and the repository entry's job
  (sous-plugin-recipes); checking that a path holds a repo manifest needs `formats.manifests`. Services
  never read `process.cwd()` directly.

## sous-plugin-recipes

### TrustService "should fail hard in a non-interactive run"

- **File:** `src/lib/repos/trust.spec.ts` → `packages/sous-plugin-recipes/src/part-a/**/*.spec.ts`
- **Before:** a `NonInteractiveError` whose message listed every repository and the
  `sous repo add … --trust` commands.
- **Now:** the error names `--yes` as the flag that answers the question; the repositories and
  commands (spelled with `--yes`) are its `details`.
- **Why:** questions go through the chain's `Prompter`, and every question can be answered with a flag.

### TrustService "should write the trust notice before asking"

- **File:** `src/lib/repos/trust.spec.ts`
- **Before:** the colored notice on the console.
- **Now:** the notice is reported as `notice` lines through the chain's reporter; only its wording is
  checked.
- **Why:** services never print; sous-plugin-cli decides how it looks.

### SubscriptionService unsubscribe "written in the project's own config"

- **File:** `src/lib/repos/subscription-service.spec.ts`
- **Before:** a `ConfigError` saying to remove it by hand.
- **Now:** a `SousError` that also names `sous subscription disable <ref>`.
- **Why:** there are now `subscription enable` and `subscription disable` commands.

### SubscriptionService re-reading `conf.d/510-subscriptions.jsonc`

- **File:** `src/lib/repos/subscription-service.spec.ts`
- **Before:** tests relied on the 510 layer overriding a later layer.
- **Now:** not ported. A later layer's `enabled: false` now wins, and `subscription enable` warns that
  it does.
- **Why:** re-reading the 510 layer after the merge meant a later layer could not switch a subscription
  off. Sous now always reads the built config.

### RecipeStore gc

- **File:** `src/lib/repos/store/recipe-store.spec.ts`
- **Now:** the report also has `dryRun`, and `maxBytes` and `keep` default to `store.maxBytes` and this
  project's pins.
- **Why:** that is how `StoreGcReport` and `StoreGcOptions` are defined.

### catalog `describeRecipe` and `describeNamespace`

- **File:** `src/lib/repos/catalog.spec.ts`
- **Before:** took a ref string and resolved it inside.
- **Now:** take the repository and key already found; matching a ref is `findInCatalog`, over readings
  from `refs.resolver`. `contents[].destinations` is `[]`.
- **Why:** resolving refs is sous-plugin-refs' job, and where each kind of file lands is the job of
  sous-plugin-skills and sous-plugin-memories.

### locked-recipes `listLockedRecipes`

- **File:** `src/lib/repos/locked-recipes.spec.ts`
- **Now:** not ported.
- **Why:** the active recipes are the `active-recipe` entities that `recipes.fetch` adds;
  `recipes.active` lists them and says why each other locked recipe is skipped. Only recipes reached
  from subscriptions switched on on this machine are active.

### update-plan.spec (`formatUpdatePlan`)

- **Now:** not ported here.
- **Why:** it formats output for the terminal, so it belongs with the views; `recipe.update` returns
  the plan as data.

### lock-service "diff … lines"

- **File:** `src/lib/repos/lock-service.spec.ts` → `packages/sous-plugin-recipes/src/part-b/**/*.spec.ts`
- **Before:** `diff().lines`.
- **Now:** the lines come from `describeLockDiff(diff)`.
- **Why:** `LockDiff` has no `lines`; wording is presentation.

### lock-service "restore … throws when the index does not offer the version"

- **File:** `src/lib/repos/lock-service.spec.ts`
- **Before:** a throw.
- **Now:** the failure is listed in `RestoreReport.failed`.
- **Why:** `RestoreReport` has a `failed` list.

### lock-service restore with no keys

- **File:** `src/lib/repos/lock-service.spec.ts`
- **Before:** every pin was restored.
- **Now:** only the pins in force here, those reached from the subscriptions switched on.
- **Why:** a switched-off subscription downloads nothing on this machine, and subscriptions sous adds
  itself follow the same rule.

### resolver `missingManifests`

- **File:** `src/lib/repos/resolver.spec.ts`
- **Now:** the field is `unreadable`.
- **Why:** that is the name the service gives it.

### index-cache, seed and core-recipe "warns …"

- **File:** `src/lib/repos/providers/index-cache.spec.ts`, `src/lib/repos/seed.spec.ts`,
  `src/lib/repos/core-recipe.spec.ts`
- **Before:** a console warning.
- **Now:** a `problem` field on a stale lookup, an `onMismatch` callback, or `skippedBecause`.
- **Why:** services never print.

### core-recipe tests about the repository's own lockfile pin and the npm `files` list

- **File:** `src/lib/repos/core-recipe.spec.ts`
- **Now:** not ported.
- **Why:** they test the published package, not the plugin.

### namespace-resolver "should refuse a recipe the project does not subscribe to" (`projectScope`)

- **File:** `src/lib/repos/namespace-resolver.spec.ts`
- **Before:** project templates could not address a recipe the project does not subscribe to.
- **Now:** dropped. Project templates may address every active recipe.
- **Why:** the real resolver never set `projectScope`, and only active recipes are known to it.

### `formatNamespaceProblem()`

- **File:** `src/lib/repos/namespace-resolver.spec.ts`
- **Now:** not ported here.
- **Why:** describing a failed include is sous-plugin-compiler's job.

### git-clone `repoNameFromUrl` and "recognize clonable forms"

- **File:** `src/lib/repos/git-clone.spec.ts`
- **Now:** `repoNameFromUrl` is dropped (the function no longer exists). "recognize clonable forms" is
  split into `looksLikeRepoUrl` (URL and SCP forms) and `looksLikeLocalPath` (paths).
- **Why:** the link intent tells paths and URLs apart before either is used.

### links `applyManagedIgnoreBlock`

- **File:** `src/lib/repos/links.spec.ts`
- **Now:** not ported; `ensureLocalFilesIgnored` is tested through `host.gitignore`.
- **Why:** the sous-managed `.gitignore` block belongs to `host.gitignore` (sous-plugin-host).

### recipe-config-layers "listRecipeConfigLayers reads the lockfile and store"

- **File:** `src/lib/repos/recipe-config-layers.spec.ts`
- **Before:** read the lockfile and the store.
- **Now:** `readRecipeConfigLayers` reads the `active-recipe` entities.
- **Why:** `recipes.fetch` finds the recipes, and config layers come only from active ones.

## sous-plugin-compiler

Compiling, includes, the state file, tags and filters, and pruning, ported to
`packages/sous-plugin-compiler`. Every compile test now goes through a real engine and `compiler.compile`,
with targets in the config (`compilation.targets`). An output's variables are its `_vars`, an alias is
`_aliases` or a `hash-name` entity, the include scope is `_vars`, and the namespace resolver is the
`compiler.namespace-resolver` service. Messages are read from the chain's reporter, not `console`.

### Unrendered `.tpl.` warnings: "should warn and name the file when a .tpl. source is written with no vars", "should fail the compile for an unrendered .tpl. file when strict is set", "should not warn when the output has an empty vars object", "should not warn for a non-.tpl. source written with no vars"

- **File:** `src/test/integration/compilation.test.ts` → `test/compilation.test.ts`
- **Before:** a `WITHOUT BEING RENDERED` warning for an output with no `vars`.
- **Now:** removed.
- **Why:** every output now renders with its scope. The old code noted that a config build could never
  reach this case (only hand-built `CompilationConfig`s could), so the warning and its check are gone.

### "should treat a warning as an error in strict mode and carry on" and "should leave a warning a warning without strict mode"

- **File:** `src/test/integration/compilation.test.ts` → `test/compilation.test.ts`
- **Before:** used the unrendered-template warning.
- **Now:** use the other compile warning, an `entryGlob` that matches nothing.
- **Why:** the old warning no longer exists. An empty glob was a plain printed warning before; it is now
  a compile warning, so `strict` fails on it.

### "should error when includeSourceComments is a non-boolean value"

- **File:** `src/test/integration/compilation.test.ts` → `test/compilation.test.ts`
- **Before:** a `must be a boolean` message from the compile.
- **Now:** building the config fails, naming `compilation.includeSourceComments`. "should not error
  when includeSourceComments is present but undefined" is covered by the default.
- **Why:** plugins register their config keys with a schema, and the `compilation` key's schema checks
  the value when the config is built.

### "should write a state file…" and "should record newly created output directories…"

- **File:** `src/test/integration/compilation.test.ts` → `test/compilation.test.ts`
- **Now:** also expect each entry's `target` and `origin`, and every directory level created.
- **Why:** the state file now records which recipe each file came from.

### The circular include test

- **File:** `src/test/integration/compilation.test.ts` → `test/compilation.test.ts`
- **Before:** only "does not throw".
- **Now:** also expects the compile to fail with `Circular dependency detected`.

### `inferGlobBase` and the `destinationDir`/`globBase` tests

- **File:** `src/lib/markdown-compiler.spec.ts` → `src/paths.spec.ts`
- **Now:** the `inferGlobBase` tests are gone; the `destinationDir`/`globBase` tests check
  `resolveOutputPath` directly.
- **Why:** finding a glob's static base is `host.globs.staticBase`, tested in sous-plugin-host.

### The include resolver tests

- **File:** `src/lib/include-resolver.spec.ts` → `src/includes.spec.ts`
- **Now:** unchanged expectations, through adapters over `planInclude`/`resolveIncludeFiles`.
  "substituteVars()" is gone. The `~/` test passes the home directory in instead of setting
  `process.env.HOME`. `buildAliasMap` takes a `substitute` function instead of a scope.
- **Why:** replacing `${var}` is sous-plugin-variables' job, and services never read `process.env`.

### The include containment tests

- **File:** `src/lib/include-resolver.containment.spec.ts` → `src/includes.containment.spec.ts`
- **Now:** unchanged; the resolver is the static one in `test/namespace-resolver.ts`.
- **Why:** that static resolver was only ever used by tests, so it moved out of the source.

### The state file tests

- **File:** `src/lib/state.spec.ts` → `src/state.spec.ts`, `src/writer.spec.ts`
- **Before:** tested `hashFile`, `recordDirCreation` and `didSousCreateDir`; `StateService.load()` gave
  `null` for a missing or broken file; `deleteTrackedFiles`; `getFilePath()` fell back to
  `process.cwd()`.
- **Now:** the first three are gone (the writer records directories itself). `StateService.load()` gives
  an empty state. `deleteTrackedFiles` is `compiler.writer`'s `remove()`, which also refuses untracked
  files. The `process.cwd()` fallback is gone, and the path tests are in `test/prune.test.ts`.
- **Why:** services never read `process.cwd()`.

### Prune and `resolveStateFilePath`

- **File:** `src/test/integration/build-service.test.ts` → `test/prune.test.ts`
- **Before:** any file under an active `destinationDir` was kept.
- **Now:** same expectations through `compiler.prune`, but a prune counts outputs file by file, so a
  glob target's output whose source is gone is pruned too.

### Include globs, aliases, namespaces and the get-files tag

- **File:** `src/test/integration/{include-globs,alias-includes,alias-render,namespace-includes,get-files-tag}.test.ts`
  → `test/includes.test.ts`
- **Now:** same expectations. `#lib` aliases are `hash-name` entities.
  - "should refuse a user alias that starts with # or ~" expects the config build to fail (the
    `_aliases` schema).
  - "should resolve a repo-qualified, differently cased recipe reference" is not ported.
  - "should prefer the exact spelling of a recipe name" runs against the static test resolver.
- **Why:** the case rules for recipe names belong to the real namespace resolver in sous-plugin-recipes.

### The entry glob alias tests

- **File:** `src/test/integration/entry-glob-aliases.test.ts` → `test/targets.test.ts`
- **Now:** same, except "should expand alias entryGlobs in the watch config" is not ported, and
  `#project` comes from sous-plugin-refs' `hash-name` entity instead of a `_vars.projectRoot` override.
- **Why:** the watch settings are sous-plugin-build's, and sous sets `projectRoot` itself.

### resolveCompilation()

- **File:** `src/lib/settings.spec.ts` → `test/targets.test.ts`
- **Before:** "should throw when a target has both…/neither…" threw from `resolveCompilation`; "should
  return null when project has no compilation config" expected `null`.
- **Now:** the first expects the config build to fail (the schema); the second expects the schema's
  defaults.

### Tags, filters and their helpers

- **File:** `src/templating/{tags,filters,lib}/*.spec.ts` → `src/liquid/*.spec.ts`
- **Now:** unchanged expectations. `registerShowVarsTag(engine)` and the rest are shims in
  `test/liquid.ts` that register the `liquid-tag`/`liquid-filter` entities. The "very probably a
  secret" cases use a stand-in of `variables.secrets`. (`src/templating/init-liquid-engine.spec.ts`
  went to sous-plugin-liquid; see above.)

## sous-plugin-authoring

From `src/lib/repos/release/*.spec.ts`, `src/lib/repos/contribute.spec.ts`,
`src/lib/repos/scaffold/index.spec.ts` and `src/test/integration/repo-{release,submit,contribute}.test.ts`,
ported to `packages/sous-plugin-authoring`.

Every module now takes the services it uses (`git.runner`, the format parsers, `formats.recipe-hash`,
`refs.*`, `variables.names`, `repository-host` entities) as one bundle, so the specs call
`validateRepo(tools, dir)`, `buildIndex(tools, git, options)` and so on, with stand-ins of those plugins
in `test/support/standins.ts`. Expectations are otherwise unchanged, except for these.

### "isCommittedAndUnchanged() should be true only for a tracked path with no pending changes"

- **File:** `git-state.spec.ts` → `src/shared/git.spec.ts`
- **Now:** not ported.
- **Why:** nothing used the function.

### "hasCommitIdentity()"

- **File:** `git-state.spec.ts` → `src/shared/git.spec.ts`
- **Before:** failed through a stand-in `CommandRunner`.
- **Now:** fails through a stand-in `GitRunner`.

### "readIndexFile() should throw a readable error for an index that does not validate"

- **File:** `index-builder.spec.ts`
- **Before:** the message matched `/repo index/`.
- **Now:** it matches `/sous\.index\.json/`.
- **Why:** the wording is the index parser's (sous-plugin-formats), which names the file.

### The settle tests, and "should fail on a tie, naming the /* form"

- **File:** `settle.spec.ts`
- **Before:** indexes were served by a fake `fetch` behind the old providers. The tie test expected the
  canonical spellings `gitlab://a/b/c/-/d/*` and `gitlab://a/b/-/c/d`.
- **Now:** indexes come from an injected index reader; reading through a host is tested on its own
  (`readIndexThroughHost()`, new). The tie test checks the `/*` form and the "each of these publishes
  it" list.
- **Why:** writing the canonical spelling of a ref is sous-plugin-refs' job.

### The submit service tests

- **File:** `submit-service.spec.ts` → `src/submit/submit.spec.ts`
- **Before:** used the old provider; result fields `provider`, `usedFork`, `url`, `committed` (paths)
  and `changelog.compared`. "should refuse a new proposal without a title when nothing can ask"
  expected `/needs a title/`.
- **Now:**
  - The host is a stand-in `repository-host` entity, the questions go to a `Prompter`, and notices and
    warnings to a `BufferedReporter`.
  - Fields renamed: `provider` → `host`, `usedFork` → `fromFork`, `url` → `proposal.url`,
    `committed` → `committedPaths`. `changelog` is the rendered Markdown, so "should say so when there
    is no upstream branch" checks for "could not compare this change" instead of
    `changelog.compared === false`.
  - The no-title test expects `/--title/`, the flag the non-interactive error names.
  - "should spawn nothing but git of its own accord" now holds by construction (host commands are
    entity methods) and only checks that git ran.
- **Why:** these are the field names of the service's result. Every question can be answered with a
  flag, so the error names the flag.

### The submit question tests

- **File:** `submit-questions.spec.ts`
- **Now:** not ported as such. The questions are asked through the chain's `Prompter` with
  `answeredBy` (`--title`, `--body`, `--yes`, `--next-branch`), covered by `submit.spec.ts`.
  `--next-branch <name>` (new) answers the "continue on a new branch" question.

### The submit checkout tests, and "should use a clone that is no longer linked, and say so"

- **File:** `submit-checkout.spec.ts` → `src/submit/checkout.spec.ts`
- **Now:** rewritten against a `recipes.links` stand-in. The no-longer-linked test is not ported.
- **Why:** where `repo link` clones is sous-plugin-recipes' business, and `recipes.links` does not expose it.

### The contribute tests, and "locatorArgs()"

- **File:** `contribute.spec.ts` → `src/contribute/{contribute,pending}.spec.ts`
- **Before:** steps ran as oclif argv; "locatorArgs()" passed the config-locating flags on.
- **Now:** steps are intents run with `ctx.run`, so `startStep`/`submitStep`/`unlinkStep` are checked by
  their input and by `commandLine()`. "locatorArgs()" is not ported.
- **Why:** chained intents share the chain's config, so the config-locating flags no longer need
  passing on.

### "should write every file a new repository needs" and "should write a release workflow that checks pull requests and publishes merges"

- **File:** `scaffold/index.spec.ts` → `src/scaffold/scaffold.spec.ts`
- **Before:** expected `.github/workflows/sous-release.yml`, and a test of the release workflow.
- **Now:** with no host named or found, no CI file. The workflow test is replaced by "should write the
  CI files of the host it is given" and two tests for picking the host.
- **Why:** core features must not depend on one host. The GitHub workflow belongs to sous-plugin-github
  (`scaffoldFiles`).

### The repo release tests

- **File:** `src/test/integration/repo-release.test.ts` → `src/release/release.spec.ts`
- **Before:** ran in a child process. Included "should accept --non-interactive and refuse to publish,
  naming --yes" and the `repo submit` cases.
- **Now:** the same cases through the handler, each on its own repository. The `--non-interactive` test
  is covered by "should refuse to publish with nothing to ask and no --yes". The `repo submit` cases are
  in `submit.spec.ts`.

### The repo contribute and repo submit tests

- **File:** `src/test/integration/repo-contribute.test.ts`, `repo-submit.test.ts`
- **Now:** covered by `contribute.spec.ts` (through a stand-in intent runner) and `submit.spec.ts`. The
  `gh` stand-in script is now a stand-in host entity.

## sous-plugin-memories

### "the #memories view"

- **File:** `packages/sous-plugin-memories/test/plugin.test.ts`
- **Before:** `view.bases(ctx)` returned `[]`.
- **Now:** `view.bases` is `undefined`.
- **Why:** sous-plugin-refs' `hash-name` schema refuses a name with both `bases` and `view`, so the
  `#memories` entity has only `view`. Without this change, an engine with every built-in plugin failed
  to start.

## sous

### `repo add --provider` in the command inventory

- **File:** `packages/sous/test/fixtures/command-inventory.json`
- **Before:** `--provider` was an option flag whose choices included `github`, `gitlab` and `local`.
- **Now:** `--provider` is a string flag.
- **Why:** `--provider` now takes the id of any loaded `repository-host` entity, including a plugin's
  own host, which is the more versatile choice. The hosts load after `repo.add`'s input schema is
  fixed, so the schema cannot list them; `repo.add` checks the value against the loaded hosts and names
  them when it is not one. `github`, `gitlab` and `local` work as before.

## Switch-over: the old CLI tests

### Where the old CLI tests went

- **File:** `src/test/integration/*.test.ts` (every test that runs the CLI as a process) →
  `packages/sous/test/integration/`; their helpers → `packages/sous/test/utils/`; the recipe-repository
  fixture → `packages/sous/test/fixtures/recipe-repos/`.
- **Before:** each test ran `bin/run.js`, the old oclif CLI, and imported a few helpers from `src/lib`
  (the version, the gitignore markers, the file-format parsers, the managed-layer reader, the store
  hash).
- **Now:** each test runs the bundled bin, built once per test run by `test/global-setup.ts` (into a
  directory of its own, so test runs side by side never overwrite each other's bin). The helpers come
  from the packages (`@sous-io/sous-plugin-formats` for the hash and the parsers, sous-plugin-host for the
  gitignore markers) or from small files in `test/utils/` (`package-info.ts` for the version,
  `managed-layer.ts` for reading a `conf.d` layer). `whole-build.test.ts` works out a local
  repository's identity itself instead of calling the old provider code. The `env` objects are typed
  as `NodeJS.ProcessEnv`, since the package type-checks its tests and the old repository did not.
- **Why:** these tests are the safety net of the switch-over, and the old code they reached into is
  deleted. `SOUS_BUDGETS=off` is set for them: time-budget warnings would make the output they check
  depend on how busy the machine is.

### "should print the version" (the bin test)

- **File:** `packages/sous/test/bin.test.ts`
- **Before:** expected the output to start with a digit.
- **Now:** accepts a leading `v`.
- **Why:** sous prints `v0.2.34`, as the old CLI did.

### findProject()

- **File:** `packages/sous/src/project.spec.ts`
- **Before:** "should accept a .sous directory without a config file" expected a bare `.sous/` to be a
  project.
- **Now:** "should pass over a .sous directory without a config file, and a .sous file": discovery
  keeps walking up past a `.sous/` that holds no config file, as the old CLI did. New tests cover
  `--config`, `SOUS_CONFIG`, `SOUS_DIR` and `--sous-confd`.
- **Why:** the user-level sous directory (`~/.sous`) has no config file and is not a project; the old
  rule kept it from being taken for one.

### projectRoot in _vars

- **File:** `packages/sous-plugin-variables/test/plugin.test.ts` ("should refuse projectRoot in the root
  _vars"), `packages/sous-plugin-variables/src/resolve-block.spec.ts`
- **Before:** `_vars.projectRoot: "${sousDir}/.."` failed the build.
- **Now:** a value other than the one sous sets is refused when the scope resolves; writing it the way
  sous sets it is accepted and ignored. A new test covers the accepted case.
- **Why:** every config the old `sous init` wrote holds that line, and so do the old CLI tests'
  fixtures; refusing it would break every existing project.

### Contributors that read sous.entities directly

- **File:** `packages/sous-lib-core/test/config-loop.test.ts`
- **Before:** "should warn when a contributor reads sous.entities directly" expected a warning.
- **Now:** "should note, at the debug level, ..." expects a debug message and no warning.
- **Why:** the note is for the plugin's author. As a warning it printed on every command (the recipe
  store's setup reads the pointer-file entities), which users can do nothing about.

### The contributor budget

- **File:** `packages/sous-lib-core/test/timing.test.ts`
- **Before:** a contributor's default budget was 50ms.
- **Now:** 100ms.
- **Why:** the built-in core-recipe contributor measured 50–80ms on ordinary runs, so 50ms warned on
  nearly every command.

### package-identity: the package name

- **File:** `packages/sous-plugin-host/src/package-identity.spec.ts`
- **Before:** found the package under `@sous-io/sous` and `@sous-io/sous-next`.
- **Now:** only `@sous-io/sous`.
- **Why:** packages/sous is now the published `@sous-io/sous`; the temporary name is gone.

## Switch-over: vars

### Error messages read from standard error (vars commands)

- **File:** `packages/sous/test/integration/vars-commands.test.ts` ("should fail without a terminal…",
  "should resolve the name it is asked about at every scope", "should fail on an ambiguous name…",
  "should narrow by repository, namespace and variable flags", "should refuse a name that matches
  nothing", "should report a malformed definitions file readably", "should refuse a definition with no
  description and no example")
- **Before:** looked for the error message on standard output.
- **Now:** looks for it in standard output and standard error together. The exit codes and wording it
  checks are unchanged.
- **Why:** the old CLI printed errors on standard output; the new one prints them, and its progress
  notes, on standard error, so they never mix with a command's result.

### Messages the vars unit tests check

- **File:** `packages/sous-plugin-recipe-answers/test/plugin.test.ts` ("should narrow to one recipe, and to a
  namespace"), `packages/sous-plugin-recipe-answers/src/definitions.spec.ts` ("should report an invalid file
  with the file and the field")
- **Before:** expected "Nothing this project's recipes define matches 'nothing'", and a problem line
  "type: is required".
- **Now:** expect "Nothing called 'nothing' was found" and "- variables[0].type: is required", under
  "Invalid variable definitions file at …".
- **Why:** the plugin now words these errors as the old CLI did, which the old CLI tests check. The
  engine in `plugin.test.ts` is also given a project, since the vars commands now need one, as before.

## Switch-over: authoring (repo release, repo submit, repo contribute)

- **Tests:** `packages/sous/test/integration/repo-release.test.ts` and `repo-submit.test.ts`, every
  assertion about what a run printed.
  - **Before:** they read standard output alone (`result.stdout`).
  - **Now:** they read both streams together (`result.output`, standard output then standard error).
  - **Why:** the new CLI reports a command's progress (the checks, the plan, each step, what to do
    next) through the reporter, which writes to standard error so it never mixes with `--json`
    output. The old CLI printed the same lines on standard output. The words are unchanged.
- **Test:** `repo-contribute.test.ts`, "should link the repository on a generated branch".
  - **Before:** exactly one banner in the output.
  - **Now:** at most one banner.
  - **Why:** the new CLI prints the banner only on a terminal, and the test runs with none. What the
    test guards (a chained run never prints a second banner) still holds.
- **Test:** `sous-plugin-authoring/src/contribute/contribute.spec.ts`, "should say which steps completed
  when one fails".
  - **Before:** the failure said "this step failed" and "What had already been done:".
  - **Now:** it says "The contribution stopped", "Failed step: ..." and "These steps had completed
    before it, and no later step ran:", as the old command did.
  - **Why:** the new wording was brought back to the old command's, which the old CLI test checks.

## Switch-over: config and inspect (config show, get, validate)

- **Test:** `packages/sous-lib-core/test/order-and-stages.test.ts`, the unknown top-level key message.
  - **Before:** `mystery: Not a known config key. (set by confd/610-mac.jsonc)`.
  - **Now:** `mystery: Not a known config key; likely a typo. (set by confd/610-mac.jsonc)`.
  - **Why:** the old CLI said an unknown key was "likely a typo", and the old `config validate` test
    checks for that word.
- **Test:** `packages/sous-plugin-inspect/src/inspect.spec.ts`, "should read config files as written".
  - **Before:** the files were read straight from disk.
  - **Now:** the test adds a stand-in `config-files.loader`, because `--raw` now reads each file
    through it (the same text the build used).
- **Test:** `packages/sous-plugin-inspect/src/inspect.spec.ts`, "should report issues and name the
  contributor".
  - **Before:** a good config gave exactly `{ ok: true, issues: [] }`.
  - **Now:** it gives at least that; the result also carries a summary (the config file, how many
    files were read, the targets and the tools), which `config validate` prints, as the old command
    did.
- The old CLI tests in `config-commands.test.ts`, `multi-source-e2e.test.ts` and
  `overrides-e2e.test.ts` were not changed.

## Switch-over: setup (init, update, the hand-off)

### `sous init`, through the CLI

- **File:** `packages/sous/test/integration/init-command.test.ts`
- **Before:** "should set the project up" expected `pinned: core/sous-skills at version X` on
  standard output. "should write a JSON config" expected `--format json` to write
  `.sous/sous.config.json` and read its `$schema` with `JSON.parse`.
- **Now:** the `pinned:` line is looked for on standard output and standard error together. The JSON
  case expects `.sous/sous.config.jsonc` and reads `$schema` out of the text.
- **Why:** the first build reports its progress (the lockfile pins among it) on standard error, as
  every build now does. The `json` format writes JSON with comments under the `.jsonc` name (see
  "sous-plugin-init" above).

### `sous init`, the plugin tests

- **File:** `packages/sous-plugin-init/test/init.test.ts`, `packages/sous-plugin-init/test/index.test.ts`
- **Before:** five cases assumed the default format was `json` (`sous.config.jsonc`), and the format
  list was `["json", "js"]`. "should keep files that already exist" and "should write nothing on a dry
  run" expected the handler to report "Kept ..." and "Nothing was written".
- **Now:** the cases about the JSON config pass `format: "json"`; the failed-build case looks for
  `sous.config.js`; the format list is `["js", "json"]`. The two notices are no longer expected from
  the handler: the `init` view prints the files written, kept or planned (relative to the project,
  as `wrote .sous/sous.config.js` and `[Dry Run] would write ...`) and the dry run notice.
- **Why:** `js` (`sous.config.js`) is the default again, as in the old CLI. The file list moved to the
  view so it reaches standard output in the old wording.

### `sous update`, through the CLI

- **File:** `packages/sous/test/integration/update-command.test.ts`
- **Before:** with no terminal, expected `Error: Sous has to ask "Update the global install from
  0.2.30 to 0.2.34?"` and `pass '--yes'`.
- **Now:** expects `Error: sous needed to ask "Update the global install from 0.2.30 to 0.2.34?"` and
  `Pass --yes`.
- **Why:** a question that cannot be asked is one error for every command now (sous-plugin-api's
  `NonInteractiveError`), with that wording. The exit code (1) and what it names are the same.

### `update`, the plugin tests

- **File:** `packages/sous-plugin-update/test/update.test.ts`, `test/helpers.ts`
- **Before:** expected the handler to report "Nothing was installed" (dry run) and "There is no
  install of sous here", and the build result to be exactly `{ result, directory, exitCode }`.
- **Now:** those two messages are printed by the `update` view (the handler reports only each command
  as it runs, failures, and the plan a question is about); the build result also holds the command
  that ran. The stand-in context has an `engine` with `configError`. New: a case for a config this
  copy could not load (`configProblem` in the result).
- **Why:** the view prints the old layout on standard output (command variables with the registry,
  the plans, the commands that ran, the summary), so the handler no longer repeats it.

### The `init` and `update` views

- **File:** `packages/sous-plugin-cli/src/views/domains/setup.spec.ts`
- **Before:** the `init` dry run printed only the `package.json` notice; with no plans `update`
  printed nothing; "Then builds" said only "yes".
- **Now:** the `init` view lists the files (`wrote`, `kept`, `[Dry Run] would write`) and the dry run
  notice; `update` opens with the command variables, says when there is nothing to update, names the
  build directory ("yes with the new copy, in /p"), shows the commands that ran, and warns about a
  config it could not load. New cases cover the warning, the notices and a Plug'n'Play location.
- **Why:** the old commands printed all of this on standard output.

## Switch-over: the CLI front end (help, usage errors, exit codes)

The help screen and usage errors went back to the old CLI's layout and words, so
`packages/sous/test/integration/help-and-flags.test.ts` passes unchanged. The new front end's own
tests had been written against the first new layout, and were brought in line:

### Help layout

- **Files:** `packages/sous-plugin-cli/test/cli.test.ts` (help cases), `packages/sous/test/bin.test.ts`
- **Before:** expected `Usage:\n  sous namespace list [<repository>] [flags]`, `Commands:`,
  `Aliases:\n  sous render`, `Examples:` and `<repository>` as the argument name.
- **Now:** expect `USAGE\n  $ sous namespace list [REPOSITORY] [flags]`, `TOPICS` and `COMMANDS`
  (a group's commands listed by their full words, `repo add`), `ALIASES\n  $ sous render`,
  `EXAMPLES` and `REPOSITORY`.
- **Why:** the old CLI's help used these section titles and upper-case argument names, and the
  old tests (help-and-flags, repo-release, vars-commands, repositories) look for them.

### Usage error wording

- **Files:** `packages/sous-plugin-cli/test/cli.test.ts` (mistakes, extra arguments, schema problems),
  `packages/sous-plugin-cli/src/parse.spec.ts`
- **Before:** `There is no flag --priorty. Did you mean --priority?`, `--name needs a value.`,
  `"sous namespace list" takes at most 1 argument, but was also given "b".`, and a bad `--mode`
  choice reported as `The input to "repo.add" is not valid.` with `--mode:` and `<url>:` lines.
- **Now:** `Nonexistent flag: --priorty` with `Did you mean --priority?` under it, `Flag --name
  expects a value`, `Unexpected argument: b` with the "takes at most 1 argument" line under it,
  `Expected --mode=maybe to be one of: trusted, untrusted`, and `Missing 1 required arg:` naming the
  argument. Each is followed by the command's help on standard error, exit code 2.
- **Why:** these are the old CLI's (oclif's) words, which the old tests expect.

### A question that cannot be asked exits 1

- **Files:** `packages/sous-plugin-cli/test/cli.test.ts` ("should fail a question it cannot ask"),
  `packages/sous-plugin-cli/src/errors.spec.ts`, `packages/sous-plugin-api/src/errors.spec.ts`
- **Before:** `NonInteractiveError` exited 2, and the CLI printed only the error.
- **Now:** it exits 1, and the command's help follows the error on standard error.
- **Why:** the old CLI exited 2 only for command lines it could not parse, and printed the help under
  a question it could not ask. Bad input (`InputError`) still exits 2.

## Switch-over: build

### `memories-view.test.ts`: the project builds `CLAUDE.md`, not `OUT.md`

- **File:** `packages/sous/test/integration/memories-view.test.ts`
- **Before:** the project built its one output to `OUT.md`, and the tests read that file.
- **Now:** the project builds its one output to `CLAUDE.md`, and the tests read that file. The checks are the same.
- **Why:** Claude Code now has a memory target: unless a project builds `CLAUDE.md` itself, sous writes a `CLAUDE.md`
  holding every memory. With the output at `OUT.md`, that file included every memory, so the warning about memories
  no output includes rightly stayed silent. A target from the project's own config now wins over a plugin's
  target for the same file, so building `CLAUDE.md` puts the test back where it was: memories reach the output only
  through include lines, and the warning names the rest.

### `launch-passthrough.test.ts`: the official repository is switched off

- **File:** `packages/sous/test/integration/launch-passthrough.test.ts`
- **Before:** the config named only the tools; the old `sous launch --no-build` never read recipes.
- **Now:** the config also sets `repos: { "sous-recipes": { enabled: false } }`. The checks are the same.
- **Why:** every command now reads the recipes while it builds the config, so the test reached GitHub. Launching
  must not depend on the network.

### Unincluded-memory warning cases from `src/test/integration/memories-warning.test.ts`

- **File:** `packages/sous-plugin-build/test/build.test.ts` and `packages/sous-plugin-build/src/report.spec.ts`
- **Before:** drove the old build service with a stand-in store.
- **Now:** the full-build, included-memory, partial-build and failed-compile cases run the `build` intent with
  stand-ins; the wording case checks `unincludedMemoriesMessage()`.
- **Why:** the check moved from the old build service into sous-plugin-build.

## Switch-over: repos and links

### `repo-commands.test.ts`: "should link an existing checkout by path"

- **File:** `packages/sous/test/integration/repo-commands.test.ts`
- **Before:** `.sous/repos/` held `.gitignore`, `AGENTS.md`, `CLAUDE.md` and `README.md`, and `AGENTS.md` pointed at the README.
- **Now:** it holds `.gitignore`, `CLAUDE.md` and `README.md`; the `AGENTS.md` check is gone.
- **Why:** pointer files now come from plugins: each harness that reads its memory file in any directory adds
  one. Claude Code (`CLAUDE.md`) is the only built-in harness that does, so no `AGENTS.md` is written.

### `src/test/integration/per-file-rendering.test.ts` (10 cases)

- **File:** `packages/sous-plugin-compiler/test/compilation.test.ts`, "per-file Liquid rendering"
- **Before:** drove the old `CompilationService` class, read its console output, and called `includedFiles()`.
- **Now:** run `compiler.compile` with the real Liquid, variables and host plugins; an output's variables are its
  `_vars`; "unchanged" is read from the result's `action`, and the files read from its `included`. Nine cases
  check the same things. The tenth, "should name a .tpl. child that could not render for lack of vars", now checks
  that such a child renders (an unknown variable gives an empty value) with no warning.
- **Why:** the old class is gone, and every output now has the project's variables, so the unrendered `.tpl.`
  warning was removed (see "Unrendered `.tpl.` warnings" above).

## Switch-over: setup (the hand-off)

### The hand-off to a project's own sous, through the CLI

- **File:** `packages/sous/test/integration/project-install-e2e.test.ts`
- **Before:** the project copy was made with `npm pack` at the repository root and extracted into a
  project's `node_modules`; its bin was `bin/run.js`, and "Invoked install" named the repository
  root.
- **Now:** the project copy is the published package's layout built in place: the bundle
  (`scripts/bundle.mjs` into `<copy>/dist/bin.js`), `packages/sous/package.json` with its version
  relabelled, the packaged core recipe and `packages/sous/node_modules` (both symlinked). Its bin is
  `dist/bin.js`, and "Invoked install" names `packages/sous`.
- **Why:** the published package is `packages/sous` now; the repository root is a workspace named
  `sous-workspace`, which the hand-off rightly refuses as not being sous. Building the copy directly
  keeps the test from running the package's `prepack` (which copies files into `packages/sous` while
  other tests run). The cases themselves are unchanged.

### The hand-off, the unit tests

- **File:** `src/lib/project-install.spec.ts` → `packages/sous/src/hand-off.spec.ts`
- **Before:** tested `src/lib/project-install.mjs`; `planHandoff` and `handOffToProjectInstall` could
  be called without `argv`.
- **Now:** the same cases against `src/hand-off.ts`, each passing `argv: []` where it passed none. New:
  `resolveOwnRoot()` finds the invoked install's package root above the bin's directory.
- **Why:** the module is TypeScript now and `argv` is required.

## Switch-over: release tooling

- `packages/sous/test/integration/sync-core-version.test.ts`: the fixture repository wrote its
  version into a `package.json` at its root. It now writes it into `packages/sous/package.json`,
  because the repository root is a private workspace root and the published sous package lives
  there; the script reads the version from that file. The "no package.json" test still expects
  the same message, now about that path. One test was added: every other
  `packages/<name>/package.json` is set to the same version (only its `version` value changes),
  and a package already at it is left byte for byte, because every workspace package is released
  at one version and `pnpm pack` writes sous-plugin-api's version into the published sous's dependency.

## Switch-over: subscriptions and catalog

- **`repositories.test.ts`, "should ask about an untrusted repository a dependency needs" and
  "should write nothing when the confirmation is declined"**
  - **Before:** drove the old in-process `SubscriptionService` with injected `ask` and `write`
    functions; the plan question was `Proceed?`.
  - **Now:** they run the `subscription.add` intent in process, with every built-in plugin and a
    prompter that answers from a function (`test/utils/in-process.ts`), and read what the chain
    reported. The plan question is `Subscribe to 'workflow/needs-partials'?`. What they check is
    unchanged: the repository is named with its URL and identity, declining writes nothing.
  - **Why:** the service class is gone; the intent is what every front end runs.
- **`repositories.test.ts`, "should add a repository with --trust ...", and `core-namespace.test.ts`,
  "should explain the directories it created under the user-level sous directory"**
  - **Before:** each directory sous made held `README.md`, `AGENTS.md` and `CLAUDE.md`.
  - **Now:** `README.md` and `CLAUDE.md`; the `AGENTS.md` checks are gone.
  - **Why:** pointer files come from the harnesses now (see the `repo-commands.test.ts` entry above);
    only Claude Code adds one.
- **`repositories.test.ts`, "should restore a fresh clone", "should subscribe to a recipe named by a
  bare name", "should take the first candidate with --accept-first", "should build the project as
  part of adding and removing a subscription", "should leave the outputs untouched with --no-build"**
  - **Before:** looked for "Restoring recipes", the resolved ref and "Building the project" on
    standard output.
  - **Now:** on standard output and standard error together.
  - **Why:** a build and a ref resolution report as they go through the reporter, on standard error,
    as every command now does (see the authoring entry above). The words are unchanged.
- **`recipe-trust.test.ts`, "should refuse a recipe config layer that tries to add a tool command"**
  - **Before:** `tools` was absent from `config show`.
  - **Now:** `tools` is absent or `{}`.
  - **Why:** the `tools` key has a default of `{}` now; the test still proves no tool was added.
- **`whole-build.test.ts`, "should restore a missing recipe in sous init"**
  - **Before:** the new project held the lockfile and the repository layer.
  - **Now:** it also holds a subscriptions layer subscribing to `workflow/alpha`.
  - **Why:** only a pin a switched-on subscription reaches is restored (see "lock-service restore
    with no keys" above).
- **`sous-plugin-refs`: `format.spec.ts`, `resolver.spec.ts`, `test/search.test.ts`**
  - **Before:** `refs.format.key()` of `r:workflow/alpha` was `r:workflow/alpha`.
  - **Now:** `workflow/alpha`; the cases that tell two repositories apart use `refs.format.identity()`.
  - **Why:** `key()` is the stored key its contract describes, with no repository: configs, lockfiles
    and indexes key recipes that way, and a release recorded a dependency in another repository under
    a key the index format refuses.
- **`sous-plugin-recipes/src/part-a/config-keys.spec.ts`** (new): the "Repositories keys" cases of the old
  `src/lib/config-schema.spec.ts` (a URL is required and must be one sous can read, a repo name is
  kebab-case, a subscription key has no qualifier or range, a range is a real range, store numbers are
  whole, unknown keys in an entry are refused), against the `config-key` schemas. Unknown keys are
  named "Not a known key." where the old schema said "unknown key(s)".
- **View and unit specs** (`sous-plugin-cli` `catalog.spec.ts`, `repos.spec.ts`; `sous-plugin-build`
  `report.spec.ts`; `sous-plugin-recipes` `intents.spec.ts`): `recipe show` expects "What subscribing
  installs" and the old question wording; `subscription list` always has a latest column; the build
  states a newer version as `<key>: <to> this project pins <from>`; `subscription.list` returns
  `latest`; the `vars.ask` after subscribing is no longer narrowed to the new recipe. Each follows
  the old CLI's output.

### "should fail a question it cannot ask, naming the flag"

- **File:** `packages/sous-plugin-cli/test/cli.test.ts`
- **Before:** the error line was followed directly by the command's help.
- **Now:** a `Why: …` line comes between them ("Why: neither input nor output is a terminal.").
- **Why:** the old CLI said why it could not ask (for example "the 'CI' environment variable is set
  to 'true'"), and the old `repositories` test checks for it.

### The sous-plugin-inspect specs

- **File:** `packages/sous-plugin-inspect/src/inspect.spec.ts`
- **Before:** ran the config intents in an engine with no project.
- **Now:** in an engine with an empty project.
- **Why:** `config show`, `get` and `validate` now require a project, as the old commands did.

### "should subscribe and run the follow-ups"

- **File:** `packages/sous-plugin-recipes/src/part-a/intents/intents.spec.ts`
- **Before:** expected `vars.ask` to be run with only the given answers.
- **Now:** also with `within: ["workflow/task-files"]`, the recipes the subscription installed.
- **Why:** after subscribing, the old CLI asked only what the new recipes required and nobody had
  answered. Without the narrowing, `vars.ask` also asked other recipes' unanswered questions (a fresh
  project's core `skillsRoot`), so `subscription add` failed with no terminal. `within` narrows
  without asking optional questions, as naming a recipe does.

## Switch-over: the old unit tests that went with src/

Every test file under `src/` was checked against the packages before `src/` was deleted (150 files).
139 were ported; the port of each is recorded above, package by package. The cases a few ports were
missing were added during the switch-over: the project-install hand-off
(`packages/sous/src/hand-off.spec.ts`), the config flag forms of the old base command
(`packages/sous/src/project.spec.ts`), the per-file Liquid rendering cases
(`packages/sous-plugin-compiler/test/compilation.test.ts`), masking a secret answer
(`packages/sous-plugin-cli/src/terminal-prompter.spec.ts`), and the `repos`, `subscriptions` and `store`
config-key checks (`packages/sous-plugin-recipes`).

These were deleted with nothing to port, because the code they tested has no counterpart:

- `src/services/ref-resolver/container.spec.ts`: the old dependency-injection container is gone.
- `src/services/ref-resolver/lookups/chained-lookup.spec.ts`: there is no chain object; the resolver
  asks each `ref-lookup` entity in turn (covered by `sous-plugin-refs/src/resolver.spec.ts`).
- `src/lib/repos/index.spec.ts`: it checked what the old `repos` module exported.
- `src/utils/flags.spec.ts`: the oclif `confirmationFlag` helper; flags with several aliases and
  short forms are tested in sous-plugin-cli.
- `src/lib/repos/store/settings.spec.ts`: `resolveStoreSettings` is gone; the store settings are
  schema defaults of sous-plugin-recipes' config keys.
- `src/utils/choice-prompt.spec.ts` and `src/utils/confirm-prompt.spec.ts`: the arrow-key picker and
  its Tab "advanced view" are gone; choosing and confirming are tested in
  `sous-plugin-cli/src/terminal-prompter.spec.ts`.
- Parts of ported files that tested oclif plumbing, the config kernel subprocess and tsx (in
  `src/base-command.spec.ts`, `src/test/integration/config-kernel.test.ts`), and the Tab advanced
  view (in `vars-ask` and `self-update`).

## sous-plugin-confd (apply order)

### "should sort conf.d bytewise, so 10- loads before 2-"

Now "should apply conf.d files by the number their names start with", in
`packages/sous-plugin-confd/test/confd-files.test.ts`. It expected `10-early.json` to apply before
`2-late.json` (bytewise); it now expects `2-late.json` (apply order 90002) before `10-early.json`
(90010). Luke ruled on 2026-10-30 that each `conf.d` file applies at 90000 plus the number its name
starts with, and that the numbers in conf.d names do not differ in length, so real projects keep
their order.

## sous-plugin-cli reporter

All changed because output now goes through the reporter: `debug`, `info` and `notice` to standard
output, `warning` and above to standard error, a command's output closed by two blank lines, and
text wrapped to the terminal width.

### "should draw tables, row notes, and the empty sentence"

- **File:** `packages/sous-plugin-cli/src/terminal-reporter.spec.ts`
- **Before:** a row note sat at the same indent as its row (`  careful`).
- **Now:** the note sits two spaces deeper than its row (`    careful`).
- **Why:** the reporter indents a row note under its row; the facts are unchanged.

### "should show the whole config's layers as a tree"

- **File:** `packages/sous-plugin-cli/src/views/domains/inspect.spec.ts`
- **Before:** one-line labels such as `confd/620-no-diagrams.js (@sous-io/sous-plugin-confd, apply order 90620)` and `removeWhere > removeIndex ...`.
- **Now:** the exact `reporter.tree` output: bullets nested two spaces per level, the detail after the label with no parentheses, and `result: settled after 1 pass`.
- **Why:** `layerTree` reports a tree, and the reporter draws it. Every fact is still shown.

### "should warn about a config it could not load, and list what it cannot update"

- **File:** `packages/sous-plugin-cli/src/views/domains/setup.spec.ts`
- **Before:** the sentence was matched as one line.
- **Now:** whitespace is collapsed before matching.
- **Why:** the warning is wrapped to the terminal width, so the sentence spans two lines.

### "should report an alias clash naming both plugins"

- **File:** `packages/sous-plugin-cli/test/cli.test.ts`
- **Before:** the error sentence was matched as one line.
- **Now:** whitespace is collapsed before matching.
- **Why:** the error is wrapped to the terminal width.

### "should filter messages by --log-level and --debug"

- **File:** `packages/sous-plugin-cli/test/cli.test.ts`
- **Before:** standard output was exactly the two message lines.
- **Now:** the same two lines, then the closing blank lines.
- **Why:** the reporter ends a command's output with blank lines.

### "should fail a question it cannot ask, naming the flag"

- **File:** `packages/sous-plugin-cli/test/cli.test.ts`
- **Before:** the regular expression required each sentence of the error on exact lines.
- **Now:** it allows any whitespace between the sentences and before `USAGE`.
- **Why:** the error is wrapped and the help follows with the reporter's spacing. The same words are shown.

### "should show warnings kept from building the config"

- **File:** `packages/sous-plugin-cli/test/cli.test.ts`
- **Before:** standard error contained `Warning: p added a "not-a-kind" entity, ...` on one line.
- **Now:** it contains the `WARNING:` banner and, with whitespace collapsed, the same sentence.
- **Why:** a plain warning is drawn with the banner, and the sentence is wrapped.

## sous integration tests (reporter)

All in `packages/sous/test/integration/`. They run the bundled CLI, so they see the reporter's
drawing: glyphs and `(would write)` style suffixes, `Would run:` and `No step was run.` sentences
with a capital letter, and warnings on standard error.

### "should print stack frames when SOUS_DEBUG is set" (`help-and-flags.test.ts`)

- **Before / now:** the test is unchanged. The code changed: `reportError` in
  `packages/sous-plugin-cli/src/front-end.ts` passed the stack frames inside the problem's cause, so the
  reporter wrapped each frame and split `at name` from its `(file:line:column)`.
- **Why:** a stack frame must stay on one line. The frames are now printed with `reporter.text`
  (shown exactly as given) after the problem.

### "should set the project up so that the next build succeeds" (`init-command.test.ts`)

- **Before:** standard output contained `wrote .sous/sous.config.js`.
- **Now:** it contains `✓ .sous/sous.config.js`.
- **Why:** a written file is an `operation` entry, drawn as a check mark and the path.

### "should add sous to an existing package.json as a devDependency" (`init-command.test.ts`)

- **Before:** `added @sous-io/sous 0.2.37 to devDependencies in package.json`.
- **Now:** `package.json (added @sous-io/sous 0.2.37 to devDependencies)`.
- **Why:** the reporter draws the file entry with its detail in parentheses.

### "should write nothing on a dry run" (`init-command.test.ts`)

- **Before:** `would write .sous/sous.config.js`.
- **Now:** `.sous/sous.config.js (would write)`.
- **Why:** the reporter draws a `would-write` operation as the path followed by the action.

### "should resolve a recipe to its repository and print the step without running it" and "should fail naming --submit and --no-submit when it cannot ask" (`repo-contribute.test.ts`)

- **Before:** `no step was run` and `would ask whether to submit it`.
- **Now:** `No step was run` and `Would ask whether to submit it`.
- **Why:** the reporter's dry-run line is a sentence after the `[Dry Run]` prefix, so it starts with a capital.

### "should warn about a config it cannot load and still update and build" and "should build where the rejected config is, inside the project" (`update-command.test.ts`)

- **Before:** the warning was read from standard output and the first test expected `WARNING:`.
- **Now:** the warning is read from standard error (`Warning:` in the first test).
- **Why:** warnings and above go to standard error; the reporter's warning prefix is `Warning:`.

### "should update and build a Yarn Plug'n'Play project through Yarn" and "should install nothing in a dry run" (`update-command.test.ts`)

- **Before:** the plan showed `Command : yarn add -D -E @sous-io/sous@0.2.34` (and the `npm i -g` form).
- **Now:** `Would run: yarn add -D -E @sous-io/sous@0.2.34` (and `Would run: npm i -g ...`).
- **Why:** a dry-run command is a `command` entry with `dryRun`, drawn as `Would run:`.

## reporter

Changes made when every message moved onto a level and a style (`BaseReporter`).

### sous-plugin-compiler

- **"should report a malformed include line with its file and line"** (`test/compilation.test.ts`)
  - **Before:** expected the text `Malformed include line: @docs/notes.txt\n  in file: <entry>, line 2`.
  - **Now:** expects the message text, a problem record with `file` and `line: 2`, and a `problem` style entry whose details hold `subject` (the file) and `line`.
  - **Why:** the file and line travel as details; the terminal reporter decides how to print them.
- **"should fail the build on a malformed include line"** and **"should name the included file of a malformed include line"** (`test/includes.test.ts`)
  - **Before:** expected `line 3` and `inner.md, line 3` in the joined log text.
  - **Now:** expect the problem record to carry `file` (the entry, or the included file) and `line: 3`.
  - **Why:** same as above; the log text no longer holds a "file, line" sentence.
- **"should name a content target by its id in errors"** (`test/targets.test.ts`)
  - **Before:** expected `in file: generated/x` in the error text.
  - **Now:** expects the error text `Include not found: @missing.md` and a problem entry with details `subject: "generated/x"`, `line: 1`.
  - **Why:** the target id is the problem's subject, not part of the text.

### sous-plugin-build

- **"reportUnanswered() should list each unanswered variable and say how to answer"** (`src/report.spec.ts`)
  - **Before:** the plain message ended at the last item.
  - **Now:** the message also ends with `Run 'sous vars ask' to answer it.` (the list's footer, which stays in details).
  - **Why:** a list entry's plain message includes its footer.
- **"should rebuild when polling upstream moves a pin"** (`test/watch.test.ts`)
  - **Before:** expected one notice text holding the reason and an indented line.
  - **Now:** expects a `list` style notice whose details items are `acme/jira moved from 1.0.0 to 1.2.0.`
  - **Why:** the indentation and bullet are the reporter's job.

### core and sous-plugin-confd (apply order)

- **"should order contributors by name, before and after"** (`core/test/order-and-stages.test.ts`)
  - **Before:** contributors without an `applyOrder` sat at 0, so `zz-early` (declared before `confd/500`) could not move and `confd/500` moved after it.
  - **Now:** the default is 2000, so `zz-early` moves to 1999 and runs before every contributor left at the default.
  - **Why:** the default `applyOrder` changed from 0 to 2000.
- **"should settle when a file reads a variable a later file sets"** (`core/test/order-and-stages.test.ts`) and **"should apply a file with no leading number at 90500"** (`sous-plugin-confd/test/confd-files.test.ts`)
  - **Before / now:** `sous.config.*` is at 89900 instead of 90000.
  - **Why:** `sous.config.*` and its patch files apply at 89900.
- **"should apply the user's files after a plugin at apply order 89999"** (`sous-plugin-confd/test/confd-files.test.ts`)
  - **Before / now:** the plugin sits at 89899 (the test is renamed to match), the highest number below `sous.config.*`.
  - **Why:** 89899 is now the highest plugin number that still applies before the user's files.

### sous-plugin-inspect

- **"should give each layer its apply orders"** (`src/inspect.spec.ts`)
  - **Before:** expected declared and actual apply orders `[0, 0]` and `[0, 1]`.
  - **Now:** `[2000, 2000]` and `[2000, 2001]`.
  - **Why:** the default `applyOrder` is 2000.

### sous-plugin-config-files

- **"should warn when a .sous directory holds several main config files"** (`test/main-config.test.ts`)
  - **Before:** the first file was read and sous warned.
  - **Now:** renamed "should fail when ..."; the build fails with a `ConfigError` naming both files.
  - **Why:** two files in one directory with the same base name are an error.

### sous-plugin-recipes

- **"recipe.update and subscription.update should plan an update without writing"** (`src/part-a/intents/intents.spec.ts`)
  - **Before / now:** test unchanged; its fake `refs.format` (`test/part-a/helpers.ts`, `shortRefs`) gained `recipeRef`.
  - **Why:** `plannedQuestionsOf` builds a recipe ref through `refs.format.recipeRef`, which the fake lacked.

### sous-plugin-update

- **"update.scan contributor should skip other managers and report a failing one"** (`test/scan.test.ts`)
  - **Before:** the fake config recorded `log(level, message)`.
  - **Now:** it records `warn(message)`.
  - **Why:** a `ConfigBuilder` is a reporter; the contributor calls `config.warn`.

### sous-plugin-cli (build view)

- **"should print nothing for a build.prepare that changed nothing"**, **"should show new and moved pins, restored recipes and newer versions"** and **"should warn about unanswered variables and list skipped recipes"** (`src/views/domains/build.spec.ts`)
  - **Before:** the view for `build.prepare` printed the lockfile, restore, newer-version, unanswered-variable and skipped-recipe facts.
  - **Now:** removed. The view no longer exists; `build.prepare` is internal and sous-plugin-build's `reportPrepared` (`src/report.ts`, covered by `src/report.spec.ts`) is the only reporter of those facts.
  - **Why:** the view was a second copy of that reporting. `BuildPrepareResult` lost `skippedLines` and `unansweredWarning` with it.

### sous-plugin-init and `sous init`: the `--format` option is gone

- **"should write a JSON config bound to the shipped schema when asked"** (`packages/sous/test/integration/init-command.test.ts`)
  - **Before:** `sous init --format json --no-build` wrote `.sous/sous.config.jsonc` bound to the schema.
  - **Now:** removed. `sous init` always writes `.sous/sous.config.js`.
  - **Why:** ruling by the user, 2026-10-30: "remove the format option entirely, all `init` commands should produce `sous.config.js`; I will add it back later, if it seems useful."
- **"should bind the JSONC config to the schema for this version"**, **"should write sous.config.jsonc for --format %s"** and **"should refuse an unknown format"** (`packages/sous-plugin-init/test/init.test.ts`)
  - **Before / now:** removed with the option.
  - **Why:** same ruling.
- **"should write every file a new project needs"**, **"should write a config without projectRoot or a skills directory"** and **"should write a JavaScript config"** (`packages/sous-plugin-init/test/init.test.ts`)
  - **Before:** the first two passed `format: "json"` and expected `sous.config.jsonc`; the third passed `format: "js"`.
  - **Now:** none passes a format; they expect `sous.config.js` (the second reads the config through the loader as a module).
  - **Why:** same ruling.
- **"should register the init intent with every old flag"** (`packages/sous-plugin-init/test/index.test.ts`)
  - **Before:** expected the input properties to include `format` with `["js", "jsonc", "json"]`.
  - **Now:** `format` is not expected.
  - **Why:** same ruling.

### `command-inventory.test.ts` deleted

- **The whole "the command inventory" suite** (`packages/sous/test/command-inventory.test.ts`; it ran only with `SOUS_CHECK_INVENTORY=1`)
  - **Before:** compared the new command tree with `fixtures/command-inventory.json`.
  - **Now:** deleted. The fixture stays because `packages/sous-plugin-authoring/test/plugin.test.ts` still reads it.
  - **Why:** ruling by the user, 2026-10-30: "this is not a valid long-term test".

## intents return outputs (core)

All in `packages/sous-lib-core/test/`. Ruling by the user, 2026-10-30 (ADR 0022): a handler returns `IntentOutputs`.

- **Every test whose handler, wrapper or `.after` / `.error` listener returned a bare value** (`chains.test.ts`, `engine-fixes.test.ts`, `engine-handle.test.ts`, `events.test.ts`, `plugins.test.ts`, `services-and-entities.test.ts`, `timing.test.ts`, `types.test.ts`)
  - **Before:** handlers returned strings, numbers, arrays, objects or nothing, and tests compared what `engine.submit` and `ctx.run` resolved with, for example `toBe("ok")` or `toEqual(["built", "first", "second"])`.
  - **Now:** handlers return `IntentOutputs.of({ ... })` (the helpers `valued(x)` and `nothing()` in `test/helpers.ts` give `{ value: x }` and `{}`), and tests compare `(await engine.submit(...)).toPlain()`. A value that was an array or a scalar is now a field of the plain object (`{ steps: [...] }`, `{ value: "ok" }`). `recover(...)` and the `.after` event's `result` carry `IntentOutputs`.
  - **Why:** the engine now refuses anything else, with no silent wrapping.
- **"should type services, intents and entities from declaration merging"** and **"should type exact event names"** (`types.test.ts`)
  - **Before:** `EventFor<"typed.render.after">["result"]` was `{ rendered: number }`.
  - **Now:** it is `IntentOutputs<{ rendered: number }>`; `IntentResult<"typed.render">` is still `{ rendered: number }`.
  - **Why:** the event's `result` is what the handler returned.
- **New:** "should refuse a handler or wrapper that returns something other than IntentOutputs" (`chains.test.ts`).

## intents return outputs (sous-plugin-mcp)

- **"returns a string result as it is"** (`packages/sous-plugin-mcp/test/server.test.ts`)
  - **Before:** the handler returned a string, and the tool's text was that string.
  - **Now:** renamed "returns the outputs' text, and their plain object as structured content"; the handler returns outputs with a `summary`, and the test also expects `structuredContent` to be the plain object.
  - **Why:** a tool call returns `outputs.toText()` and `outputs.toPlain()`.
- **"submits each call as a new chain and returns its result as text and structured content"** and **"asks a chain's questions through MCP elicitation"** (same file)
  - **Before / now:** same expectations; the fixture handlers return `IntentOutputs.of(...)`, and `namespace.list` adds a `DataValue` result so the text is still the JSON.
  - **Why:** same ruling.
- **New** in `packages/sous-plugin-mcp/src/reporter.spec.ts`: an error sends its cause chain as text and `errors`; a payload sends its text and `toPlain()` fields; a `Result` entry is not sent.
- **`test/helpers.ts`** reads `mcp.serve`'s outputs with `toPlain()`.


## intents return outputs (sous-plugin-cli)

All in `packages/sous-plugin-cli/`. Ruling by the user, 2026-10-30 (ADR 0022): a handler returns `IntentOutputs`, there are no views, results go to standard output and everything else to standard error.

- **Every fixture and test handler that returned a bare value** (`test/fixtures.ts`, `test/cli.test.ts`, `test/engine-fixes.test.ts`, `src/command-tree.spec.ts`, `src/parse.spec.ts`)
  - **Before:** handlers returned strings, objects, numbers or nothing, and the CLI printed them (text as it was, anything else as JSON).
  - **Now:** they return the helpers in `test/outputs.ts`: `data(obj)` (outputs with a `DataValue` result, so the CLI still prints JSON), `text(s)` (a verbatim `TextBlock`) and `nothing()`. Expectations on standard output are unchanged.
  - **Why:** the engine accepts only `IntentOutputs`.
- **"should filter messages by --log-level and --debug"** and **"should ignore an unknown log level and fall back to info"** (`test/cli.test.ts`)
  - **Before:** `info` and `notice` messages were expected on standard output, `debug` messages first on standard output.
  - **Now:** every message is expected on standard error and standard output is empty.
  - **Why:** "results go to stdout and everything else goes to stderr" (ruling by the user, 2026-10-30).
- **"should print every timing with --timings"** (`test/cli.test.ts`)
  - **Before:** the timings table was expected on standard output after the command's text.
  - **Now:** standard output holds only the command's text; the table is on standard error.
  - **Why:** same ruling.
- **"should print the version"** (`test/cli.test.ts`)
  - **Before:** `version --verbose --json` equaled `{ name, version }`.
  - **Now:** `version --json` equals `{ name, version }`, and the verbose one also holds `root`, `platform` and `node` (checked with `toMatchObject`).
  - **Why:** the verbose output now carries the facts it shows (package, platform, Node build) as its `data`.
- **"should route by level and filter by threshold"** (`src/terminal-reporter.spec.ts`)
  - **Before:** `debug`, `info` and `notice` went to standard output, `warning` and above to standard error.
  - **Now:** renamed "should send every message to standard error and filter by threshold"; standard output stays empty.
  - **Why:** same ruling.
- **Every other `TerminalReporter` test** (`src/terminal-reporter.spec.ts`: text, data, operations, steps, variables, tables, trees, resolved reference, question and command, progress)
  - **Before:** read standard output for ordinary messages.
  - **Now:** read standard error; the drawn text is unchanged. "should mark a styled entry at warning level or above" now checks `Warning: Fine` is absent. "should share spacing between two terminal streams" draws command variables through a result.
  - **Why:** same ruling.
- **"should send everything to standard error under json"** (`src/terminal-reporter.spec.ts`): also sends a result and expects standard output empty.
- **New** in `src/terminal-reporter.spec.ts`: "should send a result to standard output and nothing else"; "should draw a result's outputs in order"; "should print verbatim text exactly and nothing for empty text"; "should draw a payload given as a message while an intent runs"; "should draw an error with its details and its chain of causes".
- **"reportResult() should report each kind of result"** (`src/views.spec.ts`)
  - **Before:** checked how a result with no view was guessed (text, scalar, data).
  - **Now:** deleted; a result is always `IntentOutputs`.
  - **Why:** `reportResult` is removed.
- **"reportTimings() should list timings slowest first with their budgets"** (`src/views.spec.ts`): reads the `Table` payload (`message.title`, `message.rows`) instead of `details`.
- **`test/views.test.ts`** is now `test/outputs.test.ts`.
  - **Deleted:** "should show a result through its intent's view", "should let a view set the exit code and write to standard error", "should use the view added last", "should fail the command when a view throws a sous error", "should print an unexpected result as JSON through a built-in view".
    - **Why:** there are no `cli-view` entities and no views.
  - **Replaced by:** "should draw the outputs on standard output" (heading, summary, table, note), "should set the exit code the outputs carry", "should print the last output's data with --json", "should fall back to the payload's plain object", "should draw command variables first", "should report a thrown error and its cause on standard error", "should show a data value as JSON".
  - **Kept, with their intents returning outputs:** "should draw the banner on a terminal only", "should accept -y, -f, --yes and --force for clear", "should list the other spellings in help", the two watch mode tests (the rebuild notice and the key hint are now on standard error).
- **`src/views/domains/*.spec.ts`** are not touched here; the main session deletes them with the view code, and each plugin carries over the assertions about its own intents.

## intents return outputs (sous-plugin-authoring, sous-plugin-build, sous-plugin-compiler)

- **"should print the plan and change nothing on a dry run"**, **"should pass --check and report the drift a merge will rewrite"** and **"should cut no tags on a branch unless --tag says so"** (`sous-plugin-authoring/src/release/release.spec.ts`)
  - **Before:** read the plan sentences, the drift list and the no-tags note from `reporter.at("notice")`.
  - **Now:** read them from the outputs the release returns (`tools.results`); the first also checks the output titles and the plan list.
  - **Why:** the release plan is the command's result now, so it is returned, not reported.
- **"should report a heading, a list per section and the breaking warning"** (`sous-plugin-authoring/src/submit/changelog.spec.ts`)
  - **Before:** `reportChangelog` reported the heading and lists.
  - **Now:** renamed "should return a heading, a list per section and report the breaking warning"; it tests `changelogOutputs` and `reportChangelogWarnings`.
  - **Why:** the changelog is a result; only its warnings are progress.
- **contribute, plugin and real-plugins tests** (`sous-plugin-authoring`)
  - **Before:** step runners and `engine.handle.submit` returned plain results.
  - **Now:** runners return `IntentOutputs.of(...)`; the engine tests call `.toPlain()`.
  - **Why:** intents return outputs.
- **`report.spec.ts`, `build.test.ts`, `watch.test.ts`** (`sous-plugin-build`)
  - **Before:** read `details` and `message` strings of reported lists, and "Aborted." from the reporter.
  - **Now:** read payloads with `messageText`; "Aborted." is the summary of the returned output; the failed-build test also checks the exit code 1, the Command Variables output and `watching`.
  - **Why:** the reporter keeps payloads; `clear` returns "Aborted." as its result.
- **Test helpers** (`sous-plugin-build/test/helpers.ts`, `sous-plugin-compiler/test/helpers.ts`)
  - **Now:** stand-in intents return `IntentOutputs.of(...)`, and `run`/`compile`/`prune` return `toPlain()`.

## intents return outputs (sous-plugin-recipe-answers, sous-plugin-init, sous-plugin-update, sous-plugin-inspect, sous-plugin-harnesses, sous-plugin-config-files)

- **Every test that submits or calls a converted intent** (`sous-plugin-recipe-answers/test/plugin.test.ts`, `sous-plugin-init/test/init.test.ts`, `sous-plugin-update/test/update.test.ts` and `sous-plugin-update/test/plugins-install.test.ts`, `sous-plugin-inspect/src/inspect.spec.ts`, `sous-plugin-harnesses/test/plugin.test.ts`, `sous-plugin-config-files/test/config-set.test.ts`)
  - **Before:** read the intent's result directly.
  - **Now:** read `.toPlain()` of the returned outputs; the assertions are unchanged.
  - **Why:** intents return outputs.
- **"should list variables with their answers"** (`sous-plugin-recipe-answers/test/plugin.test.ts`): reads `variables` of the result, since the declared result of `vars.list` is `{ variables: [...] }` and no longer an array.
- **"should list plugins and filter by name"** and **"should list and filter timings"** (`sous-plugin-inspect/src/inspect.spec.ts`): read `plugins` and `timings`, since `plugins.show` and `timings.show` declare `{ plugins }` and `{ timings }`.
- **"should get a value and report a missing one"** (`sous-plugin-inspect/src/inspect.spec.ts`)
  - **Before:** a missing path gave `exists: false` in the result.
  - **Now:** renamed "should get a value and fail on a missing one"; the intent throws the `ConfigError` the view used to throw.
  - **Why:** there is no view to throw it any more.
- **Ask report assertion** ("should ask through the prompter and store each answer", `sous-plugin-recipe-answers/src/ask.spec.ts`): reads the `VariableSet` message instead of `details`, because the reporter keeps payloads.
- **Test stand-ins** (`sous-plugin-init/test/helpers.ts`, `sous-plugin-harnesses/test/stand-ins.ts`): the stand-in `build` intent returns `IntentOutputs.of(...)`.
- **New**
  - `sous-plugin-recipe-answers/test/plugin.test.ts`: "should show the listing as command variables and a table", "should show one variable as a block, its facts and its ladder", "should report the answers stored under their titles", "should say what vars map changed" (carry over the assertions of the deleted `vars.spec.ts` view).
  - `sous-plugin-init/test/init.test.ts`: "should end with the dry-run sentence, or with what was set up", "should include the build's outputs before what was set up".
  - `sous-plugin-update/test/update.test.ts`: "should show a dry run as a plan", "should end a real update with a summary".
  - `sous-plugin-inspect/src/inspect.spec.ts`: "should show a scalar verbatim, an object as data and layers as a table", and the `outputs` group (config show as data and as a tree, `config validate` ending with exit code 1, plugins and timings outputs).
  - `sous-plugin-config-files/test/config-set.test.ts`: the dry run test also checks the returned summary.

## intents return outputs (sous-plugin-recipes)

All in `packages/sous-plugin-recipes/`. Ruling by the user, 2026-10-30 (ADR 0022): a handler returns `IntentOutputs`.

- **Every test that read a result from `engine.handle.submit(...)`** (`test/part-b/intents.test.ts`: `lock.rebuild`, `lock.show`, `repo.gc`, `repo.link`, `repo.unlink`)
  - **Before:** `submit` resolved with the result object.
  - **Now:** the tests read `(await engine.handle.submit(...)).toPlain()`, the same object.
  - **Why:** an intent returns outputs; `toPlain()` is the declared result.
- **"ensureRequiredPlugins() should install the plugin through plugins.install…", "…should offer to install when run interactively", "…should do nothing when the plugin is loaded in range"** (`test/part-a/required-plugins.test.ts`)
  - **Before:** the harness intent returned the follow-up itself, and the stand-in `plugins.install` returned a bare object; "do nothing" expected `undefined`.
  - **Now:** both return `IntentOutputs.of(...)` (the follow-up under `followUp`); "do nothing" expects an empty plain object.
  - **Why:** the engine accepts only `IntentOutputs`, and `ensureRequiredPlugins` reads the install's `toPlain()`.
- **The `ctx.run` mock** (`test/part-a/helpers.ts`) and the tests that replace it (`src/part-a/intents/intents.spec.ts`: "should refresh the config before vars.ask and again before build", "should apply a plan")
  - **Before:** `ctx.run` resolved with `{ ran: intent }` or a plan.
  - **Now:** it resolves with `IntentOutputs.of(...)`.
  - **Why:** follow-ups read `toPlain()` and keep the outputs.
- **"should switch off a subscription the managed file does not hold, and build afterwards"** (`intents.spec.ts`)
  - **Before:** the build follow-up was `{ intent: "build", result: { ran: "build" } }`.
  - **Now:** it also carries `outputs`, which the intent shows after its own and strips from the machine data.
  - **Why:** the build's outputs are appended to the subscription's.
- **New** in `src/part-a/intents/outputs.spec.ts`, carrying over the assertions of the removed sous-plugin-cli views (`catalog`, `repos`, `updates`): the Command Variables output and titled tables of the browsing intents; `--installed` and `--latest` wording; the linked-recipe note; `repo.add`, `repo.gc` and `lock.show` outputs; follow-up outputs after the intent's own with `vars.ask` under "Variables"; exit code 1 and the error when the build failed; the update plan's order; lockfile diff wording; headings; and the closing data output.

## intents return outputs (results, not progress: sous-plugin-recipes, sous-plugin-build)

- **"should show the follow-ups' outputs after its own, with vars.ask under 'Variables', and end with the data"** and **"should put the data on the last output, follow-ups included"** (`sous-plugin-recipes/src/part-a/intents/outputs.spec.ts`)
  - **Before:** a data-only output closed the follow-ups' outputs (3 outputs, last one with no summary).
  - **Now:** `finish` uses `IntentOutputs.withData`, so the data sits on the follow-ups' last output (2 outputs, last one "Two.").
  - **Why:** one implementation of "data on the last output"; `toPlain()` is unchanged.
- **"should clear without asking when forced, and name --force when it cannot ask"** (`sous-plugin-build/test/build.test.ts`)
  - **Before:** `compiler.prune` was called with `{ all: true }`.
  - **Now:** `{ all: true, report: false }`.
  - **Why:** `clear` returns the removed files as its result, so the compiler no longer reports them one by one.
- **New:** "should return the removed files as lists, not as progress" (`sous-plugin-build/test/build.test.ts`), and a check in the first `lock.rebuild` test (`sous-plugin-recipes/test/part-b/intents.test.ts`) that the diff list and closing sentence are returned outputs.

## intents return outputs (sous-plugin-cli front end, sous, sous-plugin-claude-code)

- **"should run the claude command with the tools.claude args, then the user's"** (`sous-plugin-claude-code/test/plugin.test.ts`)
  - **Before:** the stub `build` intent returned `{ ok: true }`.
  - **Now:** it returns `IntentOutputs.of({ ok: true })`.
  - **Why:** every handler returns `IntentOutputs`; the engine rejects anything else.
- **"should run a plugin's intent through its generated command"** (`sous/test/bin.test.ts`)
  - **Before:** read the intent's data as JSON from stdout with no flag.
  - **Now:** passes `--json`.
  - **Why:** an output holding only `data` prints nothing without `--json`.
- **"should set the project up so that the next build succeeds", "should add sous to an existing package.json as a devDependency", "should write nothing on a dry run"** (`sous/test/integration/init-command.test.ts`)
  - **Before:** looked for `✓ <file>`, `package.json (added ...)` and `<file> (would write)` on stdout.
  - **Now:** the result block (`Config        : <path>`, `Dependency    : ...`, "Nothing was written.") is checked on stdout, and the per-file lines on stderr.
  - **Why:** the file list is progress (stderr); the result is the "What was set up" block.
- **"should update the global install through npm under --yes", "should install nothing in a dry run", "should update and build a Yarn Plug'n'Play project through Yarn"** (`sous/test/integration/update-command.test.ts`)
  - **Before:** `Running: ...` on stdout; `Would run: ...` with no padding.
  - **Now:** `Running: ...` is checked on stderr (progress); `Would run : ...` is the aligned key and value row.
  - **Why:** commands are reported while they run; result blocks go through the shared aligner.
- **Removed** "should cut one-line JSON with an ellipsis" (`sous-plugin-cli/src/terminal/layout.spec.ts`): `truncateJson` was deleted because nothing in sous-plugin-cli used it.
- **New** "should not close a result on a pipe with blank lines" (`sous-plugin-cli/src/terminal-reporter.spec.ts`).

### "should draw the outputs on standard output" (sous-plugin-cli, `test/outputs.test.ts`)

- **Before:** standard output ended with the two closing blank lines.
- **Now:** it ends with the last line of the result.
- **Why:** the closing blank lines are for a terminal; output sent to a pipe or a file no longer gets them.

### New tests in `sous/test/bin.test.ts`

- **New** "should load an ES module sous.config.js without Node's typeless package warning" and "should still load a CommonJS sous.config.js".
  - **Why:** a `.js` ES module config in a project whose package.json has no `"type"` made Node print MODULE_TYPELESS_PACKAGE_JSON on every run; the loader now marks such a file as an ES module itself.

### Recipe contents moved into `recipes.contents` (sous-plugin-skills, sous-plugin-memories, sous-plugin-recipes)

- **Removed** the `staticBase()` tests in `sous-plugin-skills/src/sources.spec.ts`: the function is gone; `host.globs` owns `staticBase`, and `recipes.contents` applies it.
- **Changed** the `findSkills()` calls in that file and `selectMemories()` calls in `sous-plugin-memories/src/listing.spec.ts`: they now pass `contents` (the real `RecipeContents`, over a stand-in `host.globs`).
  - **Why:** both plugins used to glob a recipe's manifest themselves; the one implementation is in sous-plugin-recipes.
- **Changed** `sous-plugin-recipes/src/part-a/active.spec.ts`: `contents()` files now carry `base`, and `contents()` goes through `recipes.contents`.
- **New** `sous-plugin-recipes/src/part-a/contents.spec.ts` and "should read an index upstream without caching it" in `index-cache.spec.ts`.
- **Changed** the fake index cache in `sous-plugin-recipes/src/part-a/intents/intents.spec.ts`: it now has `fetchUpstream` and `ensureInStore`, which callers use instead of reaching into the cache's `core`.

### New tests in `sous/test/bin.test.ts` (token counting)

- **New** "should show the token count of a written output" and "should list tiktoken_bg.wasm among the files npm publishes".
  - **Why:** the bundle lacked `__dirname` and tiktoken's `tiktoken_bg.wasm`, and `compiler.compile` swallowed the failure, so a published `sous build` never printed `(~N tokens)`. The compiler now warns when the counter does not load.

### "should list tiktoken_bg.wasm among the files npm publishes" (sous, `test/bin.test.ts`)

- **Before:** ran `npm pack --dry-run` in `packages/sous` and expected `dist/tiktoken_bg.wasm` in its file list.
- **Now:** "should ship tiktoken_bg.wasm next to the bundle" checks that the bundle the tests build has the wasm file beside it, and that package.json's `files` lists it.
- **Why:** `npm pack` only lists a `dist/` that is already built, and the release job runs the tests before it builds, so the 1.0.5 release failed on an empty list.

### Config loading fixes (sous-plugin-config-files)

- **Changed** "should refuse to edit a JavaScript config" in `sous-plugin-config-files/test/config-set.test.ts`: it now expects the message to name the main config as code and to give `--file 600-settings.jsonc` as the example.
  - **Why:** `sous init` writes `sous.config.js`, so `sous config set` without `--file` hit the old generic message; it now says exactly what to pass.
- **New** `sous-plugin-config-files/src/module-format.spec.ts`: an ES module `.js` config loads whether package.json has no `"type"` or `"type": "commonjs"`, and a `module.exports` config still loads as CommonJS.

### Output fixes found by the end-to-end harness (sous-plugin-recipes, sous-plugin-cli)

- **Changed** "should group the questions by recipe, with answer hints" in `sous-plugin-recipes/src/part-a/intents/outputs.spec.ts`: the expected title is now `workflow/a asks 1 question` without a colon.
  - **Why:** the terminal heading adds the colon itself, so `recipe show` printed `asks 9 questions::`.
- **New** "describeSource" tests in `sous-plugin-recipes/src/part-a/questions.spec.ts` and a heading case in `sous-plugin-cli/src/terminal/layout.spec.ts`.
- **New** "should keep the search Kind column wide enough for every kind" in `sous-plugin-recipes/src/part-a/intents/outputs.spec.ts`, and "should say plainly that the directory is not in a git repository" in `sous-plugin-authoring/src/release/release.spec.ts`.

### The index records ranges, and subscriptions resolve together (gh-220, ADR 0023)

- **Changed** in `sous-plugin-authoring`: "should record a sibling dependency at the version it is released with" (`src/release/index-builder.spec.ts`) is now "should record a sibling with no range as the same major as its release", and every expected dependency entry in that file, `src/release/release.spec.ts` ("should tag dependency-first and record the dependency's range") and `test/real-plugins.test.ts` records `range` (`^<version>` for a sibling named with no range, the declared range otherwise) instead of `version`. The expected disagreement message in "should report a recorded kind that disagrees with the manifest" says "the range '^0.1.0'" instead of "version 0.1.0".
  - **Why:** a release records a range per dependency and no exact version; the consuming project's lockfile is the only lock.
- **Changed** in `sous-plugin-recipes`: "should ask for the version the index recorded a dependency was released against" (`src/part-b/resolver/resolve.spec.ts`) is now "should ask for the range the index recorded for a dependency"; a recorded exact version is read as `^<version>`, limited by the declared range. "should combine every holder's range" (`src/part-b/index-cache/freshness.spec.ts`) expects `>=1.0.0 <2.0.0-0 >=1.1.0` instead of `^1 >=1.1.0`, because ranges are now combined by one function that also handles `||`.
- **Removed** "should union holders" (`src/part-a/lock-holds.spec.ts`): `mergeHolders` is gone, because `sous subscription update` now resolves every subscription in one pass instead of merging separate resolutions.
- **Changed** in `sous`: "should tag dependency-first and record the resolved dependency" (`test/integration/repo-release.test.ts`, now "...record the dependency's range") and "should record declarations and questions in the released index" (`test/integration/recipe-sets.test.ts`) expect `range: "^<version>"` instead of `version`, for the same reason.

### A depends-only recipe is pinned once per holder (gh-220, ADR 0023, decisions 4 and 5)

- **Changed** in `sous-plugin-recipes`: "should satisfy every range asked of a recipe at once" and "should give two subscriptions one shared version every recorded dependency allows" (`src/part-b/resolver/resolve.spec.ts`) expect each holder's range to carry `kind` (`subscribes` or `depends`).
  - **Why:** the resolver tells holders apart by how they hold a recipe, to decide who shares its version and who gets a pin of their own.
- **Changed** in `sous-plugin-build`: "should lock a new subscription and mark the config changed" (`test/prepare.test.ts`) expects the resolve to hold `{ keep: {}, keepPins: {} }`, and the stand-in services in `test/helpers.ts` gain `recipes.lock.held` and `recipes.resolver.subscriptionRequest`.
  - **Why:** the build now asks `recipes.lock.held` for what to hold, which includes each holder's own pin.
- **Changed** the stand-in resolver in `sous-plugin-recipes/src/part-a/intents/intents.spec.ts` and the in-memory lock in `sous-plugin-recipes/test/part-a/helpers.ts`: they gain `subscriptionRequest` and `held`.
  - **Why:** `subscription update` and `subscription add` read a subscription's request from `recipes.resolver.subscriptionRequest`, its one owner, and hold the lock through `recipes.lock.held`.

### Newer versions of a holder's own pin are reported (gh-220, ADR 0023, decision 4)

- **Changed** in `sous-plugin-build`: "should list newer versions and say nothing moved" (`src/report.spec.ts`) also checks that a newer version of a version pinned for one holder alone is listed with the detail "this project pins 1.0.0 for lib/two alone". The stand-in resolver in `test/helpers.ts` reads optional `requestedBy` and `pins` from `world.published`, and holds `keepPins` the way it holds `keep`.
  - **Why:** the build's upstream check now compares each holder's own pin with the version the newest resolve gives that holder, and names the holder in what it reports.

### Two versions of one recipe that cannot share an answer (gh-220, ADR 0023, decisions 4 and 6)

- **Changed** in `sous-plugin-build`: the `prepared()` helper in "messages about preparing" (`src/report.spec.ts`) and the stand-in world and `recipe-answers.answers` service in `test/helpers.ts` gain `unanswerable: []`.
  - **Why:** `RecipeAnswers` and `BuildPrepareResult` now list the variables a version of a recipe gets no answer for, because another version of the same recipe is asked instead, so the build can warn about them.

### Time-budget reports at debug level (core, sous-plugin-cli; gh-204 bug 15, gh-206 item 1)

- **Changed** "should report a build over budget at debug level, naming the slowest contributor" (was "should warn when building the config goes over budget…"), "should keep the over-budget warning back…" and "should take budgets from the config…" in `core/test/timing.test.ts`: they read the report at `debug`, not `warning`.
  - **Why:** a step over its budget is for whoever works on sous or a plugin, so it is shown only with `--debug`.
- **New** "should leave time spent waiting for an answer out of an intent's timing" in `core/test/timing.test.ts`, and "should show messages kept from building the config under the run's --log-level" in `sous-plugin-cli/test/cli.test.ts`.

### A question that cannot be asked no longer prints the command's help (sous-plugin-cli; gh-204 bug 45)

- **Changed** "should fail a question it cannot ask, naming the flag, without the command's help" in `sous-plugin-cli/test/cli.test.ts`: the error is no longer followed by `USAGE`.
  - **Why:** the error already names the flag that answers the question, and about 50 lines of help pushed it off the screen. Input the command could not take (`InputError`) still prints the help.
- **Changed** "should accept --non-interactive and refuse to publish, naming --yes" (`sous/test/integration/repo-release.test.ts`), "should fail on an ambiguous name and take the first with --accept-first" (`vars-commands.test.ts`) and "should fail on an ambiguous bare name with no terminal, naming --accept-first" (`repositories.test.ts`): they expect no `USAGE` under the error.
- **Changed** "should refuse to add a repository with no terminal and no --trust" (`repositories.test.ts`): it expects the error to name `--yes`, the flag the error itself gives (`--trust` and `--force` spell the same answer).
  - **Why:** the test found `--trust` only in the command's help, which no longer follows the error.

### Help leaves out topics whose commands are all hidden (sous-plugin-cli; gh-204 bug 46)

- **New** "should leave out a topic whose commands are all hidden, and list them when asked by name" in `sous-plugin-cli/test/cli.test.ts`.
  - **Why:** `sous --help` listed `harness  1 command` although its only command is hidden, and `sous harness --help` printed an empty `USAGE`. The `plugins` and `timings` topics now have summaries instead of "N commands".

### `repo release --check` says when a merge leaves the index alone (gh-204, bug 30)

- **Changed** "should pass --check and report the drift a merge will rewrite" (`sous-plugin-authoring/src/release/release.spec.ts` and `sous/test/integration/repo-release.test.ts`), now "should pass --check and report drift that waits for the next release": it expects "The committed sous.index.json is out of date" and no "Merging rewrites".
  - **Why:** that drift (an older generator, an outdated description) publishes no version, and a release rewrites the index only when it publishes one, so the merge leaves the index as it is. The old wording promised a rewrite that never happened.
- **New** in `release.spec.ts`: "should say a merge rewrites the index when it publishes a version" and "should say a removed recipe leaves the index at the next release that publishes".

### Generated branch names go to the second (sous-plugin-recipes; gh-229 defect 5)

- **Changed** "should generate a branch name from the local date and time" (`sous-plugin-recipes` `checkout.spec.ts`): it expects `sous/edit-20260105-090703`, with seconds. "should create a branch with a generated name from the --from base" (`sous/test/integration/repo-link-branches.test.ts`) and "should link the repository on a generated branch" (`repo-contribute.test.ts`) match `\d{8}-\d{6}`.
  - **Why:** a name to the minute collided when a repository was linked twice in one minute. A name that is still taken gets `-2`, `-3`, and so on.

### Stand-ins learn new service methods (sous-plugin-build, sous-plugin-recipes; gh-204 bugs 24 and 36)

- **Changed** the stand-in services in `sous-plugin-build/test/helpers.ts` (the lock service gains `withIndexHashes` and `world.indexHashes`; the active-recipes service gains `switchedOffButBuilt`; the git runner gains `run`) and the in-memory lock in `sous-plugin-recipes/test/part-a/helpers.ts` (a pass-through `withIndexHashes`).
  - **Why:** a build now fills in a repository's missing `indexHash` from the cache, and says when a switched-off recipe is still built for the recipes that need it.

### The state file stores paths relative to its project (sous-plugin-compiler, sous-plugin-build; gh-229 defect 2)

- **Changed** `sous-plugin-compiler/test/prune.test.ts` and `compilation.test.ts`: they read the state file with `loadState(file, project.root)` instead of as raw JSON with absolute paths. The gh-127 test in `compilation.test.ts` also checks the entry it compares is defined.
  - **Why:** the state file records its project root and stores paths inside it relative to it, so a copied project never prunes the original's outputs. Without the added check, the gh-127 comparison matched `undefined` to `undefined`.
- **Changed** "should remove a file that is no longer in the config" (`prune.test.ts`): it also checks that removed files are listed under a heading before `Done.`.
- **Changed** four tests in `sous-plugin-build/test/build.test.ts` and two in `watch.test.ts`: the expected `compiler.compile` input includes `reportEnd: false`.
  - **Why:** the build now prints `Done.` itself, after the outputs it removed.

### Removing the built-in core subscription keeps its pin (gh-204 bug 26)

- **Changed** "should record an opt-out when the built-in core subscription is removed" (`sous/test/integration/core-namespace.test.ts`): after `remove core` the lockfile still pins core, and after `add core` the core entry is gone from `510-subscriptions.jsonc` rather than replaced by a user entry.
  - **Why:** the test asserted the bug. Switched off means skipped with its pins kept, the same as `disable core`, and adding core back only clears the opt-out.

### Variables using their default (sous-plugin-recipe-answers; gh-229, gh-204 bugs 34 and 35)

- **Changed** "should skip variables answered up front" (`ask.spec.ts`): the report includes `wouldAsk: []`. "should summarize a run in plain lines" (`ask.spec.ts`) ends with the hint naming `sous vars ask <name>` and `--all`.
- **Changed** "should list variables with their answers" and "should show the listing as command variables and a table" (`sous-plugin-recipe-answers/test/plugin.test.ts`): `taskRoot` shows its default, `.sous/tasks`, not `undefined` or `(unanswered)`. "should show one variable as a block, its facts and its ladder" no longer expects a `storage-path` fact.
  - **Why:** the build uses a default, so the listing shows it as the value in use. `vars show` now says where the value is stored and, on a separate "Saved to" line, where new answers go.

### Help and table layout (sous-plugin-cli; gh-204 bug 48, gh-229 formatting)

- **Changed** "Whether to trust it. One of" and "Tags to give it. Default" (`sous-plugin-cli/test/cli.test.ts`) and "How much to scale each diagram. Default: 1." (`sous/test/bin.test.ts`): a period now ends the description before the sentence the help adds.
- **Changed** "should draw a result's outputs in order" (`sous-plugin-cli/src/terminal-reporter.spec.ts`) and "should draw the outputs on standard output" (`sous-plugin-cli/test/outputs.test.ts`): a blank line follows a table.
- **Changed** the `lock show` test in `sous-plugin-recipes/src/part-a/intents/outputs.spec.ts`: the footer is a `Lockfile` label line, so the path stays beside its label.
  - **Why:** help read "…as <name>=<value> May be given more than once.", and a table ran straight into the line after it.

### Backups before overwriting or removing (sous-plugin-compiler)

- **Changed** the `writer()` helper in `sous-plugin-compiler/src/writer.spec.ts`: it takes an optional `backups` setting, so a test can fix the backup folder's clock. The existing tests pass it nothing and are otherwise unchanged.
  - **Why:** the writer now copies content sous did not produce to `<sousDir>/backups/<YYYY-MM-DD>/<HHMM-SS>/` before it overwrites or removes it, and a test needs a known timestamp to name the backup.
- **New** `sous-plugin-compiler/src/backups.spec.ts`: the timestamp folder layout, the path of a file inside and outside the project, one folder per run, and never overwriting an earlier backup.
- **New** in `writer.spec.ts` ("WriterService backups"): an untracked file is backed up before it is overwritten; a hand-edited tracked output is backed up before it is overwritten or removed; its own unchanged output and identical content are not backed up; a dry run plans the backup and writes nothing; a file skipped with `overwriteUntracked: false` is not backed up; the default folder sits beside the state file.
- **New** `sous-plugin-compiler/test/backups.test.ts`: the same through `compiler.compile` and `compiler.prune`, checking the reported `backed-up:` and `would-back-up:` lines, that a hand-edited output whose source did not change is compiled again and backed up, that clearing (`report: false`) still reports backups, and that one run uses one timestamp folder.
- **New** in `sous-plugin-cli/src/terminal-reporter.spec.ts`: "should draw a backup with where the file went", for the new `backed-up` and `would-back-up` operation actions.

### Init imports a project's agent files, and repo init runs init (sous-plugin-init, sous-plugin-authoring, sous-plugin-compiler, sous)

- **Changed** "should register the init intent with every old flag" (`sous-plugin-init/test/index.test.ts`): the input also lists `moveIncludes`, `copyIncludes` and `leaveIncludes`.
- **Changed** "should write every file a new project needs", "should write a config without projectRoot or a skills directory" and "should write nothing on a dry run" (`sous-plugin-init/test/init.test.ts`): init now also writes the project-root `.gitignore` and the starter memory `.sous/memories/project/overview.tpl.md`, and the starter target compiles into both `CLAUDE.md` and `AGENTS.md`.
  - **Why:** sous owns every agent file in a project, so both root files are build output, gitignored, compiled from `.sous/memories/instructions.tpl.md`.
- **New** in `sous-plugin-init/test/init.test.ts` ("init importing a project's agent files"): an existing `CLAUDE.md` is imported and git stops tracking it; with no terminal the error names the three include switches and `--yes`, and two switches are refused; a terminal answer, `--leave-includes` and `--yes` each decide what happens to an included file; existing skills move to `.sous/skills/` and the config compiles them back; a recipe repository gets the Sous Repo starter memory.
- **New** `sous-plugin-init/src/import.spec.ts`: finding references outside code, skipping a pointer, link or copy of the other instruction file, following includes recursively and pinning a README and files outside the project, copying instead of moving a file a left file includes, rewriting every reference from the new place, and applying an import with backups.
- **Changed** "leaves recipe targets and plugin targets with no clash alone" (`sous-plugin-compiler/src/targets.spec.ts`) is now "leaves targets with no clash alone": its recipe unit writes a different file. **New** "should drop a recipe's clashing output with a warning".
  - **Why:** a project skill with a recipe skill's name now wins, with a warning, instead of both writing the same file in turn.
- **Changed** "should write every file a new repository needs" (`sous-plugin-authoring/src/scaffold/scaffold.spec.ts`): the scaffold writes no `CLAUDE.md` or `AGENTS.md`. **Removed** "should write a CLAUDE.md that points an agent at the core skills"; its content is now init's Sous Repo starter memory, tested in sous-plugin-init. **Changed** "should write a CONTRIBUTING.md that points at CLAUDE.md" is now "should write a CONTRIBUTING.md that says to run sous build".
- **Changed** `sous-plugin-authoring/test/plugin.test.ts` and `test/real-plugins.test.ts`: the engines add stand-ins for sous-plugin-init and sous-plugin-config-files, which sous-plugin-authoring now depends on, and "should scaffold a repository through the engine" expects `init` to run in the new repository.
- **Changed** "should set the project up so that the next build succeeds" and the starter-note test (`sous/test/integration/init-command.test.ts`): the source is `.sous/memories/instructions.tpl.md`, and both `CLAUDE.md` and `AGENTS.md` are compiled without the sources' notes.
- **Changed** `e2e/scenarios/01-basics.mjs` and `05-authoring.mjs`: init's new files and root `.gitignore` block, and `repo init` setting the repository up for sous.
- **Changed** "should treat a warning as an error in strict mode and carry on" and "should leave a warning a warning without strict mode" (`sous-plugin-compiler/test/compilation.test.ts`): each creates the empty `nothing/` folder first. **New** "should not warn about a glob whose folder does not exist yet".
  - **Why:** a glob target whose folder does not exist yet (the project-skills target `sous init` always writes, before the project has a skill) compiles nothing without a warning; a folder that exists but matches nothing still warns.
- **Changed** "should write a config without projectRoot or a skills directory" (`sous-plugin-init/test/init.test.ts`): the config names `.claude/skills` once, as the project-skills target's destination, and lists that target.
- **Changed** "should give a second generated branch a name of its own" (`sous/test/integration/repo-link-branches.test.ts`): it expects any numeric suffix, not exactly `-2`.
  - **Why:** the test before it can generate a name in the same second, which makes the first free suffix `-3`; the contract is that the second name gets a suffix of its own.

### Includes follow Claude Code's imports; the glob order; empty globs (sous-plugin-compiler, sous-plugin-memories, sous)

- **Changed** "should return every glob match in include order, case ignored" (was "...in bytewise order") and "should expand a glob under an alias base" (`sous-plugin-compiler/src/includes.spec.ts`): `a.md, B.md, c.md` instead of `B.md, a.md, c.md`, and the base's own `one.md` before `deep/two.md`.
  - **Why:** a glob's files now come folder by folder, case ignored (S10, rule 8).
- **Changed** "should fail the build when a glob matches nothing" and "...a recipe glob matches nothing" (`sous-plugin-compiler/test/includes.test.ts`) are now "should remove the line of a glob that matches nothing" and "...a recipe glob...": the build passes, the line is gone, nothing is reported.
  - **Why:** a glob that matches nothing does nothing (S10, rule 4).
- **Changed** "should fail the build on a malformed include line" (`includes.test.ts`) is now "should leave a plain path that names no file as text"; **changed** "should name the included file of a malformed include line" to "...of a broken include line", which uses `@#nope/x.md`.
  - **Why:** `@docs/notes.txt` and `@broken/` are plain paths now, and a plain path that names no file is text with no message; only Sous's own forms can be broken.
- **Changed** "should report a malformed include line with its file and line" (`sous-plugin-compiler/test/compilation.test.ts`) to "should report a broken include line with its file and line", with `@#nope/notes.md` and the new hint (backticks or a backslash).
- **Changed** "should keep the previous output and state entry when an include is missing", "should compile every target and list every error" (`compilation.test.ts`), "should name a content target by its id in errors" (`sous-plugin-compiler/test/targets.test.ts`) and "should exit non-zero and keep the last good output" (`sous/test/integration/whole-build.test.ts`): the missing include is `@#project/missing.md` instead of `@missing.md`.
  - **Why:** a missing plain path is no longer an error, so these tests use a Sous form, which still is.
- **Changed** "should compile only the targets that read a changed file" (`targets.test.ts`): the target naming the missing `@later.md` is compiled and its output holds `@later.md`, instead of reporting "Include not found".
- **Replaced** the `looksLikeIncludeLine` and `isIncludeLine` cases in `sous-plugin-compiler/src/paths.spec.ts` with cases for `importPath`, `isIncludableFile`, `isSousIncludeForm` and the new `isIncludeLine`; `looksLikeIncludeLine` and `INCLUDE_LINE_PATTERN` are gone.
- **New** `sous-plugin-compiler/src/markdown.spec.ts` (the rows of the comparison with Claude Code), `sous-plugin-compiler/src/globs.spec.ts` (the 21-row order table), "includes anywhere in Markdown text" and "should leave a glob's binary matches out" in `includes.test.ts`, and "should order a recipe's memories like a glob include" in `sous-plugin-memories/src/listing.spec.ts`.

### `vars ask --save-locally` and `--save-shared` replace `--env-file` (sous-plugin-recipe-answers; gh-263, gh-230 item 11)

- **Removed** `sous-plugin-recipe-answers/src/env-file.spec.ts` ("resolveEnvFile()"), with the resolver it tested.
  - **Why:** Node 22 and later claim `--env-file` anywhere on their command line, so the flag never reached sous; two switches name the two files instead, and nothing is left to resolve.
- **Changed** the `describe("--env-file")` block of `src/ask.spec.ts` is now `describe("--save-locally and --save-shared")`; its tests are unchanged.
- **Changed** `e2e/scenarios/04-variables.mjs`: "--env-file .sous/.env.local writes the answer to the machine-local file" is now "--save-locally writes the answer to the machine-local file", and "an --env-file that is not one of the two allowed files fails naming both" is now "--save-locally and --save-shared together fail naming both".
- **New** "should store every answer in the file a save switch names" (`test/plugin.test.ts`).

### A rolled-back file takes the folders Sous created for it (sous-plugin-editor; gh-270)

- **Changed** "should create starter files and folders and roll them back safely" (`src/apply.spec.ts`): `directories.created` also lists `.kw`, the folder created to hold `.kw/descriptor.json`, and the rollback removes `.kw`.
  - **Why:** a new file's missing parent folders are now created, recorded and rolled back like a declared folder's.
- **New** in `src/apply.spec.ts`: "should remove the parent folders it created for a starter file", "should keep a parent folder that existed, holds other files or is still wanted", "should remove the .claude folder a set created settings.json in" and "should read a history without createdFolders as recording no folders".

### Plugin uninstall and migrate handlers refused; report lines and ids name their source (sous-plugin-handlers; gh-288)

- **Changed** in `test/plugin.test.ts`: every expected report line now starts with who reported it (`sous-plugin-a (check: a/needs-jq): ran a/needs-jq`, `acme/tool (migrate: migrate): migrated from 1.0.0 to 2.0.0`), a thrown error reads `<who>: failed: <error>`, and a recipe handler's id includes its file (`z/last/afterBuild/h.js#two`). The `migrate` and `uninstall` tests filter lines with `includes` instead of `startsWith`.
  - **Why:** report lines name the recipe or plugin and the handler, and ids name the file, as #288 asked.
- **New** in `test/plugin.test.ts`: "should refuse a plugin's uninstall handler..." and "...migrate handler...", "should name the file in the id of each of two same-named handlers", and "should name the recipe and the handler on every line it reports" (configure).

### `repo init` on GitLab: the token warning, the contribute address, no "What to do next" (sous-plugin-authoring, sous-plugin-gitlab; gh-230 item 9, gh-159)

- **New** "should warn with the host's file warning and suggest a contribute address in the host's shape" (`sous-plugin-authoring/src/scaffold/scaffold.spec.ts`).
- **Changed** "should write a pipeline that checks merge requests and releases the default branch" (`sous-plugin-gitlab/src/proposals.spec.ts`): it also expects the file's `SOUS_RELEASE_TOKEN` warning and the host's `fileUrl` shape. **New** "should fail the release job naming SOUS_RELEASE_TOKEN before anything is committed", which runs the job's check with and without the variable.

### Retired recipes stay in the index and name their replacements (sous-plugin-formats, sous-plugin-authoring, sous-plugin-recipes, sous-plugin-build)

- **Changed** "should warn about release tags for a recipe that is no longer published" (`sous-plugin-authoring/src/release/index-builder.spec.ts`) is now "should leave out a tagged version whose folder the tag does not hold": the warning says the version is left out of the index because sous could not find the recipe's folder at the tag.
  - **Why:** a recipe the repository no longer lists is now retired and kept in the index under `retired` (ADR 0042), so its tags are no longer orphans; only a tag whose tree does not list the recipe has nothing to rebuild from.
- **Changed** "should say a removed recipe leaves the index at the next release that publishes" (`sous-plugin-authoring/src/release/release.spec.ts`) is now "should say a removed recipe is recorded as retired at the next release that publishes": `--check` says "the recipe 'core/other' is retired, and the index does not record it as retired yet" instead of "the index still publishes 'core/other', which this repository does not".
  - **Why:** the next release keeps the removed recipe under `retired` rather than dropping it (ADR 0042).
- **Changed** the stand-in `recipes.lock` services in `sous-plugin-recipes/test/part-a/helpers.ts` and `sous-plugin-build/test/helpers.ts` gain `retired()`; the build's `World` gains `retired`.
- **New** retired-recipe cases in `sous-plugin-formats` (`index-file.spec.ts`, `repo-manifest.spec.ts`), `sous-plugin-authoring` (`index-builder.spec.ts`, "buildIndex() and retired recipes"), `sous-plugin-recipes` (`restore.spec.ts`, `resolve.spec.ts`, `lock-service.spec.ts`) and `sous-plugin-build` (`build.test.ts`, "the build intent and retired recipes"; `prepare.test.ts`).

### Refused tokens, strategy memory, self-managed GitLab and token downloads (sous-plugin-recipes, sous-lib-repository-hosts, sous-plugin-refs, sous-plugin-gitlab)

- **Changed** "should describe error statuses" (`sous-lib-repository-hosts/src/http-strategy.spec.ts`) and "should give reasons and fixes when a private repository cannot be read" (`sous-plugin-github/src/host.spec.ts`): each failed HTTP outcome also carries the HTTP `status`.
  - **Why:** a 401 or 403 to a token sends the next token source's token (#230 item 7), so the read chain needs the status, not only the reason's words.
- **Changed** "should word the combined error the same way for every host, through the hosts' find and fix methods" (`sous-plugin-recipes/src/part-b/index-cache/read-chain.spec.ts`): the error no longer ends with "A token reads only the index. Recipe files are downloaded with git, so building also needs git access." **Removed** the two `not.toContain("A token reads only the index")` checks in "should offer only the network fix when every attempt could not connect" and "should say the repository has no index, and offer no token, when git reached it", since the line no longer exists anywhere.
  - **Why:** the token sous finds is now handed to git for an HTTPS recipe download (#213), so a token alone builds and the line would be false.
- **Changed** the stand-in index cache in "should remove work directories an interrupted download left more than an hour ago" (`sous-plugin-recipes/src/part-b/fetch/restore-sweep.spec.ts`): it adds `downloadFirst` and `noteDownload`, which a download now calls to try the clone URL that worked first and to remember it.
- **New** in `read-chain.spec.ts`: a refused token sends the next source's token and warns once per command; a repeated token is passed over; the error names each refused token's source; a remembered strategy stays first only for `memorySeconds` from `since`; the download record survives forgetting the read strategy.
- **Changed** "should refuse nonsense store settings" (`sous-plugin-recipes/src/part-a/config-keys.spec.ts`): it also checks the new `store.strategyMemorySeconds` (a negative number is refused, `0` is accepted).
- **New** in `sous-plugin-recipes/src/part-b/fetch/restore.spec.ts`: the download gets the token and, the second time, the clone URL that worked first.
- **New** in `sous-lib-repository-hosts/src/recipe-tree.spec.ts`: the remembered URL is tried first and the URL that cloned is returned; a token reaches an HTTPS clone only through `GIT_CONFIG_*` environment variables; `tokenEnvironment()`.
- **New** in `sous-plugin-refs/src/locations/locations.spec.ts`: an HTTPS port stays on the host and an SSH port is kept apart; `buildCanonicalRepository()` keeps the HTTPS port and a sub-path out of the SSH URL.
- **New** `sous-plugin-gitlab/src/instance.spec.ts`: host matching with or without a port; HTTPS and SSH ports in clone URLs and API addresses; a sub-path from the `hosts` option, or asked of the server once, remembered and reported; SSH downloads without the sub-path; revalidating with `X-Gitlab-Content-Sha256`.

### Build output, piped tables and `config get --layers` (sous-plugin-build, sous-plugin-cli, sous-plugin-compiler, sous-plugin-inspect, sous-plugin-recipes; gh-230 items 4, 5 and 6)

- **Changed** "should return ok false on a compile error and let the next build succeed" (`sous-plugin-build/test/build.test.ts`): the build's result is the data alone (titles `[undefined]`, was `["Command Variables", undefined]`); the test now finds the Command Variables, with `Dry Run`, as the first reported message (`ReportEntryStyle.CommandVariables`), and the files line `Files: 0 would be written, 0 unchanged.` (`ReportEntryStyle.OperationSummary`).
  - **Why:** the block printed to standard output after `Done.`; a build now reports it first, on standard error.
- **Changed** "should compile without preparing or pruning" (`build.test.ts`): `compiler.compile` is called with `{ strict: true, reportEnd: false }` (was `{ strict: true }`).
  - **Why:** `sous compile` reports the files line and `Done.` itself, as `sous build` does.
- **Changed** "a second build reports every output unchanged and rewrites nothing" (`e2e/scenarios/01-basics.mjs`): it expects the files line `Files: 0 written, N unchanged.` and no `(unchanged` block, instead of an `(unchanged)` line.
  - **Why:** an unchanged file's block now prints only with `--debug`; the summary line counts it.
- **New** "should report an unchanged unit's block only at the debug level" (`sous-plugin-compiler/test/compilation.test.ts`), the `filesSummaryLine()` cases (`sous-plugin-build/src/report.spec.ts`), "should draw an operation's summary under its heading, before Done." and the two piped-width cases (`sous-plugin-cli/src/terminal-reporter.spec.ts`), the `maxLines` cases (`sous-plugin-cli/src/views/table.spec.ts`), "should keep a recipe's description to three lines" (`sous-plugin-recipes/src/part-a/intents/outputs.spec.ts`) and `sous-plugin-inspect/src/outputs.spec.ts`.

### Lockfiles are never written while a recipe is unread; doctor counts what waits; subscription add checks first (sous-plugin-recipes, sous-plugin-doctor, sous-plugin-build, sous-plugin-migrations, sous-plugin-handlers, sous; gh-291, gh-265, gh-230 items 1 and 3)

- **Changed** the `LockDiff` stand-ins (`sous-plugin-recipes/test/part-a/helpers.ts`, `sous-plugin-recipes/src/part-a/intents/outputs.spec.ts`, `sous-plugin-build/test/helpers.ts`, `sous-plugin-handlers/test/stand-ins.ts`, `sous-plugin-doctor/test/doctor.test.ts`): each diff has `changed: []`.
  - **Why:** `LockDiff.changed` lists pins whose holders (`requestedBy`) or `kind` changed while the version stayed.
- **Changed** "should lock a new subscription and mark the config changed" (`sous-plugin-build/test/prepare.test.ts`): the resolve is asked with `download: true`. The build stand-in's world gains `unreadable`. **New** "should not write the lockfile while a recipe cannot be read".
- **Changed** "should refresh the config before vars.ask and again before build" (`sous-plugin-recipes/src/part-a/intents/intents.spec.ts`): the required question is answered with `--answer`.
  - **Why:** without a terminal, a required question nothing answers now fails `subscription add` before anything is written. **New** "should write nothing when a required question cannot be asked" and "should say the version range the subscription is recorded with".
- **Changed** "should pass doctor's answers to the migrations, and not fail while one waits for an answer" (`sous-plugin-migrations/test/migrations.test.ts`): the waiting migration is a detail item `{ text, details }` with its question under it. **New** "should list each waiting migration with its own questions, and say so in the closing line".
- **New** in `sous-plugin-doctor/test/doctor.test.ts`: the closing line counting what waits, nested details and notes, an unreadable recipe reported with no fix and nothing written, and the downloads and holder changes the lockfile check reports. **New** in `sous-plugin-recipes/src/part-b/lock/lockfile-ops.spec.ts`: a holder or kind change on a pin whose version stayed.
- **New** `sous/test/integration/lockfile-unread-recipes.test.ts` (doctor, lock rebuild and build with an empty recipe store) and `sous/test/integration/subscription-add-checks-first.test.ts` (a failed subscription writes nothing; the recorded range is shown).
- **Changed** "should refuse to install a recipe whose question nothing answers" (`sous/test/integration/repositories.test.ts`): it expects "Nothing was written." and no longer unsubscribes afterwards.
  - **Why:** the subscription now fails before anything is written, so there is nothing to put back.

### Subscription add holds trust and answers until everything has passed (sous-plugin-recipes, sous; gh-230 item 1)

- **Changed** "should subscribe and run the follow-ups" (`sous-plugin-recipes/src/part-a/intents/intents.spec.ts`) is now "should subscribe, ask before writing, and run the build": a stand-in `recipe-answers.asking` holds the answers, which are written after the lockfile and 510; only `build` runs through `ctx.run`. **Changed** "should refresh the config before vars.ask and again before build" is now "should refresh the config after writing and before the build". **Replaced** "should write nothing when a required question cannot be asked" with "should write nothing when a question fails".
  - **Why:** `subscription add` asks its recipes' questions through `recipe-answers.asking` before it writes anything, instead of running `vars.ask` after writing.
- **Changed** "should not promise questions before subscribing" (`sous-plugin-recipes/src/part-a/intents/outputs.spec.ts`): the plan says the questions are asked before anything is written.
- **Changed** `sous/test/utils/in-process.ts`: `runInProcess` takes an optional `answer` for typed questions; one that throws stands for Ctrl-C.
- **Changed** "should refuse to install a recipe whose question nothing answers" (`sous/test/integration/repositories.test.ts`): it checks the lockfile is unchanged instead of expecting "Nothing was written." (the error is `vars.ask`'s own now). **New** "should not record trust in a repository when the subscription fails".
- **New** in `sous/test/integration/subscription-add-checks-first.test.ts`: "should write nothing when a question is interrupted" and "should ask before writing, then write the answer with the subscription".

### A target without an id is matched only with a target without an id (sous-lib-core, sous; gh-267 after 1.1.1)

- **Changed** "should write a skill excluded for every other harness into Claude Code's skills only" (`sous/test/integration/harness-only-targets.test.ts`): the project's config also holds the skills target `sous init` writes (no `id`), and the gated skill ships a `SKILL.tpl.md`, a reference and a script; the test expects all three in `.claude/skills/skplug/`.
  - **Why:** a target without an `id` was matched by its place among all targets, so the project's own target could take one of the gated skill's files for itself.
- **New** "should match a target without an id only with a target without an id" (`sous-lib-core/src/config/harness-merge.spec.ts`).

### Memory include lines are written with `/` separators (sous-plugin-memories; gh-305)

- **Changed** "should write a recipe's inline memory in place" (`sous-plugin-memories/test/plugin.test.ts`) and "should list inline content and write it in place" (`sous-plugin-memories/src/listing.spec.ts`): `defaultFormat` takes the function that writes a path with `/` separators (`host.globs.toPosix`), so both pass one.
  - **Why:** on Windows the memories plugin wrote `@D:\...\MEMORIES.tpl.md`, which the compiler reads only up to the first `\`, so the memories source was never compiled.
- **New** in `sous-plugin-memories/src/targets.spec.ts`: "should write a Windows path with forward slashes", "should escape each space", "should write the project's source with forward slashes on Windows" and "should write each recipe memory with forward slashes and escaped spaces on Windows".

### Each question starts with a blank line (sous-plugin-cli; gh-307)

- **Changed** "should mask the value for a secret" (`sous-plugin-cli/src/terminal-prompter.spec.ts`): the written output starts with a blank line.
  - **Why:** every question now starts with a blank line, so it stands apart from the output above it, as it did before the refactor.
- **New** "should write a blank line before each question, but not before a re-ask" (`sous-plugin-cli/src/terminal-prompter.spec.ts`).

### A search shows each recipe's latest version, not every version (sous-plugin-recipes, sous)

- **Changed** "should narrow repo list and repo search to what is installed" (`sous/test/integration/browse-flags.test.ts`): it expects the installed version, then the latest one, instead of the list "1.0.0, 1.1.0".
  - **Why:** the search table's Versions column listed every published version, so a recipe with dozens of them took most of a terminal's width and left the description a narrow strip. The column is now Latest, as in `recipe list`; the command's data still carries every version.
- **New** "should show only the latest version of a matched recipe" (`sous-plugin-recipes/src/part-a/intents/outputs.spec.ts`).

### Repository and recipe manifests need less, and the tag helpers move to sous-plugin-formats (sous-plugin-formats, sous-plugin-authoring, sous-plugin-init; gh-207)

- **Replaced** "should accept a manifest with only the required fields" and **removed** "should reject a manifest with no formatVersion" (`sous-plugin-formats/src/formats/repo-manifest.spec.ts`) with "should accept a manifest holding only recipes" and "should reject a manifest with no recipes".
  - **Why:** only `recipes` is required in `sous.repo.yaml` now; `formatVersion`, `name` and `namespaces` are optional.
- **Moved** "should round-trip a namespace, a name and a version", "should keep a prerelease version whole" and "should return undefined for a tag that is not a recipe release" from `sous-plugin-authoring/src/release/tags.spec.ts` to `sous-plugin-formats/src/tags.spec.ts` (the last renamed "should return undefined for a tag that is not a recipe release tag").
  - **Why:** the tag name helpers moved to sous-plugin-formats, which owns the formats; authoring keeps only listing the tags with git.
- **Changed** the stand-in recipe and repo manifest parsers (`sous-plugin-authoring/test/support/standins.ts`): `namespace`, `version` and `name` are optional, `recipes` may be a string, and `namespaces` is no longer filled in; the stand-in `formats.manifests` has `readNamespace`. **Changed** "should write files that round-trip through the real parsers" and "should honour explicit name and namespace overrides" in `sous-plugin-authoring/src/scaffold/scaffold.spec.ts` to read `namespaces` as optional.
  - **Why:** the stand-ins follow the formats they stand in for.
- **Changed** `sous-plugin-init/test/helpers.ts`: the context has `formats.repo-location`, which `isRecipeRepository` now uses.
  - **Why:** the list of places a repository manifest may be has one owner.
- **New** in `sous-plugin-formats`: `namespace-manifest.spec.ts`, `repo-location.spec.ts`, `tags.spec.ts`; in `repo-manifest.spec.ts`, the single-string and glob `recipes`, the `index` setting, the `published` block and `stringifyRepoManifest()`; in `recipe-manifest.spec.ts`, a manifest with no namespace and no version; in `manifests.spec.ts`, a repo manifest in `.sous/` and a namespace manifest. **New** in `sous-plugin-authoring/src/shared/repository.spec.ts`: a recipe with no namespace or version, a glob under `recipes`, and a repository manifest with no name.

### Every command runs the waiting migrations first (sous-plugin-migrations, sous-plugin-cli, sous; gh-207)

- **Replaced** "should print one line for another command and leave its result alone" and "should print nothing for sous doctor or when nothing is pending" (`sous-plugin-migrations/test/migrations.test.ts`, "the notice other commands print") with "every command runs the pending migrations first": they run without a terminal when nothing is left to ask, fail with the fixed message when a question is left, ask first with a terminal, take defaults under `--yes`, fail under `--yes` for a question with no default, skip under `--skip-failed-migrations` for that command only (the skipped migration stays pending and the next command tries it again), fail on a failed migration, and run nothing for the excluded commands.
  - **Why:** the one-line notice is gone; every command now runs the pending migrations first.
- **Changed** `sous-plugin-migrations/test/helpers.ts`: the engine also loads the CLI plugin, and `submit` takes the CLI's global arguments.
  - **Why:** the migrations plugin adds `--yes` and `--skip-failed-migrations` as `cli-global-argument` entities, a kind the CLI plugin defines; without it the engine warns that no plugin defines the kind.
- **New** "should leave a question without a default waiting under --yes" (`sous-plugin-migrations/test/migrations.test.ts`), "should read a global's aliases and share a value with the command's own flag of that name" (`sous-plugin-cli/src/parse.spec.ts`), "should run a command by a hidden alias without listing it" (`sous-plugin-cli/src/command-tree.spec.ts`), "should read a global's aliases, and list it once on a command with its own flag of that name" (`sous-plugin-cli/test/cli.test.ts`) and `sous/test/integration/migrations-every-command.test.ts`.

### A release refuses only uncommitted changes to what it publishes (sous-plugin-authoring; gh-207)

- **Replaced** "should refuse to release while anything is uncommitted" (`sous-plugin-authoring/src/release/release.spec.ts`) with "should refuse to release while a recipe file is uncommitted, listing only that file", "should refuse to release while the repository manifest is uncommitted" and "should release past uncommitted changes outside what it publishes, and leave them out of its commit".
  - **Why:** every command now runs the pending migrations first, and in the release job those rewrite the recipe repository's own project files, so a release refused every time a newer sous brought migrations. It now refuses only uncommitted changes to the recipe folders, the repository manifest and the index.
- **New** "should report only the changes inside the given paths" and "should read the paths from a root below the top of the work tree" (`sous-plugin-authoring/src/shared/git.spec.ts`).

### `sous repo init` never overwrites a file, `--force` means `--yes`, and `--for-project` (sous-plugin-authoring, sous; gh-207)

- **Replaced** "should refuse to overwrite an existing repository without --force" and "should overwrite an existing repository when forced" (`sous-plugin-authoring/src/scaffold/scaffold.spec.ts`) with "should skip the files that already exist and name them" and "should overwrite existing files when asked to"; **replaced** "should refuse to re-initialize an existing repository" (`sous/test/integration/repo-commands.test.ts`) with "should leave an existing repository's files as they were".
  - **Why:** the scaffold skips a file that exists, naming it, and `--overwrite` replaces it; `--force` is now an alias of `--yes`.
- **Changed** "should write every file a new repository needs" and "should write files that round-trip through the real parsers" (`scaffold.spec.ts`), "should scaffold a repository whose files all parse" (`repo-commands.test.ts`) and "should print the plan and change nothing on a dry run" (`sous/test/integration/repo-release.test.ts`): they expect no `sous.index.json`, and a manifest that starts with the header line and holds neither `index` nor `published`. **Removed** "should record the given timestamp in the index" (`scaffold.spec.ts`).
  - **Why:** a new manifest embeds the published data, which the first release writes, so the scaffold writes no index.
- **Changed** "should warn with the host's file warning and suggest a contribute address in the host's shape" (`scaffold.spec.ts`), now "should warn with the host's file warning": the manifest is written whole by `stringifyRepoManifest`, which keeps no comments, so the commented `contribute` suggestion is gone.
- **Changed** "should take every answer to a question as an input field" and "should register repo.release, repo.submit, repo.contribute and repo.init" (`sous-plugin-authoring/test/plugin.test.ts`): `repo.init` has `overwrite`, `forProject`, `inSousDirectory`, `workflow`, `example` and `readme`, no `force`, and its `--yes` is also spelled `--force`.
- **Changed** the stand-in repo manifest parser (`sous-plugin-authoring/test/support/standins.ts`): it has `stringify` and `embeddedIndex`, as `formats.repo-manifest` does, because the scaffold writes the manifest through it.
- **New** in `scaffold.spec.ts`: "should add its block to an existing .gitignore and keep the other lines", "should write the manifest into .sous/ when asked to", "should refuse the project switches without --for-project", and a `--for-project` block (manifest only without a terminal, the three questions in order, the switches, `--yes`, `--in-sous-directory`, an existing manifest kept or overwritten). **New** "should not run init with --for-project" (`plugin.test.ts`) and `sous/test/integration/repo-init.test.ts`.

### Describing and settling published data move to sous-plugin-recipes (sous-plugin-recipes, sous-plugin-authoring; gh-207)

- **Moved** every test in `sous-plugin-authoring/src/release/settle.spec.ts` to `sous-plugin-recipes/src/part-b/published/settle.spec.ts`, unchanged except for its imports: the stand-ins come from `sous-plugin-recipes/test/published/standins.ts`, and the repository it settles is typed `PublishedRepo`.
  - **Why:** settling dependencies written several ways, and describing what each version publishes, moved to the `recipes.published` service, so `sous repo release` and every client reading a repository share one implementation.
- **New** `sous-plugin-recipes/test/published/standins.ts`: the ref parser, ref format and resolver stand-ins the settle tests used, copied from `sous-plugin-authoring/test/support/standins.ts` (which keeps them for authoring's own tests), with the real index parser.
- **Changed** `sous-plugin-authoring/test/support/standins.ts`: `testTools()` has `published`, the real `PublishedData` over the stand-ins. **Changed** `sous-plugin-authoring/test/plugin.test.ts` and `test/real-plugins.test.ts`: the sous-plugin-recipes stand-in provides `recipes.published`.
  - **Why:** authoring reaches describing and settling through `recipes.published`.
- **New** `sous-plugin-recipes/src/part-b/published/tree-reader.spec.ts` and `snapshot.spec.ts`: reading a working tree and a commit in the git object store, and a repository from either; each builds its git repository in a temporary directory. **New** in `sous-plugin-formats/src/repo-location.spec.ts`: "should look through the file probe it is given". **New** in `sous-plugin-recipes/test/published/standins.ts`: the real formats and git runner on the tools, and helpers that build a git repository.
- **Changed** `sous-plugin-authoring/test/support/standins.ts`: the stand-in `manifests.find` takes a file probe, a stand-in `formats.repo-location` is added, and `published` gets both, the parsers and the git runner.
  - **Why:** `validateRepo` reads the working tree through `recipes.published`'s `readSnapshot`, and a version rebuilt from a tag reads its manifests from the git object store the same way.

### A project's own recipes (sous-plugin-recipes, sous-plugin-build, sous-plugin-handlers, sous-plugin-recipe-answers, sous; gh-47)

- **Changed** the stand-in active recipes in `sous-plugin-recipes/src/part-b/namespaces/namespace-resolver.spec.ts` (typed `LockedActiveRecipe`), `sous-plugin-skills/test/helpers.ts` and `sous-plugin-recipe-answers/test/stand-ins.ts` (cast to `ActiveRecipeEntity`). No expectation changed.
  - **Why:** `ActiveRecipeEntity` is now a union of a locked recipe and one of the project's own recipes, whose `version` and `hash` are optional, so a stand-in built from overrides names which one it is.
- **New** `sous-plugin-recipes/src/part-b/project/finder.spec.ts` (path expansion and namespace inference), `project-contributor.spec.ts` (the `projectRecipes` defaults and `exclude`), `fetch/fetch-contributor.spec.ts` (`replacedByProject()`); in `lock/reachable.spec.ts`, reaching what a project recipe holds; in `resolver/resolve.spec.ts`, a project recipe as a holder; in `plugins/recipe-plugins.spec.ts`, `mayRunCode()`; `sous-plugin-build/src/prepare.spec.ts` (`projectHoldsMatch()`); `sous/test/integration/project-recipes.test.ts` (a real build of a project with `.sous/recipes/`).

### A recipe manifest drops a key it does not know with a warning, and takes `recommends` (sous-plugin-formats)

- **Replaced** "should reject an unknown top-level key", "should reject an unknown key inside a variable definition", "should refuse an unknown key inside plugin" and "should refuse a purpose that does not exist" (`sous-plugin-formats/src/formats/recipe-manifest.spec.ts`) with "should drop an unknown top-level key with a warning", "should drop an unknown key inside a variable definition with a warning", "should drop an unknown key inside plugin with a warning" and "should drop a purpose that does not exist with a warning".
  - **Before:** each unknown key failed the parse with "unknown key '...'. This is likely a typo".
  - **Now:** the key is dropped from the result, and one warning naming the file, the key and its path is handed to the caller.
  - **Why:** recipe manifests now accept keys they do not know, with a warning, so a manifest written for a newer sous still reads in an older one. Ruling by the user, choosing "manifests from now on accept keys they don't know, with a warning" (2026-12-03).
- **New** in `recipe-manifest.spec.ts`: a real problem beside an unknown key, an unknown key in a content group, no warning callback, the `recommends` list (both entry forms, namespace refs, bad refs, a bad entry, a duplicate across forms, an unknown key in an object entry) and `recommendationsOf()`; in `index-file.spec.ts`, a version's `recommends`; in `parsers.spec.ts` and `manifests.spec.ts`, warnings from `formats.recipe-manifest` and `formats.manifests`.

### A release settles and records `recommends` (sous-plugin-recipes, sous-plugin-authoring)

- **Changed** "should keep the reading whose index publishes what it names" (`sous-plugin-recipes/src/part-b/published/settle.spec.ts`): the settled answer now also carries `namespace: "d"`.
  - **Why:** a recommendation of a whole namespace is recorded in the index under the namespace's bare name, so settling says when the reading it kept named a namespace.
- **Changed** `sous-plugin-authoring/test/support/standins.ts`: `testTools()` takes `recipeManifest`, the recipe manifest format both authoring and its `recipes.published` use.
  - **Why:** the recipe manifests are read by `recipes.published` (`readSnapshot`), so a test that needs the real format (one that drops an unknown key with a warning) hands it to both.

### Recommendations are offered by `subscription add` and `update` (sous-plugin-recipes)

- **Changed** the plan fixtures in "the update plan outputs" and "the subscription update outputs" (`sous-plugin-recipes/src/part-a/intents/outputs.spec.ts`): each plan now carries `recommendations: []`.
  - **Why:** an update plan lists the recommendations still outstanding, so `RecipeUpdatePlan` has a `recommendations` field.
- **New** `sous-plugin-recipes/src/part-a/recommendations.spec.ts`; "the recommendation outputs" in `outputs.spec.ts`; "recommendations on subscription.add and update" in `intents.spec.ts`; `displayReason()` and `recommendationListings()` in `catalog.spec.ts`; the `declinedRecommendations` key in `config-keys.spec.ts`; dropping `declinedRecommendations` from a recipe's layer in `config-layers.spec.ts`; "recommended recipes" in `sous/test/integration/subscription-update.test.ts`, with `buildFixtureRepo` (`sous/test/utils/fixture-repo.ts`) taking a recipe's `recommends`.

### Clients read `sous.repo.yaml` first, and a tags-only repository through its tags (sous-plugin-recipes, sous-lib-repository-hosts, sous-plugin-formats, sous-plugin-git, sous-plugin-host, sous-plugin-authoring, sous; gh-207)

- **Changed** the fake hosts in `sous-plugin-recipes/test/part-b/helpers.ts` (`fakeHost`), `src/part-b/index-cache/index-cache.spec.ts` (the shared `host()` and "should read --latest and fetchUpstream through a strategy that sees the current index"), `src/part-b/fetch/restore.spec.ts` ("should download a pinned version of a retired recipe from its tag") and `src/part-b/published/settle.spec.ts` (the `readIndexThroughHost()` block's `host()`): they serve only a root `sous.index.json` and answer every other path with a 404, instead of answering every path with the index. `fakeHost`'s read count now counts each check's first read (`sous.repo.yaml`), so a check still counts once.
  - **Why:** a client now reads `sous.repo.yaml` first, at the root and then in `.sous/`, and reads a root `sous.index.json` only when neither holds a manifest. A host answering every path with the index would hand the index back as the manifest.
- **Changed** the `IndexCacheCore` set-ups in `index-cache.spec.ts`, `restore.spec.ts` and `src/part-b/core/seed.spec.ts`: they pass `formats` (the real manifest formats, from the new `readFormats()` in `test/part-b/helpers.ts`), which the index cache reads the manifest with.
- **Changed** the stand-ins that build a `SousHomePaths` or a git runner (`sous-plugin-compiler/test/stand-ins.ts`, `sous-plugin-harnesses/test/stand-ins.ts`, `sous-plugin-variables/test/helpers.ts`, `sous-plugin-host/src/sous-home.spec.ts`, `sous-plugin-authoring/test/support/standins.ts`, `sous-plugin-recipes/test/published/standins.ts`): they have `tagCache`, `download`, `formats.repo-location`'s `candidates()`, and `PublishedTools`' `hash` and `tags`, as the contracts they stand in for now do.
- **New** in `settle.spec.ts`: "should read an index embedded in the repository manifest, and nothing else", "should follow a manifest in .sous/ to the index file it names" and "should hand a tags-only repository to the tags reader". **New** in `sous-plugin-formats/src/repo-location.spec.ts`: "should list the root's manifest names before those in .sous/" and "should name exactly the paths locateRepoManifest looks at". **New** "should run a download command with ssh in batch mode and the download time limit" (`sous-plugin-git/test/runner.test.ts`), `sous-lib-repository-hosts/src/git-tags.spec.ts`, `sous-plugin-authoring/test/tags-index.test.ts` (the index built from tags equals the one a release writes for the same repository; only new tags are fetched; a read without the refs services leaves dependencies out and a later one fills them in without fetching; 50 recipes and 500 tags load in under 10 s with nothing cached and under 2 s cached) and `sous/test/integration/published-data.test.ts` (an index embedded in `.sous/sous.repo.json`, a tags-only repository, and installing from both through the CLI).
- **New** `sous-plugin-recipes/src/part-b/index-cache/published-read.spec.ts` (where a manifest is found and what each form of it leads to); in `read-chain.spec.ts`, "should try only the strategy a read is limited to", "should tell a missing file from a failed read, and keep the remembered strategy for a missing one" and `saysMissing()`; in `index-cache.spec.ts`, the block "IndexCacheCore reading sous.repo.yaml first" (an embedded index in one request and its ETag, a manifest in `.sous/`, a tags-only repository without a builder, a repository with nothing to read, and a linked checkout).

### Release writes the published data where the manifest keeps it (sous-plugin-authoring, sous-plugin-recipes, sous-plugin-formats, sous; gh-207, gh-47)

- **Changed** the repository `beforeEach` in `sous-plugin-authoring/src/release/release.spec.ts` (and the tests that rewrite the manifest, "should publish recommendations and warn about what they ask of subscribers" among them), `test/real-plugins.test.ts`, and the repositories of `sous/test/integration/repo-release.test.ts`, `repo-contribute.test.ts` and `recipe-sets.test.ts`: each manifest names `index: sous.index.json` (the CLI tests through the new `pinIndexFile` in `sous/test/utils/git-repo.ts`). No expectation changed for it.
  - **Why:** a repository that has published nothing now embeds its published data in `sous.repo.yaml` on its first release; these tests read `sous.index.json`, or append recipe folders to the end of the manifest, so they keep the index file form. The embedded and tags-only forms have tests of their own.
- **Replaced** "should pass --check and report drift that waits for the next release" and "should say a removed recipe is recorded as retired at the next release that publishes" (`release.spec.ts`) with "should pass --check and report drift that the next release rewrites" and "should record a removed recipe as retired even when nothing new is published"; **changed** the CLI's "should pass --check and report drift that waits for the next release" (`repo-release.test.ts`) to "should pass --check and report drift that the merge rewrites".
  - **Why:** a release with no new version now rewrites and commits the published data when it differs, which is how a retirement is published.
- **Changed** "should tag dependency-first and record the dependency's range" (`release.spec.ts`), now "...embedded on a first release": its manifest names no index, so it checks the embedded `published:` block, the header and marker lines, and the `Sous-Hash` line of the tag. **Changed** "should refuse to run outside a recipe repository" to "...without being told to create one": a release now offers to create `sous.repo.yaml`, failing without a terminal by naming `--create-manifest`. **Changed** "should not say to raise versions that are already raised": the step is "Write the published data into sous.index.json".
- **Replaced** "should report a recipe whose namespace the repo manifest does not declare", "should report a recipe manifest with no namespace or no version", "should report a glob pattern under recipes" and "should refuse a repository manifest with no name" (`sous-plugin-authoring/src/shared/repository.spec.ts`) with "should accept a recipe whose namespace the repo manifest does not declare", "should work out a missing namespace, and read a missing version as the first", "should expand a glob pattern under recipes" and "should name a repository with no name after its folder"; **changed** "should report two recipes publishing the same key" to the finder's message. **New** "should report a namespace described twice".
  - **Why:** namespaces need no declaration, `recipes` may hold patterns, `name` is optional, and a recipe with no version or namespace is released with its first version and the namespace the finder works out.
- **Replaced** "should report every entry it cannot read" and "should read the folders a given expansion returns" (`sous-plugin-recipes/src/part-b/published/snapshot.spec.ts`) with "should report every entry it cannot read" (new expectations) and "should expand patterns and work out namespaces the same in every tree"; **removed** the `literalRecipePaths()` block.
  - **Why:** `readSnapshot` expands the `recipes` paths through `recipes.finder` instead of an expander option, and keeps recipes with no namespace in the manifest.
- **Changed** `sous-plugin-recipes/src/part-b/project/finder.spec.ts`, `sous-plugin-recipes/test/published/standins.ts`, `sous-plugin-authoring/test/support/standins.ts`, `test/plugin.test.ts`, `test/real-plugins.test.ts` and `test/tags-index.test.ts` (whose equivalence test also names `index: sous.index.json`, since it reads that file): the finder takes the recipe and namespace manifest parsers, the published-data tools take the finder and the globs, the authoring tools take `repoLocation`, `projectRoot`, `configName`, `projectRecipes` and `projectRecipePaths`, and the stand-in repository location looks in `.sous/` too and uses the real `publishedDataOf`.
  - **Why:** the finder reads through a tree reader, and release reads the config's name, the project's own recipes and the published-data location.
- **Changed** "should say so when there is no upstream branch to compare with" (`sous-plugin-authoring/src/submit/submit.spec.ts`) and "should run the submission preflight and send nothing on a dry run" (`repo-release.test.ts`): the check is named "the published data", not `sous.index.json`. **New** "should refuse a change to the embedded published data, and only that".
- **New** "should match a pattern at the root, without entering dot-folders or node_modules" (`sous-plugin-recipes/src/part-b/project/finder.spec.ts`). **New** `sous-plugin-authoring/test/release-forms.test.ts` (tags only on a machine and with `--ci --push`, an index file at the path `index` names, an index file beside a manifest in `.sous/`, embedded with patterns and namespace files, the private dependency question, creating a missing manifest) and "should keep extension keys after the hand-edited fields" (`sous-plugin-formats/src/formats/repo-manifest.spec.ts`).

### `core` in `sous`, and `the-pantry` (sous-plugin-recipes, sous-plugin-formats, sous; gh-207)

The built-in repositories are now `sous` (which publishes `core` and cannot be switched off) and `the-pantry`
(the official recipe repository); `sous-recipes` is no longer built in, and a migration moves projects off it.

- **Changed** the configs that kept the built-in repository out with `repos: { "sous-recipes": { enabled: false } }`
  to `repos: { "the-pantry": { enabled: false } }` plus `subscriptions: { core: { enabled: false } }`:
  `sous-plugin-recipes/src/part-b/resolver/resolver-service.spec.ts`, `src/part-b/lock/lock-service.spec.ts`,
  `src/part-b/namespaces/namespace-resolver.spec.ts`, `test/part-a/index-lookups.test.ts`,
  `test/part-a/required-plugins.test.ts`, `test/part-b/fetch.test.ts`, `test/part-b/intents.test.ts`;
  `sous/test/bin.test.ts` and `sous/test/integration/` browse-flags, build-order, build-removed-outputs,
  catalog-commands, codex-memories, config-errors-name-files, copied-project, fresh-clone-offline,
  harness-only-targets, help-and-flags, holder-pins, launch-passthrough, lock-index-hash, lockfile-unread-recipes,
  manifest-answer-conditions, memories-view, migrations-every-command, project-recipes, recipe-answers,
  recipe-sets, recipe-trust, repo-commands, repo-contribute, repo-link-branches, repositories, secret-answers,
  ssh-repo-url, subscription-add-checks-first, subscription-update, whole-build. No expectation changed.
  - **Why:** `sous-recipes` is no longer built in, and only the `core` subscription drops the core recipe.
- **Changed** `sous-plugin-recipes/src/part-b/core/core-contributor.spec.ts`: expected `repos.sous-recipes` with
  `provider: "github"`, the seeded store and index under `github.com/sous-io/sous-recipes`, and core dropped when
  `sous-recipes` was switched off -> expects `repos.sous` and `repos.the-pantry` with no `provider`, the store and
  index under `github.com/sous-io/sous`, core kept when `the-pantry` is off, and a mirror URL on `the-pantry`
  merged field by field.
  - **Why:** core comes from `sous`; the built-in entries name no provider, so a project can point one elsewhere.
- **Changed** `sous-plugin-recipes/src/part-b/core/core-recipe.spec.ts`, `seed.spec.ts`, `seed-stamp.spec.ts`:
  `OFFICIAL_REPO_*`, `builtInRepoEntry`, the packaged path `recipes/core/sous-skills` and an index named
  `sous-recipes` -> `builtInSousRepoEntry` and `builtInPantryRepoEntry`, `.sous/recipes/core/sous-skills` found from
  this checkout and `recipes/core/sous-skills` in a package layout, identity `github.com/sous-io/sous`, index `sous`.
  - **Why:** the core recipe moved to `.sous/recipes/` in this repository and is published from `sous`.
- **Changed** `sous-plugin-recipes/src/part-a/trust.spec.ts`: the built-in trusted entry `sous-recipes` ->
  `the-pantry`. **Changed** `src/part-a/config-keys.spec.ts` ("should require a url"): the message is now
  "is required". **Changed** `sous-plugin-formats/src/formats/repo-manifest.spec.ts`: the fixture that called
  itself the official repository is named `the-pantry`.
  - **Why:** the official repository is `the-pantry`; a `repos` entry with only `enabled: false` needs no URL.
- **Changed** `sous/test/integration/core-namespace.test.ts`: the store, cached index and lockfile under
  `sous-recipes` -> `sous`; "should honour the opt-out" (switching `sous-recipes` off) -> `repos.sous.enabled:
  false` is refused; `repo list` shows `sous` and `the-pantry`. **Changed** `subscription-messages.test.ts`: store
  and index paths under `sous`. **Changed** `secret-answers.test.ts`, `project-install-e2e.test.ts`: the core recipe
  is read from `.sous/recipes/core`.
  - **Why:** core comes from `sous`, which cannot be switched off, and lives at `.sous/recipes/core/` here.
- **Changed** `sous/test/integration/repo-commands.test.ts`: `repo remove sous-recipes` switched it off -> `repo
  remove the-pantry` switches it off, and `repo remove sous` is refused.
  - **Why:** the built-ins changed, and the `sous` repository cannot be switched off.
- **Changed** `sous/test/integration/browse-flags.test.ts` ("not checked: browse" -> "not checked: sous, browse.")
  and `subscription-update.test.ts` (two tests: "Nothing to update" -> "No updates found in the repositories sous
  could read. It could not read the index of 'sous'").
  - **Why:** `sous` is always trusted, and the tests run offline.
- **Changed** `sous/test/integration/sync-core-version.test.ts`: the manifest at `recipes/core/sous-skills` and
  three lockfile tests -> the manifest at `.sous/recipes/core/sous-skills`, and one test that a lockfile is left
  byte for byte.
  - **Why:** `pnpm version:sync` no longer moves a lockfile entry; this repository uses its core recipe live.
- **Changed** `sous/vitest.config.ts`: every child process gets a `fetch` that refuses anything but localhost
  (`test/fixtures/offline-fetch.mjs`), `GIT_ALLOW_PROTOCOL=file` and a dummy `GITHUB_TOKEN`.
  - **Why:** with `sous` always trusted, tests would otherwise reach github.com.
- **New** `sous-plugin-recipes/src/part-b/moved/moved.spec.ts` and `migration.spec.ts` (the moved table, the
  lockfile move, the exact-pin rule, `varMappings`, the config edits, the offline failure); in
  `src/part-a/config-keys.spec.ts`, the `repos.sous.enabled: false` error and url-less entries; in
  `src/part-a/intents/intents.spec.ts`, `listRepos` leaving out an entry with no URL;
  `sous/test/integration/moved-off-sous-recipes.test.ts` (a project pinned to `sous-recipes`, migrated against a
  local `the-pantry`, then built).
- **Changed** "should write every file a new repository needs" (`sous-plugin-authoring/src/scaffold/scaffold.spec.ts`):
  the files listed now include `.gitattributes`. **New** in the same file: "should add LF line endings to
  .gitattributes and keep the other lines".
  - **Why:** `sous repo init` writes a `.gitattributes` block (`* text=auto eol=lf`), because sous hashes recipe
    files byte for byte and a CRLF checkout would change every hash.

### A variable with a default is not asked at subscribe or update, unless its priority is high (sous-plugin-formats, sous-plugin-recipe-answers, sous-plugin-recipes, sous-plugin-authoring; gh-191)

- **Changed** "should use a required variable's default without a terminal" (`sous-plugin-recipe-answers/src/ask.spec.ts`): the variable is now in `report.defaulted`, and `report.skipped` is empty.
  - **Before:** the variable was in `report.skipped` with the reason "no answer yet, so its default is used: prompts/skills".
  - **Why:** every run that uses a default (a subscription, an update, or any run without a terminal) now lists it under "Defaults used", with the command that changes it, instead of as left unanswered.
- **Changed** "should skip variables answered up front" (same file): the expected report has `defaulted: []`.
  - **Why:** the report has a `defaulted` list.
- **Changed** "should not promise questions before subscribing" in `sous-plugin-recipes/src/part-a/intents/outputs.spec.ts` : the line about variables, "that require an answer and have none yet are asked about before anything is written" -> "that have no answer yet are asked about before anything is written, unless the recipe lets their default answer them".
  - **Why:** subscribing no longer asks a variable whose default answers it.
- **New** in `sous-plugin-recipes/src/part-a/intents/outputs.spec.ts`: "should describe a question by its default and its priority". In `sous/test/integration/subscription-update.test.ts`: "variables with a default at subscribe and update (gh-191)".
- **New** in `sous-plugin-authoring`: "should warn which sous reads a variable's priority" (`src/release/release.spec.ts`) and "checkManifestFeatures()" (`src/shared/repository.spec.ts`). The `recommends` warning keeps its text; it now comes from the one list of manifest features and the first sous that reads each.
- **New** in `sous-plugin-formats`: `priority` in `recipe-manifest.spec.ts` and `index-file.spec.ts`. In `sous-plugin-recipe-answers`: "askForMissing() while subscribing or updating" and the defaults in `askSummary()` (`ask.spec.ts`), the combined priority (`combine.spec.ts`), a definitions file's priority (`definitions.spec.ts`), and "asking for a subscription or an update (gh-191)" (`test/plugin.test.ts`).

### An empty answer is valid only with `allowEmpty: true` (sous-plugin-formats, sous-plugin-recipe-answers, sous-plugin-build, sous-plugin-authoring; gh-320)

- **Changed** "should accept an empty answer to an optional variable" (`sous-plugin-recipe-answers/src/validate.spec.ts`) -> "should refuse an empty answer to an optional variable that does not allow it".
  - **Before:** an optional variable accepted `""`.
  - **Why:** the user ruled that an empty answer is valid only when the definition sets `allowEmpty: true` (gh-320, "Rulings made", item 1).
- **Changed** "should list recommends from 1.2.0 and priority from 1.4.0" (`sous-plugin-authoring/src/shared/repository.spec.ts`) -> "should list recommends from 1.2.0, priority from 1.4.0 and allowEmpty from 1.5.0".
  - **Why:** `allowEmpty` is a manifest feature only sous 1.5.0 or later reads.
- **New** in `sous-plugin-formats`: `allowEmpty` in `recipe-manifest.spec.ts` and `index-file.spec.ts`. In `sous-plugin-authoring`: "should warn which sous reads a variable's allowEmpty" (`src/release/release.spec.ts`) and "should count taking allowEmpty away as tightening, and giving it as not" (`src/submit/changelog.spec.ts`). In `sous-plugin-recipe-answers`: empty answers in `validate.spec.ts`, `combine.spec.ts`, `ladder.spec.ts`, `answers.spec.ts`, `ask.spec.ts`, `preanswers.spec.ts` and `test/plugin.test.ts`. In `sous-plugin-build`: "reportEmptyAnswers()" (`src/report.spec.ts`).

### The worktree setup replaces Husky (sous-plugin-init, sous; #323)

`sous init hooks` writes a generated `scripts/init-new-worktree.mjs`, hooks in `.githooks/` that run it,
`core.hooksPath`, an after-install package script and a Claude Code settings layer, instead of Husky and a marked
block in each hook (ADR 0047).

- **Replaced** every test in `sous-plugin-init/src/hooks.spec.ts` ("hookBlock()", "applyHookBlock()",
  "composeScript()", "manualLines()") with "hookFile()", "composeAfterInstall()" and "settingsLayer()".
  - **Why:** a hook is now a whole file that runs the script, written once; the package script gains the
    script's call instead of Husky and `sous build`.
- **Replaced** the tests in `sous-plugin-init/src/doctor-check.spec.ts` (Husky's hooks on and off, the fix running
  `init.hooks --install`, a project without a `package.json`) with "should find the hooks on", "should report
  hooks that are off, and fix it by setting core.hooksPath only", and two tests that a project without tracked
  `.githooks/` gets no message.
  - **Why:** the check now reports only tracked hooks that `core.hooksPath` does not point at, and its fix only
    sets that setting (Luke's ruling, S14 "Changes", 2026-12-05).
- **Replaced** `sous-plugin-init/test/init-hooks.test.ts` (Husky and the prepare script, the pull-hook and
  install questions, `--no-install`, a failed install, the lines to add by hand) with tests of the files written
  and `core.hooksPath`, `--no-pull-hooks`, the project's own hooks folder, the after-install call and the
  generated script, a dry run, a second run, files kept, `--overwrite` asking per file, and `--overwrite`
  without a terminal naming `--yes`.
  - **Why:** the install and its questions are gone; existing files are kept unless `--overwrite`.
- **Changed** the "init and the git hooks" tests in `sous-plugin-init/test/init.test.ts`: one question instead of
  two, the three hooks and `.githooks/` instead of `post-checkout` in `.git/hooks/`, init always building (the
  test "should skip its own build when the install it ran builds" became "should add the after-install call to
  the package script, and build"; "should build by itself when the install is declined" became "should warn that
  --install does nothing"), and the stop below the top of the repository naming no lines to add by hand. **New**
  "should write only the script under --worktree-script" and the block "init on a project already set up".
  - **Why:** init no longer runs an install, and `--hooks` and `--worktree-script` now work on a set-up project.
- **Changed** `sous-plugin-init/test/index.test.ts`: the init input gains `worktreeScript` and `overwrite`, and
  the `init.hooks` input gains `overwrite`, with `install` last and hidden.
- **Changed** `sous-plugin-init/test/helpers.ts`: the stand-in git answers `config core.hooksPath` and `ls-files`;
  the stand-in processes are gone.
- **New** `sous-plugin-init/src/worktree-script.spec.ts` and `sous-plugin-init/test/worktree-script.test.ts` (the
  script and hooks run for real in a temporary repository: a new worktree, files never overwritten nor copied
  into the main checkout, builds only when inputs changed, a rebase and an amend, the session start, a fresh
  clone's after-install).
- **Changed** the e2e scenarios `e2e/scenarios/01-basics.mjs` ("init --hooks sets up .githooks, the script and the
  prepare script") and `e2e/scenarios/08-update.mjs` (`init hooks --yes` per package manager checks the
  after-install script and `core.hooksPath` is `.githooks`).

### Version settings, and always-pull carries down (sous-plugin-recipes, sous-plugin-build, sous-plugin-settings, sous; #330, #136, #107)

- **Changed** `sous-plugin-build/test/helpers.ts`: the stand-in recipes plugin adds the `versions` config key and
  registers the real `recipes.versions` service over the stand-in config and lockfile.
  - **Why:** the build now asks `recipes.versions` whether a recipe always pulls, instead of reading the
    repository and subscription entries itself, so without the service nothing would move.
- **Changed** `sous-plugin-recipes/src/part-a/config-keys.spec.ts`: the `problems` helper accepts the `versions`
  key. **New** "should accept version settings, and name what is wrong with them".
- **New** `sous-plugin-recipes/src/part-a/version-settings.spec.ts` (the order in which each setting decides,
  carry-down, a `false` stopping it, disagreements), resolver tests for the project's range and prerelease
  settings in `src/part-b/resolver/resolve.spec.ts`, `src/part-a/settings/*.spec.ts`, two build tests in
  `sous-plugin-build/test/prepare.test.ts` (carry-down with the reason, a disagreement warning and a relock),
  `whyMoved()` in `sous-plugin-build/src/report.spec.ts`, `sous-plugin-settings/src/settings.spec.ts`, and
  `sous/test/integration/version-settings.test.ts` (set, get and unset end to end).
  The settings read a boolean with the shared `indicatesEnabled` from `sous-plugin-api` (ADR 0051), whose own tests
  cover it, so `sous-plugin-recipes` has no `indicates-enabled.spec.ts` of its own.

### One function reads every yes-or-no value from text (sous-plugin-api and its callers; #331)

`indicatesEnabled` in `sous-plugin-api` replaces `canonicalBoolean` and every word list of its own (ADR 0051).

- **Changed** "should coerce the usual words for a boolean" in `sous-plugin-recipe-answers/src/validate.spec.ts`:
  it also checks `Enabled` and `disable`, and the error for `maybe` now lists every spelling instead of saying
  "must be 'true' or 'false'".
  - **Why:** a boolean answer takes every spelling `indicatesEnabled` reads, and its error names them.
- **Changed** "should report a flag given a value it cannot take" in `sous-plugin-cli/src/parse.spec.ts`: it
  uses `--version=x` instead of `--debug=yes`.
  - **Why:** a boolean flag given a value now reads it, so `--debug=yes` is valid. **New** "should read every
    spelling of a boolean given to a boolean flag" and "should report a boolean flag given a value that is not
    a boolean".
- **Changed** "should confirm with yes, no or the default" in `sous-plugin-cli/src/terminal-prompter.spec.ts`,
  now "should confirm with any spelling of yes or no, or the default", and "should allow prompts only in an
  interactive terminal" (the same file) gains `CI` values `no`, `OFF`, `disabled`, `1`, `yes` and `github`.
  - **Why:** the `[Y/n]` question and `CI` are read with `indicatesEnabled`.
- **Changed** "should treat empty, 0, false, no and off as off and anything else as on" in
  `sous/src/hand-off.spec.ts`, now "should treat unset, empty and every off spelling as off and anything else
  as on", with `f`, `n`, `disable` and `Disabled` added.
  - **Why:** `isEnvFlagOn` reads with `indicatesEnabled`.
- **Changed** "should give a boolean answer as true or false, and name it a boolean" in
  `sous-plugin-recipe-answers/src/answers.spec.ts` and `convertValue()` in `sous-plugin-cli/src/flags.spec.ts`:
  more spellings, and the error for a value that is not one.
- **New** `sous-plugin-api/src/booleans.spec.ts`, `sous-plugin-cli/src/front-end.spec.ts` (`SOUS_DEBUG`), "should
  read FORCE_COLOR's color levels and every boolean spelling" (`sous-plugin-cli/src/terminal/layout.spec.ts`),
  "should default a boolean question to the stored answer in any spelling"
  (`sous-plugin-recipe-answers/src/ask.spec.ts`), "should read any spelling of a boolean for a yes-or-no question"
  (`sous-plugin-migrations/test/migrations.test.ts`), "confirms with any spelling of a boolean the client sends as
  text" (`sous-plugin-mcp/src/prompter.spec.ts`) and "should read any spelling of a boolean for relative"
  (`sous-plugin-compiler/src/liquid/listFiles.spec.ts`).

### Every report of an update says what it changes (sous-plugin-formats, sous-plugin-api, sous-plugin-cli, sous-plugin-recipes, sous-plugin-authoring, sous-plugin-build; gh-108, ADR 0052)

- **Moved** "compareVariables()" ("should flag removals and tightening, and nothing else") and "isTightened()" (both tests) from `sous-plugin-authoring/src/submit/changelog.spec.ts` to `sous-plugin-recipes/src/part-b/published/changes.spec.ts`.
  - **Before:** `compareVariables(recipe, before, after)` lived in the submit changelog and returned each change with its recipe.
  - **Now:** `compareVariables(before, after)` belongs to `recipes.published` and returns the changes without a recipe; the moved test also checks an added variable. The changelog spec gains "should list each variable change under its recipe" in their place, and every `buildChangelog` call there passes the comparer.
  - **Why:** the update summary compares variables too, and one comparison serves both (L1, L2).
- **Changed** "should publish a tagged version, with its hash, tag and release date" (`sous-plugin-authoring/src/release/index-builder.spec.ts`).
  - **Before:** the first build of an index reported no problems.
  - **Now:** it reports one warning, that only sous 1.6.0 or later reads the `contents` the published data now records.
  - **Why:** the first release that records contents in a repository says which sous reads them (ADR 0052).
- **Changed** "should equal the index a release writes for the same repository" (`sous-plugin-authoring/test/tags-index.test.ts`): `core/base` gains a `contents` group, and the test checks that the index built from tags records its contents, with a new hash for a changed item.
  - **Why:** both forms record `contents`, and must agree.
- **Changed** `sous-plugin-build/test/helpers.ts` (a stand-in `recipes.changes` and `world.changeSummaries`) and `sous-plugin-recipes/src/part-a/intents/intents.spec.ts` (the real `recipes.changes` over the test's services).
  - **Why:** `build.prepare` and `recipe.plan-update` ask `recipes.changes` what each update changes.
- **New**: "should record each version's contents, and warn once which sous reads them" (`index-builder.spec.ts`); `contents.spec.ts` and `changes.spec.ts` in `sous-plugin-recipes/src/part-b/published/`; "should summarize what each moved pin changes under its line" (`intents.spec.ts`); "should carry what each newer version and each moved pin changes" (`sous-plugin-build/test/prepare.test.ts`); "should show what each moved pin and each newer version changes" (`sous-plugin-build/src/report.spec.ts`); "should read a version's contents, ..." (`sous-plugin-formats/src/formats/index-file.spec.ts`); "should carry the facts under list items and entries" (`sous-plugin-api/src/outputs.spec.ts`); "should line up an entry's facts as their own block under it" (`sous-plugin-cli/src/terminal/layout.spec.ts`) and "should draw each list item's facts under it" (`sous-plugin-cli/src/terminal-reporter.spec.ts`).

### Browsing refreshes a stale index, and every dry run reads upstream and writes nothing (sous-plugin-recipes, sous-plugin-build, sous-plugin-doctor, sous; #327, #332)

Browsing commands read an index the way a build does and `--latest` caches what it reads (#327); every
`--dry-run` reads upstream when the real run would, downloads what it must read into a temporary directory,
and writes nothing (#332).

- **Changed** "should read the indexes upstream once when a ref is missing from the cached copies"
  (`sous-plugin-recipes/src/part-a/intents/intents.spec.ts`): the stand-in cache counts `get(repo, { latest: true })`
  instead of `fetchUpstream`.
  - **Why:** browsing no longer reads through `fetchUpstream` to leave the cache alone; `--latest` reads through
    the cache and writes it.
- **Changed** "should open with the command variables, then a titled table, and give machines an object"
  (`sous-plugin-recipes/src/part-a/intents/outputs.spec.ts`): `Reading` is `BROWSING_DEFAULT_READING` ("the cached
  indexes, each read again upstream once older than the freshness window") instead of "the cached indexes".
  - **Why:** the default read now refreshes an index older than the window.
- **Changed** "should write nothing on a dry run" (`sous-plugin-build/test/build.test.ts`): the upstream check
  runs once (`indexCalls` 1, was 0).
  - **Why:** a dry run checks upstream as the real build does.
- **Changed** "should say what it downloaded, and report a pin whose holders changed"
  (`sous-plugin-doctor/test/doctor.test.ts`): the dry run's note names a temporary directory, removed when the dry
  run ends, instead of this machine's recipe store.
  - **Why:** a dry run downloads into a temporary directory, never the store (#332).
- **Changed** "should say which recipes a dry run downloaded" (`sous/test/integration/lockfile-unread-recipes.test.ts`):
  expects the temporary directory in the note, and nothing of the recipes in the sous home.
  - **Before:** the dry run filled the machine's recipe store and said so (the user's ruling on #291).
  - **Why:** #332 replaces that ruling: a dry run writes nothing, the store included.
- **Changed** `sous/test/integration/browse-flags.test.ts`: "should read upstream with --latest and never write to
  the cache" became "should read upstream with --latest and write what it read to the cache"; "should show the
  latest version beside each subscription's pin" and "should show an unreachable repository from the cache,
  marked not checked" expect the cached latest version 1.1.0 (was 1.0.0), which the earlier `--latest` cached.
  - **Why:** `--latest` writes the cache (#327).
- **Changed** "should say which recipes a dry run could not describe" (`sous/test/integration/repositories.test.ts`)
  -> "should describe a recipe a dry run had to download, leaving the store as it was".
  - **Before:** the dry run downloaded nothing and named the recipe it could not describe.
  - **Why:** a dry run downloads what it has to read into a temporary directory, never the store (#332).
- **Changed** "should print the plan and write nothing on a dry run"
  (`sous/test/integration/subscription-update.test.ts`): expects the dependency the new version brings ("Adding
  support/base version 1.0.0") instead of the note that its dependencies were not shown, and that the sous home
  is unchanged.
  - **Why:** as above.
- **New** in `sous-plugin-recipes`: `src/part-b/index-cache/dry-run.spec.ts`; "IndexCacheCore during a dry run"
  (`index-cache.spec.ts`); "RecipeStore while it may not write" and "DryRunAwareStore" (`src/part-a/store.spec.ts`);
  "dry runs" and "browsing" (`test/part-b/intents.test.ts`). In `sous-plugin-build`: "should show what
  always-pull would move on a dry run, writing nothing" (`test/prepare.test.ts`). In `sous-lib-core`:
  `test/running-intents.test.ts`, for `sous.intents.running()`, which scopes a dry run to the run that asked for it;
  "dry runs" in `sous-plugin-recipes` gains a dry run and a real run at once, where only the real one writes.
  In `sous`: `test/integration/dry-runs.test.ts`, every command with a dry run that reads repository data (`build`,
  `update`, `lock rebuild`, `subscription add`, `remove`, `disable` and `enable`, `repo add`, `remove`, `trust` and
  `link`, `doctor`, `compile`, `prune`, `migrate`, `vars ask`, `init`), each leaving the sous home and the project
  unchanged, and showing what it read upstream where its output can. In `sous-plugin-recipes`: "should not read an
  untrusted repository on a dry run, and say so" (`src/part-a/intents/intents.spec.ts`).
