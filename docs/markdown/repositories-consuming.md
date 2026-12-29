# Consuming Recipes

The task guide to using someone else's recipes. [Repositories](repositories.md) explains the model
and [Repository file formats](repositories-file-formats.md) holds every schema.

## Add a repository

Adding a repository is how you trust it, so it is the one step that asks a question, and what that
decision covers is [Trust](repositories.md#trust). Only what the repository publishes is read: its
`sous.repo.yaml`, then the index it leads to, which is all sous needs to resolve refs and list versions
([How a project reads a repository](repositories-file-formats.md#how-a-project-reads-a-repository)):

```term
$ sous repo add https://github.com/sous-io/the-pantry
// the trust question, then a small download
▶ Adding a repository:
    Repository: the-pantry
    Location  : https://github.com/sous-io/the-pantry
    Provider  : github
    Namespaces: communication, core, tool-usage, workflow
    Recipes   : 6
  This project now trusts 'the-pantry'. Nothing from it has been installed.
```

`--name` sets the short name refs will use (it defaults to the last segment of the URL; `sous repo
link` on a path instead takes the name that checkout's own manifest suggests, so see
[Edit a repository in place](repositories-authoring.md#edit-a-repository-in-place) before you name
the same repository twice), and
`--provider github|gitlab|local` names the [provider](repositories-providers.md#how-a-url-is-matched)
for a host the URL does not give away. `--dry-run` prints what would change without trusting or
writing anything; it reads the repository's index only when the project already trusts it, and
otherwise says it did not, and `-y` accepts trust without being asked; its other spellings are under
[Flags that answer questions](commands.md#flags-that-answer-questions). The entry lands in the
committed `.sous/conf.d/500-repos.jsonc`, so colleagues inherit the repository and the trust
decision with it; sous edits that file by key, so your comments and key order survive.

A repository need not be hosted: `sous repo add ../my-recipes --name my-recipes` reads a path
through the built-in `local` provider, which resolves it against your working directory and stores
the absolute form; [The local provider](repositories-providers.md#the-local-provider) covers how it
reads the working tree and honors a version's tag.

!> A local path goes through the same trust question as a hosted one; see
[Trust](repositories.md#trust). To edit a repository you already subscribe to, use
[`sous repo link`](repositories-authoring.md#edit-a-repository-in-place).

## Find a recipe

These commands read each trusted repository's index the way a build does, and the lockfile; none
of them downloads a recipe:

```bash
sous search qa                 # names and descriptions everywhere; --limit defaults to 25
sous namespace list            # every namespace, its recipe count, whether you subscribe
sous namespace show workflow   # one namespace and the recipes in it
sous recipe list               # every recipe, latest version, pinned version, subscribed
```

Each of them, plus `sous recipe show`, `sous repo list` and `sous subscription list`, answers from
the cached index while it is younger than the freshness window (`store.freshnessSeconds`, five
minutes by default); an older one, or one never read, is read from upstream and written to the
cache first. A recipe someone released a few minutes ago therefore shows up with no flag. A
repository that cannot be reached is shown from the cache and named as not checked. Two flags
change this, and they combine:

- `--latest` (also `--remote`) reads each index from upstream now, however recently it was read,
  and writes it to the cache, so a later command without the flag never shows less.
- `--installed` narrows the listing to what this project has installed, at the version the
  lockfile pins. On its own it never goes upstream, so it works offline. A recipe from a linked
  repository is marked `linked`, because builds read it from
  the checkout instead of that version.

`sous recipe list --installed --latest` is the out-of-date view: every installed recipe, with
upstream's newest version beside the installed one.

Read `sous recipe show` before subscribing. It reads the index alone: every published
version, what the version depends on (the manifest entry that brings each dependency in, whether it
is a co-subscription whose files land here or a build dependency, and the range of versions it
may take), every recipe a subscription would install, and every question that would ask. Only the
files it publishes wait until it is installed. A preset set, a recipe that only bundles others,
reads like this:

```term
$ sous recipe show omakase/house
    Latest version : 1.0.0
    Pinned version : this project pins none
    Subscribed     : no
  Dependency       Declared as                     Resolved to       Repository       Kind
  ---------------  ------------------------------  ----------------  ---------------  ----------------
  tools/lint       tools/lint                      the range ^1.0.0  this repository  build dependency
  workflow/notes   the whole 'workflow' namespace  the range ^1.0.0  this repository  co-subscription
  workflow/review  the whole 'workflow' namespace  the range ^1.0.0  this repository  co-subscription
➔ What subscribing asks you:
  These recipes ask 3 questions, 3 of which nothing answers yet.
  workflow/notes asks 1 question:
    notesDir
      about       : Where the notes skill keeps its notes.
      stored-as   : SOUS_VAR_NOTES_DIR
      answered    : no, and this recipe requires an answer
```

The `answered` fact says what subscribing does with each question nothing answers yet: `no, so its default
is used: .sous/notes`, `no, so it is asked, offering its default: my-team`, `no, so it is asked, though an
answer is optional`, `no, and an answer is optional` (not asked), or `no, and this recipe requires an
answer` (asked). Which questions are asked is described under
[Which questions subscribing and updating ask](repositories-variables.md#which-questions-subscribing-and-updating-ask).

?> A recipe released before sous recorded questions in the index is described from its files
instead, so its questions are listed once it is installed, and named as unknown until then.

## Subscribe to a recipe

```bash
sous subscription add workflow/qa-variables
sous subscription add workflow/qa-variables@^1.2.0
sous subscription add workflow          # a whole namespace
sous subscription add https://github.com/acme/recipes/tree/main/recipes/workflow/alpha
```

A ref may be written in any form sous reads ([Ref forms](repositories-file-formats.md#ref-forms)),
including a URL copied from the browser. A location is matched to the trusted repository at it,
whatever this project calls that repository; one the project does not trust yet goes through the
trust question first, and nothing is fetched from it before the answer. The subscription is
recorded in its canonical form, `namespace/recipe`.

The whole dependency closure resolves before anything is written, and so is everything else that
could make the subscription fail: a repository you agree to trust along the way is trusted in memory
only, every recipe the subscription installs is downloaded into this machine's store, and the
recipes' questions are asked (a question a default answers is not asked unless the variable's priority
is `high`; without a terminal, a required question nothing answers, with no `--answer`, no value in scope
and no default, is an error). Only then are the trust, the
subscription, the lockfile and the answers written; an install is whole or not at all, and a failed
one, a declined question or Ctrl-C leaves the project as it was.

Written without `@<range>`, a subscription accepts any version, so `sous update` may move it to a new
major version; with one, it stays in that range. The plan shown before the question, and the result,
both name the range recorded (`any version`, or `^1.2.0`).

A few flags change how it runs: `--yes` answers yes to the subscribe confirmation and the trust
question (but not to [recommendations](#recommended-recipes)), `--accept-recommendations` and
`--decline-recommendations` answer every recommendation, `--answer <name>=<value>` answers a recipe's question ahead of time, `--dry-run` prints what
would be installed without writing anything (see [Dry runs](#dry-runs)), and `--non-interactive` fails instead of
asking, naming the flag that would have answered. `sous subscription add --help` lists every flag.

A recipe may require sous plugins from npm, each with a version range. When a required plugin is
missing or outside its range, `sous subscription add` refuses the recipe; run interactively, it offers
to install the plugin, and `--install-plugins` does that without asking. A build fails when a
subscribed recipe's requirement breaks later, for example after the plugin was removed, and the
message names the plugin and the command that installs it.

?> `sous subscribe` and `sous unsubscribe` are accepted spellings of these two commands, and every
topic answers to both spellings of its name (`sous subscriptions add`, `sous repos list`).

### One-word refs

A bare word is looked for as a repository, a namespace and a recipe name across every cached index,
so you need not remember which namespace a recipe lives in. A single match is announced
(`Resolved to: qa-recipes:quality/qa-pattern`); a word matching nothing is an error naming every
repository searched. When it means more than one thing, sous lists every candidate as a full ref
and asks which you meant. That order is the contract, because `--accept-first` takes the first one:
candidates sort by how qualified the matching spelling was, then by kind (repository, namespace,
recipe, variable, environment variable), then by repository in search order, then alphabetically.

### The plan, and the confirmation

Sous says what it will do and asks first; nothing is downloaded or written until you answer.

```term
$ sous subscription add workflow/qa-variables
  Subscribing to 'workflow/qa-variables' installs the recipe 'qa-variables' from the namespace
    'workflow'.
  Here is what that does:

  • It is recorded with the version range 'any version', so an update may move it to any
    newer version, a new major version included.
  • The files it ships are compiled into this project on the next build, which writes them
    into this project's agent directories.
  • Any scripts it ships can be run on this machine when an agent uses them. Sous does not
    run them itself, and it cannot vouch for what they do.
// two more bullets: the variables it publishes that have no answer yet are asked about before
// anything is written, unless the recipe lets their default answer them, and the answers are
// written into this project's env files with the subscription; and its dependencies are pinned
// in the lockfile
  • If a dependency turns out to live in a repository this project does not trust, sous stops
    and asks about that repository by name before fetching anything from it.
? Proceed? (y/N) y
  Recipe                 Version  Repository  Why
  ---------------------  -------  ----------  ------------------------------------------------------
  workflow/qa-helper     0.1.0    qa-recipes  needed by workflow/qa-variables
  workflow/qa-variables  0.1.0    qa-recipes  you subscribed to it
```

Answering no ends the command with nothing downloaded and no change to your config. When you say
yes, the machine-wide store under `~/.sous/cache` gains the files and the recipes' questions are
asked; then `.sous/conf.d/510-subscriptions.jsonc` records the subscription, `.sous/sous.lock.json`
records the exact versions and hashes, the answers go to the env files, and any repository you
agreed to trust goes to `.sous/conf.d/500-repos.jsonc` (all but the store and `.env.local` are
committed). It then builds, so
the new skills are on disk when it returns; `--no-build` defers that, and a failed build keeps it.

?> Only a recipe a manifest lists under `subscribes` contributes files; one listed under `depends`,
like `workflow/qa-helper` above, is fetched and pinned but stays out of your output. Recipes under both
lists have their questions asked. See
[Dependencies](repositories.md#dependencies).

### Recommended recipes

A recipe may recommend other recipes: ones that make it work better but that it does not need. Sous asks
about each one, showing the recipe author's reason, and subscribes to it only when you say yes. It asks:

- when `sous subscription add` subscribes to a recipe that recommends others;
- when `sous update` runs, for every recommendation not answered yet: one a newer version brings, and one an
  earlier run left pending ([Moving to newer versions](#moving-to-newer-versions)).

It never asks during `sous build`. The recommendations of a recipe you subscribe to, or that one of your
recipes lists under `subscribes`, are offered; those of a recipe held only through `depends` are not. A recipe
your project already subscribes to or holds is not offered. This
shows the flow; the exact wording is the command's own:

```text
  'quality/code-review' recommends 'quality/test-coverage':
    /review flags untested changes much more precisely when the coverage skill is present. Skip it
    if your project has no test suite.
? Subscribe to 'quality/test-coverage' too? (y/N)
```

What each answer does:

- **Yes** makes the recommended recipe a subscription of your project's own, exactly as if you had run
  `sous subscription add` with it: removing the recipe that recommended it later leaves it in place. Its own
  recommendations are offered in turn.
- **No** declines it. The ref is added to `declinedRecommendations` in `.sous/conf.d/510-subscriptions.jsonc`,
  so sous does not ask about it again, whichever recipe recommends it.

Two switches answer every recommendation ahead of time: `--accept-recommendations` subscribes to each one,
and `--decline-recommendations` declines each one. `--yes` does neither, so a scripted run never subscribes
to something you did not name. With `--yes` (or `--trust`), `--accept-recommendations` also trusts a
repository a recommended recipe lives in that the project has not added. With `--accept-recommendations`, an
`--answer` may also answer a question of a recipe it subscribes to; one that names nothing any subscribed
recipe asks is reported as unused.

Without a terminal and without either switch, sous neither accepts nor declines: each recommendation stays
**pending**, the command finishes, and its output lists every pending one with the recipe that recommends it.
Nothing is recorded for a pending recommendation; to take one, run `sous subscription add` with its ref.

To change your mind about a declined one, run `sous subscription add` with its ref: that subscribes to it and
removes it from `declinedRecommendations`. To be asked again instead, delete its entry from
`declinedRecommendations` in `.sous/conf.d/510-subscriptions.jsonc` by hand.

## Choose where the files land

Recipe files compile under the [`.tpl.` convention](configuration.md#templates-and-the-tpl-convention): a file
with `.tpl.` in its name is rendered through LiquidJS and loses `.tpl.` on the way out, and anything else is copied
verbatim. Skills are written to every skills directory a plugin for an agent tool names, and to the directories you name
under the [`recipes`](repositories-file-formats.md#recipes-what-each-content-kind-does) config key. The
Claude Code plugin built into sous adds `<project root>/.claude/skills`, so that is where skills land unless
you disable that plugin (see [Plugins](configuration.md#plugins)). To add a destination of your own:

```js
recipes: {
  skills: {
    outputs: ["${projectRoot}/.codex/skills"],
  },
}
```

`projectRoot` is set by sous (the directory holding `.sous/`), so you never define it. When no plugin names a skills directory
and you name none, skills go nowhere, and the build says so and how to fix it. Written skills are tracked
like every other file sous writes, so `sous prune` removes what an unsubscribed recipe used to write and
`sous clear` removes all of it; neither reaches into a linked checkout.

## Recipe memories

A memory is a recipe's fragment of an agent's instructions. Sous includes them into each coding tool's
memories file (for Claude Code, `.claude/rules/SOUS-MEMORIES.md`; see
[The memories file](configuration.md#the-memories-file)), through one line in that file's source,
`.sous/MEMORIES.tpl.md`. The same line works in any file a target of yours compiles:

```text
@#memories/**/*.md
```

`#memories` is a view: it lists the memories of every recipe you hold directly (a subscription to it, to its
namespace, or a co-subscription of a recipe you hold) at the virtual path
`#memories/<namespace>/<recipe>/<path>`, and the line includes each one. A recipe held only through `depends`
adds none. `sous init` writes this line into `.sous/MEMORIES.tpl.md`, the source of the memories file, after
a line that includes the project's own memories.

Memories come in dependency order (a recipe after the recipes it depends on, ties by recipe key). Two config
lists under `recipes.memories` shape the rest, each entry a glob over `namespace/recipe` keys or a regular
expression written `/.../`:

```js
recipes: {
  memories: { first: ["communication/*"], exclude: ["tool-usage/automated-browser-tasks"] },
}
```

- `first`: those recipes' memories lead.
- `exclude`: those recipes' memories are left out; this is how you opt a recipe out on purpose.

A glob narrows the view as it does any path: `@#memories/communication/**/*.md` includes only that namespace.
When a build finds a memory an active recipe publishes that no include of any output reached (by exact path, glob
or the view) and `exclude` does not name, it warns, naming the memory and the line to add. Subscribing alone
includes nothing, and the warning is how that is never silent.

?> Each coding tool's plugin built into sous also compiles one memories file, the file that tool reads in
every session: `.claude/rules/SOUS-MEMORIES.md` for Claude Code, and `AGENTS.override.md` for Codex once a
project turns Codex on, and `.agents/rules/SOUS-MEMORIES.md` for Oh My Pi once it turns Oh My Pi on. Its source, `.sous/MEMORIES.tpl.md`, holds the `@#memories/**/*.md` line above, so the
memories reach the agent without a line of your own (see [The memories file](configuration.md#the-memories-file)).
When a target in your own config writes the same file, your target wins and the plugin's steps aside.

## Answer the questions

A recipe publishes variable definitions; you supply answers. Subscribing asks what nothing answers
yet, except a variable whose default answers it (unless its priority is `high`), lists the defaults
it used, reports whatever it inherited from an answer already in scope, and never re-asks something
that already fits. [Recipe variables](repositories-variables.md#answer-the-questions) covers which
questions are asked, the question screen and the ladder; what follows is what a subscribe needs.

### Answering questions ahead of time

List the questions with a dry run, which installs nothing, then supply them all in one command:

```bash
sous subscription add workflow/qa-variables --dry-run --non-interactive
sous subscription add workflow/qa-variables --yes --answer qaAgentName=QA \
  --answer qaReviewDepth=thorough
```

Every answer is checked before anything is installed, so a run stores all of them or none:

```text
  Error: The answer given for 'qaReviewDepth' does not fit the definition workflow/qa-variables
    publishes.
    qaReviewDepth must be one of: light, standard, thorough.
    For example: thorough
    The answer given with --answer <name>=<value> was: deep
    Nothing was written; fix the answer and run the command again.
```

A name no recipe declares fails the run and lists every variable in play, so a typo cannot become a
stored value nothing reads. Names are camelCase, as the recipe declares them; the full
`namespace/recipe.name` key works too when two recipes publish the same name, and everything after
the first `=` is the answer. `--answers-file answers.yaml` reads a YAML or JSON file of them.

?> A dry run reads a recipe's questions from its repository's index. For one released before sous
recorded questions there, it downloads the recipe into a temporary directory to read them, and
removes the directory when it ends; when that download fails, the run still succeeds and names it.

## See what you have

```term
$ sous subscription list
  Subscription           Range        Always pull    Pinned version               Origin    Enabled
  ---------------------  -----------  -------------  ---------------------------  --------  -------
  core                   0.2.0        keeps its pin  core/sous-skills 0.2.0       built in  yes
  workflow/qa-variables  any version  always pulls   workflow/qa-variables 0.1.0  user      yes
```

A namespace subscription names every recipe it holds, each with the version the lockfile pins. A
subscription that has never been built has nothing pinned yet, and its cell reads `pinned on first
build` instead. The `Latest version` column beside it is read as every browsing command reads an
index: from the cache while it is fresh, from upstream once it is not, and from upstream always
with `--latest`. `Range` and `Always pull` show the settings in effect, wherever they are set
([Version settings](#version-settings)).

`sous repo list` shows each trusted repository with its provider, origin, always-pull setting, range,
whether it is linked, its recipe count and its URL; `--verbose` adds a `Namespaces:` line under each
row. `sous lock show`
prints the other half: every version your lockfile pins, where it came from and who holds it. When
that file has drifted, `sous lock rebuild` recomputes it from your subscriptions and the cached
indexes. It downloads a recipe only to read what it depends on when its index does not say, and
writes nothing while one cannot be read.

## Moving to newer versions

A build holds the versions the lockfile pins, so a newer release reaches the project only when
something moves the pin. `sous update` is that step (`sous subscription update` and `sous recipe update` are
other spellings of it):

```term
$ sous update workflow/qa-variables
  Updating the recipe 'qa-recipes:workflow/qa-variables' changes the lockfile:

    • Adding workflow/qa-helper version 1.0.0
    • Updating workflow/qa-variables from version 0.1.0 to version 0.2.0
          Added:         the skill qa-report
          Updated:       the skill qa-checklist
          Variables:     asks one new question, qaReportDir
          Dependencies:  now subscribes to workflow/qa-helper

  Update the lockfile? (y/N)
```

It fetches every trusted repository's index first, so a version published a minute ago counts.
With no reference it covers every subscription; a reference names a repository, a namespace or a
recipe, at any level of qualification, and everything outside it stays exactly where it is pinned.
What it will and will not do:

- A pin moves only within the range its subscription declares, or the range the recipe depending
  on it declares; a range is never widened. Prereleases count only for a subscription that opted
  into them.
- Every subscription in scope resolves together, so a recipe several of them need takes one version
  that every holder's range allows: the pinned one while it still fits, otherwise the newest that
  does. When no version fits every holder, the subscription that cannot join is refused, naming each
  holder and its range. A library held only through `depends` that its holders need at
  incompatible versions is instead pinned once per holder.
- Dependencies move with the closure: a dependency a newer version adds is pinned, and one it
  dropped leaves the lockfile unless something else still holds it.
- Under every pin it moves, the plan says what the update changes, from the repository's index and
  with nothing fetched: the skills, memories, prompts and config files it adds, updates and removes;
  the questions it adds, drops and changes; the dependencies and recommendations it adds, drops and
  changes; and, first, that the repository retired the recipe, with what it offers instead (see
  [Retired recipes](#retired-recipes)). It is a summary, never a diff, and never shows a file's
  contents. A version released before sous 1.6.0 does not record what it installs, so for an update
  to or from one the plan says `Contents: the contents summary is not available for version ...`,
  and still lists the question and dependency changes. The same summary appears under a pin a build
  moves and under each newer version a build reports (see [Control freshness and the
  store](#control-freshness-and-the-store)).
- Only the lockfile changes. Your subscriptions stay exactly as they are written.
- It prints the plan and asks once; `--yes` accepts it, and a run with no terminal and no `--yes`
  fails naming the flag. With nothing to update it says so and asks nothing.
- A repository a newer version needs that the project does not trust goes through the usual trust
  question, and new questions the newer versions ask are asked the way subscribing asks them: a
  default answers a variable unless its priority is `high`, and the run lists the defaults it used.
  The plan's list "Questions the new versions ask that nothing answers yet" holds only the questions
  the update will ask: it leaves out the ones a default answers, and optional ones of standard
  priority.
- Every recommendation the project has not answered yet is offered, as subscribing offers it
  ([Recommended recipes](#recommended-recipes)): one a newer version brings, and one an earlier run
  left pending. A declined one is not. The plan lists them, marking the ones a new version brings.
  `--yes` accepts the plan but not the recommendations; `--accept-recommendations` and
  `--decline-recommendations` answer them.
- A repository whose index cannot be fetched is skipped and named, and its pins stay put.
- A linked repository's pins move too, and the plan notes that builds keep reading the checkout
  until it is unlinked.
- The built-in `core` subscription follows the installed sous: its range is exactly the running sous
  version, so upgrading sous is what moves it. When the lockfile still pins `core` at the version an
  older sous installed, the plan lists that move as a change, and it is written with the rest. When
  `core` is already at the installed version, the plan says nothing about it. `sous subscribe` and
  `sous build` move it the same way, and say so: the subscribe plan names the move before it asks,
  and the build says the pin moved because `core` follows the installed sous.

It rebuilds the project afterwards, also when no pin moved; `--no-build` skips that. `sous build
--update` is the same update followed by the same build, so it takes the update's flags (`--yes`,
`--answer`, `--answers-file`, `--accept-recommendations`, `--decline-recommendations`,
`--accept-first`) beside the build's own, such as `--rebuild`:

```bash
sous build --update --rebuild --yes
```

`--dry-run` reads the indexes upstream as the real update does and prints the plan, writing
nothing; a version whose dependencies or questions its index does not record is downloaded into a
temporary directory to read them, as described under [Dry runs](#dry-runs). On `sous build
--update`, `--dry-run` applies to both the update and the build.

### When a recipe needs a newer sous

A recipe version can need a newer sous than the one you run, in two ways: its manifest's `requires.sous`
leaves your version out, or its manifest is in a newer Recipe Manifest Format than your sous reads. The
repository's index records both for every version, so sous knows before downloading anything.

**Choosing a version.** `sous update` and `sous subscription add` leave out every version your sous cannot
use, take the newest one in range that it can, and print one warning for each recipe held back. `sous build`
does the same, with the same warning, when it pins a new subscription or `always-pull` moves a pin:

```text
Warning: tooling/lint 1.4.0 requires Sous >=1.9.0; using tooling/lint 1.3.2, instead. Run "sous upgrade" to use tooling/lint 1.4.0.
Warning: tooling/lint 1.4.0 uses Recipe Manifest Format Version 3. The version of Sous you're running (1.8.3) only supports Recipe Manifest Format up to Version 1. Using tooling/lint 1.3.2, instead; it is the most recent version of that recipe that this Sous can read (Recipe Manifest Format Version 1). Run "sous upgrade" to use tooling/lint 1.4.0.
Warning: tooling/lint 1.5.0 is published in a form this version of Sous (1.8.3) cannot read; using tooling/lint 1.4.0, instead. Run "sous upgrade" to use tooling/lint 1.5.0.
```

When no version in range is usable, the command stops for that recipe, naming the newest version and what it
needs. `sous update` (and `sous build --update`) moves a pin up when a newer usable version exists, and
never moves one down. With `--debug`, `sous update` and `sous subscription add` also print one line for each version an index publishes in a form your sous cannot
read, whether or not the project uses that recipe.

**A pinned version.** When the lockfile pins a version your sous cannot use (a teammate on a newer sous
subscribed to it, for example), `sous build` and `sous update` stop before writing anything:

```text
Error: tooling/lint is pinned at 1.4.0 for this project, via the project lockfile. That recipe requires Sous >=1.9.0; your current version of Sous (1.8.3) does not meet the requirement.
Before Sous can build configs for this project, you must do one of the following:

  1. Update Sous to >=1.9.0 using the `sous upgrade` command (recommended)
  2. Disable Sous version dependency checks by adding `--skip-sous-version-checks`
  3. Remove the recipe from the project or via an override config.
```

`sous update` and `sous build --update` first move the pin up to the newest version your sous can use
(`sous build --update` then builds with it). They stop only when no such version exists, and then the
message says Sous cannot update this project. When the pinned version's manifest or index entry is in a form your sous cannot read,
the message says so and offers no `--skip-sous-version-checks`, since no flag makes it readable.
`sous upgrade`, `sous subscription remove` and the config commands keep working, so each choice can be
taken.

**A required plugin.** `sous build` and `sous update` also stop, before writing anything, when a plugin an
active recipe (or the project config) names under `requires.plugins` is missing or outside its range:

```text
Error: tooling/lint 1.4.0 requires the Sous plugin @acme/sous-plugin-lint ^2.0.0, which is not installed in this project.
Before Sous can build configs for this project, you must do one of the following:

  1. Install it with `sous plugin install @acme/sous-plugin-lint@^2.0.0` (recommended)
  2. Disable plugin requirement checks by adding `--skip-plugin-checks`
  3. Remove the recipe from the project or via an override config.
```

When the plugin is installed at a version outside the range, the first sentence ends "and version 1.3.0 is
installed." instead. The skip flags are described in
[Commands](commands.md#flags-that-skip-requirement-checks).

## Version settings

Three settings decide which versions the lockfile may pin, and whether a build moves a pin on its
own:

- `always-pull` (`boolean = false`): `true` makes a build install the newest version inside the
  range whenever one is published, instead of keeping the pinned one, except in continuous
  integration, where a build moves no pin; `false` keeps the pin until `sous update` moves it.
- `range` (`string = "*"`): the versions the recipe may be pinned at, as an npm version range; `*`,
  or the word `any` when you set it, allows any version. `max-version` and `version` are other
  names for it.
- `prerelease` (`boolean = false`): `true` lets prerelease versions take part in range matching.

Each can be set on a repository, a namespace or a recipe (`prerelease` on a namespace or a recipe
only), with one command:

```term
$ sous set always-pull workflow on
$ sous set always-pull workflow/task-files off
$ sous set range communication/agent-conduct ^1.2.0
$ sous set range communication/agent-conduct@^1.2.0
$ sous set max-version the-pantry "<2.0.0"
$ sous set always-pull workflow lint/rules yes
```

Several refs may come before the value, and `--all` changes every subscription at once. A boolean
accepts `true` or `false`, `t` or `f`, `yes` or `no`, `y` or `n`, `on` or `off`, `1` or `0`,
`enable` or `disable`, and `enabled` or `disabled`, in any case; any other word is an error that
lists them. The words `default`, `inherit`, `null` and `unset` clear a setting, as does
`sous unset`, so the next less specific setting applies:

```term
$ sous set always-pull workflow default
$ sous unset range communication/agent-conduct
$ sous unset always-pull --all
```

A range that is not a valid npm range is an error. A range no published version satisfies is
written only after a warning naming the newest published version and a `[y/N]` question; `--yes`
answers it, and a run without a terminal fails naming `--yes`.

After a change, sous resolves the lockfile again, as a build would under the new settings: a pin
the new range no longer allows moves, and a recipe that always pulls now moves to the newest
version in range. Then it builds the project. `--dry-run` shows what would change in the config and
the lockfile, and writes nothing; `--no-build` skips the build.

`enabled` is a setting too: `sous set enabled workflow off` switches a subscription off for everyone
using the project, as `sous subscription disable` does, and on a repository it writes `enabled` on
the repository's entry.

### Where a setting is written

`sous set` writes one field, and keeps every other field of the entry:

- for a repository, on its entry under `repos`, in `conf.d/500-repos.jsonc`;
- for a namespace or recipe the project subscribes to, on its subscription entry, in
  `conf.d/510-subscriptions.jsonc`;
- for any other namespace or recipe (one a subscription brings in, for example), on its entry under
  `versions`, in `conf.d/530-versions.jsonc`.

When a subscription entry and a `versions` entry for the same key set one field differently, the
subscription entry wins, and every build warns about it. A value set in one of your own files is
never edited: when you clear a setting that one of your files also sets, sous says so, and that
value still applies.

### Which setting decides

For always-pull, the most specific setting decides, in this order:

1. the recipe's own entry;
2. its namespace's entry;
3. a recipe that brings it in, through `subscribes` or `depends`, directly or further up, and that
   always pulls itself, from any repository;
4. its repository's entry.

A `false` at any level stops the levels below it. Take `alwaysPull: true` on `omakase/house`, which
subscribes to `communication/agent-conduct` and `workflow/task-files`, and `alwaysPull: false` on
`workflow/task-files`: `communication/agent-conduct` moves whenever a newer version is published,
and so does everything it brings in; `workflow/task-files`, and what it brings in, keeps its pins.
Because always-pull carries down, a member of a recipe set can move past the version the set's
release recorded for it, as soon as the set's declared range allows, without a new release of the
set.

For a range, the most specific of the recipe's own entry, its namespace's entry and its
repository's entry is the project's range, and the ranges declared by the recipes that bring it in
always apply on top of it: a pin satisfies all of them at once.

`sous get` shows the value in effect, and where it comes from:

```term
$ sous get always-pull workflow/task-files
▶ The always-pull setting in effect:

    workflow/task-files: always pulls from the subscription to the namespace 'workflow'
$ sous get workflow/task-files
$ sous get range
```

`sous get <setting> <ref...>` shows one setting for the refs named, `sous get <ref>` every setting
for one ref, and `sous get <setting>` one setting for every recipe the lockfile pins, as a table.

## Remove a subscription

`sous subscription remove workflow/qa-variables` takes `--dry-run` and `--no-build` too, and it
removes only what that subscription alone brought in. Anything another subscription or recipe still
needs stays, under a `What stayed, and why` heading naming each recipe and what holds it. Like
adding one, it finishes by building, so the files it used to write are pruned before it returns.

### Stop trusting a repository

Removing a repository withdraws the trust that adding it granted, and everything held through it
goes too. Before writing anything, the command says exactly what that means here:

```term
$ sous repo remove qa-recipes --dry-run
  The entry for 'qa-recipes' at https://github.com/example/qa-recipes is removed from this
  project's repositories layer, so sous stops reading anything from it.
  Here is what goes with it:
    One subscription resolves into it and is removed: workflow/qa-variables.
    2 locked recipes are held only through those subscriptions, and they leave the lockfile:
      workflow/qa-helper, workflow/qa-variables.
    2 files those recipes compiled are pruned by the build that follows:
      .claude/skills/qa-variables/SKILL.md
      .claude/skills/qa-variables/references/note-template.md
```

Then it asks once, and `--yes` answers ahead for a run with no terminal. Each subscription is
checked the same way, so a recipe something else still needs stays and is reported with whoever
holds it. A link is removed but its checkout stays on disk, and a subscription written in your own
config file rather than the managed layer is named and left alone.

## Opt out of `core`

The `core` subscription is an ordinary config entry, explained under
[the built-in core](repositories.md#the-built-in-repositories-and-core); writing
`subscriptions: { core: { enabled: false } }` into your config removes it. That is the only way to drop
`core`: the `sous` repository that publishes it cannot be switched off, and
`repos: { "the-pantry": { enabled: false } }` switches off the official recipe repository instead.

`sous subscription remove core` writes exactly that into the managed subscriptions layer, because
there is no entry to delete: the one sous provides comes back on the next run, so only a recorded
opt-out outlives it. Like any switched-off subscription, `core` keeps its pin in the lockfile.
`sous subscription add core` clears the opt-out again. If you remove `core`, make sure
something else tells your agents not to edit generated files.

To keep the `core` skills but leave out its one memory (the short note, loaded in every session, that
points agents at them), list it under `recipes.memories.exclude` instead: `exclude: ["core/sous-skills"]`.

## Switch a subscription off

A subscription stays in the config with `enabled: false`, so the opt-out is visible. A switched-off
subscription is not built: the recipes reached only through it are skipped, the outputs they wrote are
pruned, and their variables are neither asked nor required. Their pins stay in the committed lockfile,
so a machine that switches a recipe off never removes it from the lockfile for anyone else.

```bash
sous subscription disable tool-usage/automated-browser-tasks
sous subscription enable tool-usage/automated-browser-tasks
```

Both edit `.sous/conf.d/510-subscriptions.jsonc` by key. That file is committed, so once the change is
committed the subscription is switched off, or back on, for **everyone** using the project. `disable`
writes `"enabled": false`; `enable` removes it again, so the file goes back to what it held before.
When a later `conf.d` file also sets `enabled`, that file decides: the command warns when it
disagrees, and its summary says whether the subscription ends up on or off, and which file decided.

A recipe that switched-on recipes depend on is still built while switched off, because they need
it. `disable` and every build say so in one line:

```text
acme/base is switched off but still built: acme/gadget and acme/widget depend on it.
```

### On one machine only

To switch one off only on some machines, write `enabled` in a `conf.d` file of your own that sorts
after 510, and keep that file out of git if it is for your machine alone; a later file wins over the
managed one:

```jsonc
// .sous/conf.d/610-mac.jsonc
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

The build prints one line per skipped recipe, saying why:

```text
$ sous build
Skipped tool-usage/automated-browser-tasks: its subscription is switched off (conf.d/610-mac.jsonc).
Pruned 4 outputs it had written.
```

The `$if` object is a config expression, decided each time sous builds the config; see
[Config expressions](configuration.md#config-expressions).

## Restore a fresh clone

A clone has the lockfile and the subscriptions, and no store. `sous build` restores what the
lockfile pins, with no prompts and no version drift, then compiles:

```term
$ sous build
▶ Restoring recipes:
  This project's lockfile pins recipes that are not in the store on this machine, so they are
    being fetched at exactly the versions it records.
    restored: workflow/qa-helper
    restored: workflow/qa-variables
```

A variable with no answer in the committed `.sous/.env` and none in the environment renders empty
rather than stopping the build, and the build prints a warning naming it before it compiles; run
`sous vars ask` from a terminal to fill it in. How an answer reaches a template is described in
[How a template reads an answer](repositories-variables.md#how-a-template-reads-an-answer).

### Recipes with copied files

A recipe may [copy files](repositories-authoring.md#copy-files-from-elsewhere-in-the-repository) from elsewhere
in its repository, such as the project's docs inside a skill. A restore downloads those files too, from the same
tag as the recipe, checks them against the hash the repository's index records for them, and keeps them in the
store beside the recipe. Nothing about them is written to your lockfile. The build then treats them as files of
the recipe, so they land wherever the recipe's `contents` put them. Where a copied file replaces another file of
the recipe, your build says nothing: that is the recipe author's to fix, and their `sous repo release --check`
lists it.

When the copied files cannot be had, the recipe is still built, without them, and the build warns, naming the
recipe, the version and why:

- the plugin for the repository's host predates copied files, or no installed plugin reads the repository:
  update or install the host's plugin, then build again;
- no index on this machine lists the recipe, and none could be read (the build is offline): run
  `sous repo list --latest` while online, then build again;
- the version was released by a Sous older than 1.8.0, which recorded no copied files: its maintainers release it
  again with a newer Sous; nothing on your side changes.
- some of the version's copies are written for a newer Sous, and its repository publishes through tags alone, so
  this Sous cannot check the files it would download against the hash the tag records: update Sous, then build
  again.

The full texts are in [A recipe built without its copied files](repositories-troubleshooting.md#a-recipe-built-without-its-copied-files).
Two limits:

- **Offline, a cached index is needed.** The recipe's path in its repository is recorded only in the
  repository's index, so with no network and no cached index listing the recipe, a recipe already in the store
  builds without its copied files, and warns. Once a build has read the index on this machine, the copied files
  in the store are used offline too.
- **The MCP server sees a copied file added or removed only after its config is rebuilt.** An edit to the text
  of a copied file in a linked or project recipe is seen at once; a file added to or removed from a copied
  folder is seen once the server's config is built again, which restarting `sous mcp` does.

A Sous older than 1.8.0 does not know copied files at all: it builds such a recipe without them, with no warning.
A recipe that needs them names Sous 1.8.0 in its `requires.sous`, which a Sous 1.7.1 obeys (see
[When a recipe needs a newer sous](#when-a-recipe-needs-a-newer-sous)).

## Retired recipes

A repository retires a recipe by no longer listing it, and may name replacements for it, in the same
repository or in another one ([Retired recipes](repositories-file-formats.md#retired-recipes)). Its
published versions stay in the index, so a project that pins one keeps building it, on a fresh clone too,
and gets no more updates for it. Every build says so:

```text
The repository 'recipes' retired 'acme/widget'. This project still builds it at the pinned version,
  and it gets no more updates:
    • Pinned version: 0.1.2
    • Used by: this project's subscription to 'acme/widget'
    • Replacement: recipes:acme/gadget
    • Replacement: https://github.com/other/recipes/tools/widget, in a repository this project has not added
  To swap it, run 'sous subscription remove acme/widget', then 'sous subscribe' with each replacement you want.
```

In a terminal, for a recipe the project subscribes to by name, the build offers each replacement in turn
(`Subscribe to 'recipes:acme/gadget' in place of 'acme/widget'?`, no by default); you may take any of them,
or none. A yes subscribes as `sous subscription add` does, so a replacement in a repository the project has
not added goes through the trust question first. Once one is added, the build offers to remove the old
subscription, unless a replacement of the same name (a recipe that moved) took its place. Nothing changes
without a yes, and the question comes back on the next build until the subscription is swapped or removed.
Without a terminal, on a dry run, or in watch mode the build never asks; the warning names the commands
instead. A retired recipe reached only through a namespace or another recipe's dependencies is reported
without a question: a namespace never picks up a retired recipe on its next resolve, and a recipe that
depends on one decides for itself when to stop.

## Control freshness and the store

A build holds the versions the lockfile pins and does not talk to the network on every run. Sous
asks a repository for a newer index only when it has never asked, when the freshness window has
lapsed (`store.freshnessSeconds`, five minutes by default), or when a command forces it (`--latest`,
on a build or a browsing command, and `sous update` and `sous build --update`, which always read
upstream). `sous build --latest` reads every trusted repository's index before the build, so the
pins always-pull moves and the newer versions it lists are as current as they can be. The browsing commands (`sous search`, `recipe list`
and the others under [Find a recipe](#find-a-recipe)) follow the same window, and so does every
`--dry-run`; a failed
check never breaks a build, because the cached index is used instead. When a recipe or a version
is missing from the cached index, sous asks upstream once more before reporting it, so a recipe
released moments ago is found straight away. Always-pull changes what
happens after that check, not how often it happens: a recipe for which always-pull is on (on the
recipe, its namespace, a recipe that brings it in, or its repository; see
[Version settings](#version-settings)) takes the newest in-range version rather than the locked
one. The build lists each pin it moves under "Locking subscribed recipes", says which setting moved
it, and lists what the move changes under it, the same summary the update plan shows:

```term
$ sous build
  Locking subscribed recipes
    • workflow/task-files moved from version 1.2.0 to version 1.3.0, because the subscription to
      the namespace 'workflow' is set to always pull.
          Added:      the skill resume-task
          Updated:    the skills start-task and update-task-file
          Removed:    the memory task-file-rules
          Variables:  asks one new question, taskFileTemplate
```

Set it with `sous set always-pull`, with `--always-pull` on `sous subscription add`, or on an entry
in the config. Without it, `sous update` is how a pin moves; see
[Moving to newer versions](#moving-to-newer-versions).

In continuous integration, always-pull moves nothing, so a CI build uses exactly the pins in the
committed lockfile. A build counts as CI when the `CI` environment variable is set, not empty, and not
a [spelling of no](commands.md#yes-or-no-values). It lists what always-pull would have moved instead:

```term
$ CI=true sous build
▶ Not moved, because this build runs in continuous integration:

    workflow/task-files: 1.3.0 this project pins 1.2.0; the subscription to the namespace 'workflow' is set to always pull

  The 'CI' environment variable is set, so this build uses exactly the versions the lockfile pins
  and always-pull moves nothing. In CI, only 'sous update' or 'sous build --update' moves pins.
```

Every other repository the lockfile pins from is checked on the same window, only to tell you what
is newer. A build lists each recipe with a newer version inside the range declared for it, beside
the version it pins and with what moving to it would change, and moves nothing:

```term
$ sous build
▶ Newer versions published:

    workflow/qa-variables: 0.2.0 this project pins 0.1.0
        Contents:   the contents summary is not available for version 0.1.0, because it was released before sous recorded what each version installs
        Variables:  asks one new question, qaReportDir

  This version is within the range declared for the recipe. No pin was changed, so this build
  uses the pinned version.
```

That check waits at most three seconds for a repository, and a check that fails or runs out of
time is not mentioned: the cached index answers instead, and the build carries on.

The store is machine-wide and disposable, because everything in it is re-fetchable from a
lockfile's pins. `sous repo gc` collects it back to its size cap, evicting least recently used
entries first, and protects everything this project's lockfile pins whatever that does to the
total. A version's copied files are a second entry beside it (`<version>+copies`), kept whenever
the version is kept. The cap is `store.maxBytes`, one gigabyte by default; `--max-bytes 268435456` (256
megabytes) overrides it for one run, and `--dry-run` reports what would go.

## Dry runs

Every command that takes `--dry-run` shows what the real run would do, and writes nothing on your
machine: not the index cache, the lockfile, the config, the store or any file it would build. It
reads upstream exactly when the real run would, and uses what it read for the rest of the run, so
`sous build --dry-run` shows the pins always-pull would move and the newer versions published, and
`sous update --dry-run` shows the plan against what repositories publish now.

- A recipe the dry run has to read, because its repository's index does not record its
  dependencies or questions, is downloaded into a temporary directory that is removed when the
  command ends, even when it fails. The store is not touched.
- A repository the project does not trust yet is never read; the output names it and says it was
  not read.
- What the dry run read upstream is not cached, so the real run reads it again.

## Run sous in CI, or from an agent

### When sous cannot ask

Sous treats a run as non-interactive, and asks nothing at all, when any of these is true:

- `--non-interactive` is passed (every command that works on a project accepts it);
- the `CI` environment variable is set to anything but an empty value, `0`, `false`, `no`, `off` or
  another [spelling of no](commands.md#yes-or-no-values) (case and surrounding spaces are ignored);
- stdin or stdout is not a terminal, which is what piping or scripting looks like.

Such a run fails rather than guessing, naming both the question and the flag that answers it:

```term
$ CI=true sous subscription add quality/qa-pattern
  Error: Sous has to ask whether to go ahead with subscribing to 'quality/qa-pattern', and it is
    not running where it can ask.
    Why: the 'CI' environment variable is set to 'true'.
    Answer it ahead of time: pass '--yes' (spelled '-y', '--force' or '--trust' if you prefer) to
      accept the plan above without being asked.
```

A default that fits answers a variable in such a run, and an optional variable with no default is left
unanswered. A required variable with no answer and no default fails the run the same way, naming every
environment variable that answers it:

```text
  Error: One variable still needs an answer, and there is no terminal to ask on.
  Set one of the environment variables listed under each variable, or run
  'sous vars ask' from a terminal.
    qaAgentName (workflow/qa-variables): What name should agents sign their review notes with?
      SOUS_VAR_WORKFLOW_QA_VARIABLES_QA_AGENT_NAME (recipe scope)
      SOUS_VAR_WORKFLOW_QA_AGENT_NAME (namespace scope)
      SOUS_VAR_QA_AGENT_NAME (shared scope)
```

So a pipeline or an agent needs three things and nothing else: `--yes` for the confirmations,
`--accept-first` for an ambiguous one-word ref, and either `--answer` or those environment
variables. The command's help prints under the error, on stderr, and the error itself on stdout.

A [recommendation](#recommended-recipes) does not fail such a run. It is an offer, not something the command
needs, so it stays pending and the output lists it. Pass `--accept-recommendations` or
`--decline-recommendations` to answer every recommendation instead.

### Pins in CI

A build in CI uses exactly the pins the committed lockfile holds: always-pull moves nothing there,
and the build lists what it would have moved (see
[Control freshness and the store](#control-freshness-and-the-store)). A pipeline that should move
pins runs the update itself, answering its questions ahead of time:

```bash
sous build --update --yes --decline-recommendations
```

## Where to go next

- [Troubleshooting](repositories-troubleshooting.md): what a failed add, subscribe or build is
  telling you
- [Recipe variables](repositories-variables.md): answers, the ladder, `sous vars`
- [Providers](repositories-providers.md): how a URL is matched, and reading a path on this machine
- [Authoring a repository](repositories-authoring.md): publishing recipes of your own
- [Your project's own recipes](project-recipes.md): recipes kept in the project, used without publishing
- [Repository file formats](repositories-file-formats.md): every schema
- [Command reference](commands.md): every command and flag
