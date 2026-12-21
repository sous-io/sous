# Subscribing to Recipes and Inspecting Them

This file covers the commands a project uses to take recipes in, change what it holds, and look
at what is available. Adding, trusting and removing the repositories those recipes come from is
in `about-sous-repos`; changing a version setting (range, always-pull, prerelease) after
subscribing is `sous set` and `sous unset` in `about-sous-configuration`. Run
`sous <command> --help` for the exact flags of any command here.

## Terms

- A **subscription** is an entry under `subscriptions` in the project's config, naming a whole
  namespace (`workflow`) or one recipe (`workflow/task-files`). Sous writes the ones it adds to
  `.sous/conf.d/510-subscriptions.jsonc`, which is committed, so a subscription applies to everyone
  using the project.
- A **pin** is the exact version of one recipe that the lockfile, `.sous/sous.lock.json`, records.
  Builds use the pinned version until something moves the pin. A subscription only an override
  file sets is pinned in the override lockfile under `$SOUS_HOME/overrides/locks/` instead, never in
  the committed one.
- A **ref** names what a command acts on: `namespace`, `namespace/recipe`, either with
  `@<range>` (npm range rules, such as `workflow/task-files@^1.2.0`), either as
  `repository:ref` (`the-pantry:workflow`, where `the-pantry` is the project's name for a trusted
  repository), or a repository URL. A ref that matches several things is asked about; with
  `--accept-first` the first match listed is taken instead, which an agent passes when it has no
  terminal.
- The project's own recipes (under `.sous/recipes/` by default) are listed under the repository
  name `project`; they need no subscription.

## Looking Before Subscribing

| Command | What it shows |
|---|---|
| `sous namespace list` | Every namespace the trusted repositories publish, with its repository, recipe count, whether the project subscribes to it, and its description |
| `sous namespace show <namespace>` | One namespace: its repository and location, and a table of its recipes |
| `sous recipe list` | Every recipe the trusted repositories publish, with its newest version and description |
| `sous recipe show <ref>` | One recipe in full: its published versions, the latest and the pinned version, what it depends on and recommends, its contents, and, for the version a subscription would take, every recipe subscribing installs and every question it asks |
| `sous subscription list` | Every subscription, switched-off ones included: its range and always-pull setting in effect, its pinned and newest versions, who added it, and whether it is on |

Every one of these reads each repository's index the way a build does: a cached copy older than
`store.freshnessSeconds` is read upstream first. Two flags change that:

- `--latest` (alias `--remote`) reads every index upstream now, however recently it was read. On
  `sous subscription list` it also shows, for each pin, the newest version its range allows.
- `--installed` never goes upstream, and shows only what this project has installed (pinned). On
  `recipe show` and `namespace show`, a recipe or namespace the project has not installed is an
  error.

A repository that could not be read is named in a note, so an empty list is never silent. Search
across repositories by keyword with `sous repo search` (`about-sous-repos`).

## Subscribing

`sous subscription add <ref>` (aliases `sous subscribe`, `sous sub add`) subscribes the project.
A namespace subscribes to every recipe in it, including ones published later. Before anything is
written it says what subscribing does and asks to confirm, then:

1. trusts any repository the ref or a dependency needs (asking about each one by name);
2. resolves the recipe and everything it depends on together with the other subscriptions, and
   refuses, naming each holder and range, when they cannot all be satisfied;
3. downloads every version it will install;
4. checks every answer given up front, and asks the recipes' questions that nothing answers;
5. checks the npm plugins the recipes require (see below).

Only when all of that passes does it write the trust, the subscription, the lockfile and the
answers; a failure, a declined question or Ctrl-C leaves the project as it was. It then offers
each recipe the new ones recommend, and builds.

The flags:

- `--dry-run`: show what would be installed, asked and recommended, writing nothing. It reads
  nothing from a repository the project does not trust yet. An agent runs this first.
- `--yes` (`-y`, `--force`, `--trust`): answer yes to every confirmation, trusting new
  repositories without asking. It does NOT accept recommendations.
- `--answer <name>=<value>` (repeatable) and `--answers-file <path>` (YAML, JSON, JSONC or `.env`
  of the same pairs): answer questions ahead of time. A name is the variable's camelCase name, or
  `namespace/recipe.name`; `--answer` wins over the file. A name no variable has, or a value that
  does not fit, fails the run before anything is written.
- `--accept-recommendations` / `--decline-recommendations`: answer every recommendation without
  asking. A declined one is remembered (under `declinedRecommendations`) and never offered again;
  without either flag and without a terminal, recommendations stay pending and are listed.
- `--install-plugins`: install the npm plugins the recipe requires, through the project's package
  manager, without asking. Without it, a missing or out-of-range required plugin refuses the
  subscription (at a terminal, sous offers to install it).
- `--prerelease`: let prerelease versions take part in range matching; recorded on the
  subscription.
- `--always-pull`: record `alwaysPull: true`, so every build installs the newest version the
  range allows whenever one is published, instead of keeping the pin until `sous update`.
- `--no-build`: write everything, but skip the build that follows.
- `--accept-first`: see "Terms".

A ref with no `@<range>` is recorded with no range, which means any version: a later
`sous update` may move it to a new major version. Give a range (`workflow/task-files@^1.2.0`) to
stay within one major version.

```text
sous subscription add workflow/task-files --dry-run
sous subscription add workflow/task-files@^1.2.0 --yes --answer taskFileRoot=docs/tasks --decline-recommendations
```

## Updating

`sous update [ref]` (also `sous subscription update` and `sous recipe update`) reads every trusted
repository's index upstream, moves each pin to the newest version its range allows, and builds,
even when no pin moved. A ref limits it to one repository, namespace or recipe. Switched-off
subscriptions are left alone, and a pin whose repository cannot be read stays where it is.

It prints the plan first: which pins move, any repository a new version needs that the project
does not trust yet, recommendations the new versions make, and new questions nothing answers.
Then it asks to confirm, trusts what is needed, writes the lockfile, offers the recommendations,
asks the new questions, and builds.

Its flags mean what they mean on `subscription add`: `--dry-run` (shows the plan and writes
nothing; run it first), `--yes`, `--answer`, `--answers-file`, `--accept-recommendations`,
`--decline-recommendations`, `--accept-first` and `--no-build`. `sous build --update` runs an
update before building and passes the same flags on.

```text
sous update --dry-run
sous update workflow --yes --decline-recommendations
```

## Versions That Need a Newer Sous

A recipe version may need a newer sous: its `requires.sous` leaves the running sous out, or its
manifest is in a newer format. The index says so before anything is downloaded.

- `sous subscription add`, `sous update`, and `sous build` when it pins a version, take the
  newest version in range that this sous can use, and warn: `tooling/lint 1.4.0 requires Sous
  >=1.9.0; using tooling/lint 1.3.2, instead. Run "sous upgrade" to use tooling/lint 1.4.0.` With
  no usable version in range, the command stops for that recipe.
- `sous update` and `sous build --update` move a pin up when they can, and never move one down.
- A version already pinned in the lockfile that this sous cannot use stops `sous build`, and
  stops `sous update` when nothing newer is usable, before anything is written. The message
  (`tooling/lint is pinned at 1.4.0 for this project, via the project lockfile. ...`) lists the
  choices: `sous upgrade`
  (recommended), `--skip-sous-version-checks` (not offered when the manifest's format is too new
  to read), or removing the recipe (`sous subscription remove`, which keeps working).

The agent SHOULD run `sous upgrade` and retry, rather than skipping the check: a skipped check
can produce wrong output.

## Switching Off, On and Removing

- `sous subscription disable <ref>` switches a subscription off for everyone: it writes
  `enabled: false` into `.sous/conf.d/510-subscriptions.jsonc` and keeps the pins, so switching it
  back on needs no download. Its recipes stop building, except those another active subscription
  still needs (the command names them). To switch one off on this machine only, pass `--for-me`.
- `sous subscription enable <ref>` removes what `disable` wrote. If a config file applied after
  `510-subscriptions.jsonc` also sets `enabled`, that file still decides, and the command warns.
- `sous subscription remove <ref>` (aliases `sous unsubscribe`, `sous subscription rm`) deletes the
  subscription and the pins only it held; a recipe another subscription still holds stays, and the
  command says which holds it. A subscription written in one of the project's own config files
  (not the file sous manages) is refused: remove it from that file, or disable it. The built-in
  `core` subscription is switched off instead of removed.

All three take `--dry-run` and `--no-build`; `remove` also takes `--yes` (`-y`, `--force`). Each
rebuilds afterwards when what is built changed.

`subscription add`, `remove`, `enable` and `disable` take the override flags `--for-everyone` (the
default), `--for-me`, `--for-me-everywhere` and `--for-this-checkout`: with any but the first they
write `510-subscriptions.jsonc` in an override folder outside the project, so the change is yours
alone (see `about-sous-configuration`).
