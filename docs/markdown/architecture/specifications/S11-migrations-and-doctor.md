# S11: Migrations, `sous doctor`, `sous upgrade` and `sous update`

**Status:** Accepted on 2026-11-18, from the maintainer's rulings quoted below. From now on, a change to this
specification is recorded under "Changes".

**Serves:** G2 (a plugin system: a plugin adds a migration or a check the way it adds anything else), G3
(versatility: every question a migration asks can be answered by a flag), G4 (predictable and observable: one
command reports a project's health, and every command runs the waiting migrations first, saying what ran), G6
(testability).

## What This Specifies

1. How sous brings a project's files in line with a newer version of itself (migrations).
2. One command that checks a project's health and puts right what it can (`sous doctor`).
3. The names of the commands that upgrade sous itself (`sous upgrade`) and update a project's recipes
   (`sous update`).
4. Short forms for command groups and common commands, and how a group's alias works.

## Owners

| Concern | Owner |
|---|---|
| Migrations: registering them, deciding what is pending, running them, running them before every command, the global arguments `--yes` and `--skip-failed-migrations` | `@sous-io/sous-plugin-migrations` |
| The version a project last migrated to, stored in `sous.lock.json` | `@sous-io/sous-plugin-recipes` (`recipes.lock`), the lockfile's owner; the migrations plugin decides what the value means |
| `sous doctor`: the `doctor-check` entity kind, running checks, asking before fixes | `@sous-io/sous-plugin-doctor` |
| Each check | The plugin that owns what it checks; the doctor plugin's own checks read other owners only through their services and intents |
| Upgrading sous itself (`sous upgrade`) | `@sous-io/sous-plugin-update` |
| Updating a project's recipes (`sous update`) | `@sous-io/sous-plugin-recipes` |
| Command words, aliases, global arguments and help | `@sous-io/sous-plugin-cli` |

## Migrations

### The rule

> "every migration function (`up()` I guess?) is given a version and a 'order', which is a number (higher numbers
> run last, ties use a predictable order, but its arbitrary), default `500`. We store the last version migrations
> were run for. If the current version > last migration version, we know we have migrations to run."
>
>   -- **Luke Chavers** (2026-11-18)

> "I don't think we need a `down()`"
>
>   -- **Luke Chavers** (2026-11-18)

- A plugin adds a migration with `sous.migrations.add({ version, order, up })`. Optional: `id`, `description`,
  and `questions`.
- `version` is the version of sous the migration belongs to. `order` defaults to 500; among migrations of one
  version a higher number runs later; a tie runs in the order the migrations were added (plugin order, then each
  plugin's own order).
- The lockfile's `migratedVersion` records the version of sous whose migrations the project last ran. Every
  migration whose version is above it is pending; with no `migratedVersion` (a lockfile written before migrations
  existed) every migration is pending.
- A project with no lockfile yet has nothing pending, and its first lockfile records the running version: nothing
  an older version wrote is there to migrate. The migrations service also offers `markCurrent()` for a command
  that sets a project up.
- Running them: every pending migration, lowest version first, then by `order`. Afterwards the lockfile records
  the running version, or the highest version among those that ran when that is higher (a migration may name the
  release it ships in before the package's version is raised). Running with nothing pending still records the
  running version, once the project has a lockfile.
- A failed migration stops the run. The lockfile records the highest version every one of whose migrations ran,
  so the failed one and every later one stay pending.
- Under `--skip-failed-migrations`, a migration that fails, or asks a question nothing answers, is skipped for
  that run only: the run stops there without failing, and the lockfile records the highest version every one of
  whose migrations ran, as after a failure. The skipped migration and every later one stay pending, so the next
  command tries them again by the same rules. The skip is reported with its reason. No migration after the
  skipped one runs in that run, so none runs twice when the skipped one is tried again.
- There is no `down`.

### Questions, and no terminal

Law L4 applies: every question a migration asks can be answered without a prompt.

> Without a terminal and without `--yes`, a migration that needs an answer does NOT run. The command lists what
> is pending and how to answer it. With `--yes`, each question takes its default. A migration whose answer is
> already in the config asks nothing.
>
>   -- The ruling **Luke Chavers** chose (2026-11-18)

- A migration declares its questions: `{ id, message, choices?, default?, answered?(ctx, earlier) }`. A question
  with no choices is yes-or-no: `--answer` and its `default` take any spelling `indicatesEnabled` reads, and the
  migration always receives `yes` or `no`. A question without a `default` is one `--yes` cannot answer.
- Every answer is worked out before anything runs, in this order: the answer the config already gives
  (`answered`), `--answer <id>=<value>`, the person's answer when there is a terminal, the default under `--yes`.
- When a question has no answer, NO migration runs, not only the one that asked: running the ones around it would
  record a version past it (so it would never run) or run them out of order. The result lists each question and
  the `--answer` that answers it, and `sous migrate` does not fail.

### When they run

- `sous upgrade`: after the project's install moves to a newer version, the NEW copy runs them (only it has the
  new version's migrations), with `--yes` and every `--answer` passed on, then builds. A downgrade runs none. A new
  copy from before migrations existed has no command for them, which is not a failure.
- `sous doctor` and `sous migrate` run any still pending.
- Every other command runs them first:

  > "ok, every command runs migrations if they're pending. We resolve if it has any questions, first. If it has
  > questions and there is no terminal, it fails with "Sous was upgraded without running migrations, please run
  > 'sous migrate' or 'sous doctor', first". If it has no questions, it succeeds. If it has a terminal, it asks if
  > they want to run migrations; if they refuse, it fails. If they provide --yes, it migrates, accepting
  > defaults. If something doesnt have a default, it fails. If they add `--force`, it runs migrations, but if
  > there is a problem, it skips the migration and runs the command."
  >
  >   -- **Luke Chavers** in an agent session (2026-12-03); `--force` renamed `--skip-failed-migrations` by his
  >   choice

  1. The questions are worked out first, by a dry run of `migrations.run`: what the config answers, and under
     `--yes` each default, is answered; the rest are left.
  2. With a terminal and without `--yes`, it lists the waiting migrations and asks whether to run them, even
     when they ask nothing. A no fails the command. A yes runs them, and they ask their own questions.
  3. Without a terminal, or under `--yes`, a question left unanswered (under `--yes`, one without a default)
     fails the command with "Sous was upgraded without running migrations, please run 'sous migrate' or 'sous
     doctor', first", each question and its `--answer` listed under it. Nothing runs, the command included.
  4. Otherwise they run, taking each default under `--yes`, and the command runs after them. A failed migration
     fails the command; under `--skip-failed-migrations` it is skipped for that command only, and the command
     runs (see "The rule").

  It is a `*.before` listener of the migrations plugin. It runs once, for the command that was run (never for an
  intent another runs), and reports what ran and what was skipped through the chain's reporter, which writes to
  standard error. Then the chain rebuilds its config (`ctx.refreshConfig()`), so the command sees what the
  migrations wrote; a parallel chain, which may not rebuild, marks the config changed for the next chain
  instead. `doctor`, `upgrade` and `migrations.run` (which run them themselves), and `help`, `version`,
  `completion`, `completion.words`, `mcp.serve` and `timings.show` (which show something about sous rather than
  work on the project) run none first (`INTENTS_WITHOUT_MIGRATIONS`). A tool call through `sous mcp` has no
  terminal, so it follows the no-terminal rules.
- `--yes` (also `-y`, `--force`, `-f`) and `--skip-failed-migrations` are global arguments, which the migrations
  plugin adds as `cli-global-argument` entities and every command accepts. A command whose own flag answers to
  `--yes` (its own `--yes`, or `sous clear`'s `--force`, also spelled `--yes`) keeps that flag's meaning, and the
  same value reaches the global argument, so one `--yes` answers both.

Rejected by Luke: only the upgrade command runs them; the first build with the new version runs them.

### The command

`sous migrate` (`--yes`, `--answer`, `--dry-run`, `--skip-failed-migrations`) is the intent `migrations.run`.
Its earlier name, `sous migrations run`, still runs it and is never listed (`cli.hiddenAliases`); `sous upgrade`
runs it by that name in the new copy, which may be a version from before `sous migrate`.

## `sous doctor`

> "`sous doctor` will also run any migrations that were not executed during an `upgrade` (currently `update`)"
>
>   -- **Luke Chavers** (2026-11-18)

One command: it runs every check, reports what it found, runs pending migrations, and offers to fix each problem
it can, asking before each fix. Rejected by Luke: two commands, one that reports and one that repairs; a small
`sous doctor` limited to migrations and git hooks.

### A check

A plugin adds a `doctor-check` entity:

```ts
interface DoctorCheckEntity {
    id: string;
    order: number;
    description: string;
    check(ctx: Context, run: DoctorRun): DoctorCheckResult | Promise<DoctorCheckResult>;
    fix?(ctx: Context, run: DoctorRun): DoctorFixResult | Promise<DoctorFixResult>;
    confirm?: boolean; // default true; false for a fix that asks its own questions
}
```

A check reports `ok`, `problem`, `warning`, `pending` (waiting on an answer only a person can give) or `skipped`
(it cannot run here, saying why). A finding that can be fixed names the fix in a short imperative phrase. A check
that throws is reported as a problem saying it could not run. Neither a check nor a fix prints or prompts (L3); a
fix that needs answers runs intents, which ask through the chain's prompter. A finding's `details` are lines, or
an item with lines of its own under it; its `notes` say what the check did while it looked (the recipes it
downloaded), whatever its status. A `pending` finding says what waits, counted (`waiting: { count, label }`), for
the closing line.

### The checks, in order

| Order | Check | Owner | Fix |
|---|---|---|---|
| 100 | The config loads | doctor | none |
| 200 | The lockfile agrees with the subscriptions | doctor, through `recipes.lock` and `recipes.resolver` | write the lockfile the subscriptions make, keeping every pin their ranges allow; none while a recipe's dependencies cannot be read |
| 300 | Required recipe variables have answers | doctor, through `vars.list` | `vars.ask` |
| 400 | Every migration for this version has run | migrations | run them (asks no confirmation of its own) |
| 500 | The project's git hooks are on in this clone (`.githooks/` tracked, `core.hooksPath` pointing there) | the git hooks stream | set `core.hooksPath` |
| 600 | `check` handlers | the handlers stream | none |
| 700 | Assertions, without writing | the editor stream | none |
| 800 | The files sous wrote are present and unchanged | doctor, through `compiler.state` | build |

The numbers are `DOCTOR_CHECK_ORDER`. A check whose owner is not loaded skips itself. When the config does not
load, every check that needs it skips itself; the first check reports the error.

The lockfile check reads what each recipe depends on, which an index does not always record, so `doctor`
declares `needsRecipeFiles`: the pinned recipes this machine lacks are downloaded before it runs, and the
resolver downloads any other recipe whose manifest it needs (`download`). A recipe whose dependencies still
cannot be read is a problem with no fix, naming it, because a lockfile written then would drop its dependencies'
pins. The check notes the recipes it downloaded, `--dry-run` included.

### Flags, exit code, no terminal

- `--dry-run` reports and changes nothing, on this machine or in the project. A recipe it has to download to
  read goes to the dry run's temporary directory, never the recipe store, and it says so: every dry run reads
  upstream as the real run would and writes nothing (Luke's ruling, 2026-12-05, which replaces his ruling of
  2026-11-20 that let a doctor dry run download into the store).

- `--yes` applies every fix without asking, and takes every migration question's default.
- `--answer <name>=<value>` answers a migration's question or a recipe variable (one list for both: the entries
  naming a migration's question go to the migrations, the rest to `vars.ask`).
- `--only <id>` runs one check.
- Without a terminal and without `--yes`, no fix runs; each is reported with the flag that applies it.
- It ends with exit code 1 when a `problem` remains. `warning`, `pending` and `skipped` do not change the exit
  code: a migration waiting for an answer is not a failure (Luke rejected failing the command because
  it would break scripts that call `sous doctor`).
- The closing line counts what waits as well as what failed: "No problem remains.", "Nothing failed, but 3
  migrations are waiting for an answer.", or "1 problem remains, and 3 migrations are waiting for an answer."
- The migrations check's `pending` finding lists every waiting migration by name, each one's unanswered questions
  under it; a migration that asks nothing waits because migrations run in order and none runs until every
  question is answered.

## `sous upgrade` and `sous update`

> "rename to `sous upgrade`. `sous update` now becomes the main way to update recipes and the existing commands
> become aliases."
>
>   -- **Luke Chavers** (2026-11-18)

> "no one, except me, has ever run `sous update` (or `sous recipes update`) in the history of the earth"
>
>   -- **Luke Chavers** (2026-11-18)

- `sous upgrade` (intent `upgrade`) moves sous itself to a newer version, with every flag `sous update` had, plus
  `--answer` for the new version's migrations. It always runs in the copy that was invoked.
- `sous update [REF]` (intent `update`) moves the project's pinned recipe versions to the newest their ranges
  allow, then builds, also when nothing moved, unless `--no-build` (ADR 0053); `--dry-run` prints the plan.
  `sous build --update` runs this intent, then builds once. `sous subscription update` and `sous recipe update` are aliases of it, so
  `sous recipe update`, which used to print a plan, now performs the update. The plan is the internal intent
  `recipe.plan-update`.
- There is no deprecation step and no notice.

## Short aliases

| Short form | Stands for |
|---|---|
| `ns` | the `namespace` group |
| `sub` | the `subscription` group |
| `rc` | the `recipe` group |
| `cfg` | the `config` group |
| `ls` | `list`, in every group that has it |
| `rm` | `remove`, in every group that has it |

> "an early objective in the refactor was to allow `sous ns *` to be an alias for `sous namespace *`, but last I
> tried, it did not work. Let's fix that too."
>
>   -- **Luke Chavers** (2026-11-18)

### How a group's alias works

A `cli-group` entity's `aliases` make a whole group answer to another word. Each alias reaches every command in
the group and every alias those commands have inside it (`sous ns ls` is `sous namespace list`). A command never
spells its group's aliases itself. Each command's help lists, under ALIASES, its own aliases and its words with
each group above it spelled by one of the group's aliases; a group's help lists the group's other words.

Why `sous ns list` failed before: the group mechanism existed, but only plurals were ever declared through it, and
each command also spelled its group's plural itself (`["namespaces", "list"]`); `ns` was never declared anywhere.
Sharing a group with its alias copied only the group's canonical commands, so a command's alias inside the group
did not work under the alias, and no help named a group's aliases.

## Adding a namespace to the `sous` object

`sous.migrations` is added by the migrations plugin with `sous.extensions.add(name, factory)`, which gives every
plugin registered afterwards a `sous.<name>` made from that plugin's own `sous` (so what it registers is recorded
as that plugin's). Plugins type it with declaration merging on `SousExtensions`. Two plugins adding one name is
an error naming both.

## Changes

### 2026-12-05: The git hooks check reports only hooks that are off

The check at 500 now reports only a project whose hooks are committed in `.githooks/` while this clone's
`core.hooksPath` does not point there, and its fix only sets that setting; it never writes a hook file,
and a project without hooks gets no message. Luke's ruling, recorded in S14 ("Changes", 2026-12-05).

### 2026-12-03: The move off `sous-recipes`

`sous-plugin-recipes` adds `recipes/move-off-sous-recipes` at version `1.3.0`. `sous-recipes` is no longer
built in: `core/sous-skills` is published by the `sous` repository, and every other recipe by `the-pantry`, a
new repository holding a copy of each under the same key at one patch above its last `sous-recipes` version
(1.4.2 becomes 1.4.3), and no older version (S2, "The built-in entries"; S17). The migration:

1. In the lockfile, pins each recipe pinned from `sous-recipes` again from `the-pantry`, under the same key, at
   the newest version `the-pantry` publishes, with its hash; drops each pin's per-holder `pins`; and drops the
   `core/sous-skills` entry, which the next build pins from `sous` at the running version.
2. In every config file written as data (the main `sous.config.*` and the `conf.d` files, patch files left
   out), edited surgically:
   - keeps `repos.sous-recipes.enabled: false` and adds `repos.the-pantry.enabled: false` beside it;
   - removes `repos.sous.enabled: false`, which the `repos` key now refuses;
   - rewrites a `varMappings` target `sous-recipes:<ns>/<recipe>/<var>` to `the-pantry:` (`sous:` for
     `core/sous-skills`);
   - raises a subscription to a moved recipe whose range allows no version `the-pantry` publishes (an exact
     pin, `1.2.0`) to the new version (`1.2.1`); a range that still allows one (`^1.2.0`) is left alone. A
     subscription key never carries a repository prefix, so nothing else changes there.
3. Reads `the-pantry` once, from `repos.the-pantry.url` when the config sets one, else its home; offline it
   fails, saying it needs the repository once. A project with nothing from `sous-recipes` reads nothing, and
   running it again changes nothing.

Until it runs, a lockfile still pinned to `sous-recipes` keeps resolving: the old repository stays trusted for
those pins unless the config names it, and the old `core/sous-skills` pin is not used. Luke's ruling on
subscriptions:

> "We basically just re-point all `sous-recipes` subscriptions to `the-pantry`"
>
>   -- **Luke Chavers** in an agent session (2026-12-03); offered the exact-pin rule, he replied "do it"

### 2026-12-03: Every command runs the waiting migrations first

Luke's ruling (quoted under "When they run") replaces the one-line notice every other command printed: a
command now runs the pending migrations before itself, asks first with a terminal, and fails without one when a
question is left. `--yes` and `--skip-failed-migrations` are global arguments (a migration skipped by the
latter stays pending: recording it as run could silently drop an important migration), a question's `default` is
optional, and `sous migrations run` is now `sous migrate`, the old words kept as a hidden alias. Which commands
run none first is the agent's choice; not yet reviewed by Luke.

### 2026-11-20: The doctor never writes a lockfile it could not work out, and counts what waits

`sous doctor --yes` on a machine whose recipe store lacked the project's recipes resolved without their
manifests, so it wrote a lockfile without their dependencies' pins and reported one change (#291). Now `doctor`
declares `needsRecipeFiles`, the resolver downloads a recipe whose manifest it needs (`ResolveOptions.download`,
used by the doctor, `build`, `sous lock rebuild`, `sous update` and `sous subscription add`), and no lockfile is
written while a recipe stays unreadable. `diffLockfiles` reports a pin whose holders (`requestedBy`) or `kind`
changed (`LockDiff.changed`). The closing line counts `pending` findings, and the migrations finding lists each
waiting migration with its own questions (#265). Luke ruled that a dry run may fill the recipe store; the
rest is the agent's fix as decided in the issues.

### 2026-11-18: Migrations run when the config does not load

A config may fail to load because it uses an option a newer sous removed, which is what a migration
repairs (the first is the `_if` one below). So `migrations.run` tolerates config errors, and the
`migrations` doctor check looks for pending migrations even when the config failed; it skips only
when the lockfile cannot be read. Before, both refused, and a project whose config used `_if` could
never be migrated. The agent's change; not yet reviewed by Luke.

### 2026-11-18: The `_if` migration

`sous-plugin-compiler` adds `compiler/if-to-expression` at version `1.1.0` (the minor release after 1.0.19,
so it is pending for every project migrated by 1.0.19 or earlier, whether the next release is a
patch or a minor). In each `.json`, `.jsonc`, `.yaml` or `.yml` file among `sous.config.*` and
`conf.d/` (patch files left out), every item of an `outputs` list holding `_if` becomes
`{ "$if": { "expr": "<name> == '<value>' and ...", "then": <the output without _if> } }`, edited
through `@sous-io/sous-lib-documents`, so the rest of the file keeps its bytes. A config written as code is
reported, each `_if` with its file, line and the expression to write. An `_if` on a variable named
`env` or `host` is left and reported, since an expression reads those names as Sous's own values.
It is added only when the migrations plugin is loaded. The agent's choice of form, following
Luke's ruling that `_if` is removed and existing configs are converted by a migration.

### 2026-11-18: The git hooks, check handlers and assertions checks are built

The three checks at 500, 600 and 700 are built, each by its owner: `sous-plugin-init` (`git-hooks`, see
S14), `sous-plugin-handlers` (`check-handlers`, see S13) and `sous-plugin-editor` (`assertions`,
see S9). Each owner depends on `sous-plugin-doctor`.

### 2026-11-18: A fix that makes the config load is seen in the same run

When the config did not load and a fix then runs (in practice the migrations check's), `doctor`
rebuilds the config (`ctx.refreshConfig()`). If it loads now, the `config` check is looked at again
and shows as fixed, naming the check whose fix did it (`resolvedBy` in the report), and every
earlier check that was skipped because the config did not load is examined, fix and all; the checks
after it see the loaded config. Before, the run said "1 problem remains" although its own migration
had repaired the config. The agent's change, in the finishing pass; not yet reviewed by Luke.
