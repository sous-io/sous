# Troubleshooting Repositories

The situations below are the ones people actually hit. Each gives the shape of the message, what
caused it, and what to do about it. For the model behind any of them read
[Repositories](repositories.md); for the schema of any file named here read
[Repository file formats](repositories-file-formats.md). One habit saves time: read the indented
lines under the first sentence of a failure, because that is where the remedy is.

## A repository this project does not trust

```text
Error: None of this project's repositories publishes the recipe 'workflow/nope'.
  Checked just now: qa-recipes, the-pantry.
  Check the spelling, or run 'sous repo search nope' to look for it. If a repository this project
    has not added publishes it, add that one with 'sous repo add <url>'.
```

Before sous reports this, it reads every added repository's index upstream once, so a recipe
released moments ago is found rather than reported missing. A repository it could not reach just
then is listed under `Could not be checked just now`, and only the copy of its index that sous
already had was searched.

A browsing command given a qualified ref whose qualifier is unknown says `This project trusts no
repository called 'acme'`; a subscribe says `Sous does not know where the repository 'acme' lives,
so it cannot add it for you`, and prints the `sous repo add <url> --name acme` line to run. Either
way, added equals trusted: sous reads nothing from a repository, not even its index, until the
project's `repos` map names it.

If a dependency of what you are installing lives in a repository you have not added, sous stops
before fetching anything and asks about all of them in one question, listing each URL and the recipe
that requires it; declining any of them stops the whole install.

!> Trusting a repository trusts every namespace and recipe in it, including ones published later.
Trusting alone runs nothing; subscribing to something inside it can run scripts on this machine,
and a sous plugin a recipe ships runs inside sous itself.
See [Trust](repositories.md#trust).

## A ref that names more than one thing

```text
Error: Sous has to ask which 'task-files' you meant, and it is not running where it can ask.
  Why: neither input nor output is a terminal.
  'task-files' matched 2 things:
    acme:workflow/task-files  (the recipe 'task-files' in the namespace 'workflow' of the
      repository 'acme')
    the-pantry:workflow/task-files  (the recipe 'task-files' in the namespace 'workflow' of
      the repository 'the-pantry')
  Answer it ahead of time: write the full reference (for example 'acme:workflow/task-files'), or
    pass '--accept-first' to take the first candidate listed above.
```

At a terminal that same list is offered as a choice instead; sous never picks a winner on its own,
because a short name is a label your project chose. Three ways to settle it:

- Write the qualified ref, `acme:workflow/task-files`, which is the durable fix.
- Pass `--accept-first` to take the first candidate in the listing order printed above the error.
- Remove the repository you did not mean, with `sous repo remove <name>`.

The browsing commands, `sous recipe show` and `sous namespace show`, offer no choice and have no
`--accept-first`; they stop with `'task-files' names a recipe in more than one repository this
project trusts`, so there the qualified ref is the only fix.

## A version range nothing satisfies

```text
Error: No published version of 'workflow/qa-helper' satisfies what was asked for.
  Version range asked for:
    ^2 (required by project)
  Versions this repository publishes: 0.1.0.
  Prerelease versions were not considered. A subscription may opt into them with
  'prerelease: true', and 'sous subscribe' with '--prerelease'.
```

The range comes from your own subscription or from a dependency of the recipe you asked for, and the
parenthetical says which: `required by project` is your subscription, anything else names the recipe
that asked. Widen or correct the range, or opt into prereleases with `prerelease: true` on the
subscription or `--prerelease` on the command.

## A question sous cannot ask

```text
Error: Sous has to ask whether to go ahead with subscribing to 'workflow/task-files', and it is
  not running where it can ask.
  Why: neither input nor output is a terminal.
  Answer it ahead of time: pass '--yes' (spelled '-y', '--force' or '--trust' if you prefer) to
    accept the plan above without being asked.
```

The `Why:` line says which of the three non-interactive conditions applied; they are listed under
[Run sous in CI, or from an agent](repositories-consuming.md#run-sous-in-ci-or-from-an-agent).
Answer ahead of time:

| Question | Answer it ahead of time with |
|----------|------------------------------|
| Confirm this plan, or trust this repository | `--yes` (or `-y`, `--force`, `--trust`) |
| Which candidate did you mean | `--accept-first`, or write the fully qualified ref |
| What is the value of this recipe variable | `--answer name=value`, `--answers-file`, or the variable's environment variable |

Unanswered variables have their own page, [Recipe variables](repositories-variables.md).

## A dependency written as a path

```text
Error: Invalid dependency 'local:///home/me/recipes/workflow/sat': a local repository is a
  consumer's convenience, not a published location, so a manifest cannot depend on one. Publish
  the recipe and depend on it by its published location.
```

A published manifest is read on other machines, so it can only name locations those machines can
reach. Two neighboring mistakes get their own messages: a `repo:` qualifier is refused, because a
short name is a label only the consuming project knows, and an unknown scheme is refused with the
providers sous ships named (see [Providers](repositories-providers.md)). The legal forms:

```yaml
depends:
  - workflow/sat                                       # a sibling in this repository
  - github://acme/recipes/workflow/sat@^1.1            # a recipe in another repository
  - https://github.com/acme/recipes/tree/main/sat      # the same, copied from the browser
```

Every accepted spelling is in [Ref forms](repositories-file-formats.md#ref-forms). A GitLab URL
with nested groups, or a browser URL, is settled by `sous repo release` through the other
repository's index; when that index cannot be read, the release stops and names it, and when two
readings both publish what was named, it names the `/-/` and `/*` spellings that read one way.

While developing both sides, use
[`sous repo link`](repositories-authoring.md#edit-a-repository-in-place); it redirects resolution
at a working copy without changing what you publish.

## A published version whose content changed

```text
Error: The content of github.com/acme/recipes:workflow/sat@1.2.0 does not match the hash it is
  pinned to.
  Expected: sha256-...
  Actual:   sha256-...
  Nothing was written to the store. Either the upstream files changed under a published version,
  or the download was damaged.
```

A version is immutable: the lockfile pins each recipe's content hash, and a restore verifies what
arrives against it before anything is written. Retry once, in case the download was truncated; if it
fails again, the tag upstream has moved, so tell the publisher rather than editing the hash in your
lockfile. A related message appears when the store already holds that version with other content:

```text
Error: The store already holds github.com/acme/recipes:workflow/sat@1.2.0 with different content.
  Stored:   sha256-...
  Incoming: sha256-...
  A published version never changes, so sous will not overwrite it. Remove the entry on purpose
  if the version was really published again.
```

A recipe that [copies files](repositories-authoring.md#copy-files-from-elsewhere-in-the-repository) from
elsewhere in its repository keeps them in a second store entry, so the same two messages can name
`workflow/sat@1.2.0+copies`: the copied files that arrived do not match the hash the index records for them. The
fix is the same.

## A recipe built without its copied files

A build warns, once for each recipe version, when a recipe's manifest has `copies` but the copied files cannot
be had on this machine (each warning under a `WARNING:` heading, wrapped to the terminal's width). The recipe is
still built, without them: a skill arrives without its reference files, and a line that includes a copied file
fails the build. Each warning says why:

```text
   WARNING:
  recipes.copy-warnings: The recipe acme/a 1.2.0 copies files from elsewhere in its repository, but the repository host gitlab cannot download them (its plugin is older than Sous 1.8.0), so the recipe is built without them. Update the plugin that provides gitlab to a version made for Sous 1.8.0 or later, then build again.
```

The plugin that reads the repository's host predates copied files. Update it (`sous plugin show` lists the
plugins loaded), then build again. When no installed plugin reads the repository at all, the warning says
`no repository host plugin installed here reads its repository`; install the plugin for that host.

```text
   WARNING:
  recipes.copy-warnings: The recipe acme/c 1.2.0 copies files from elsewhere in its repository, but no copy of its repository's index on this machine lists the recipe, and Sous needs it to know which files to download, so the recipe is built without them. Run 'sous repo list --latest' while online to read the index again, then build again.
```

The index says which files to download and their hash, and this machine has no copy of an index that lists the
recipe: a build fully offline, before the repository's index was ever read here, gives this. Run
`sous repo list --latest` while online, then build again. A copies entry already in the store is used when the
cached index lists the recipe but not this version.

```text
   WARNING:
  recipes.copy-warnings: The recipe acme/e 1.2.0 declares copies, but it was released by a version of Sous older than 1.8.0, which recorded no copied files, so it is built without them. Releasing the recipe again with Sous 1.8.0 or later records them.
```

The version was released before Sous recorded copied files, so the index has nothing to download. Its
maintainers fix it by running `sous repo release` with Sous 1.8.0 or later, which records them for that version
from its tag; nothing in your project changes. A recipe pinned for one holder alone is named
`acme/widget 1.0.0 (the version pinned for acme/app)` in each of these.

```text
   WARNING:
  recipes.copy-warnings: The recipe acme/f 1.2.0 copies files from elsewhere in its repository, but some of its copies are written for a newer version of Sous, which this one cannot read, and its repository publishes no index that lists them, so the recipe is built without them. Update Sous, then build again.
```

The recipe's repository publishes through its tags alone, and a copy in this version's manifest uses something
a later Sous added. The hash its tag records covers the files of every copy, and this Sous would download only
those of the copies it reads, so it records no copies for the version. Update Sous, then build again; the newer
Sous reads the tag again and gets the copied files. A repository that publishes an index file lists every copy's
files there, so this Sous downloads all of them and builds with the copies it reads.

A command that downloads nothing (such as `sous repo list`) says nothing about copied files missing from the
store; the next `sous build` downloads them.

## A copied file that replaces another

```text
   WARNING:
  recipes.copy-warnings: In the recipe core/example, the copied file 'notes/install.md' (copies[1]) replaces the recipe's own file 'skills/example/install.md'.
  recipes.copy-warnings: In the recipe core/example, two copied files land at 'skills/example/install.md': 'notes/install.md' (copies[1]) replaces 'docs/install.md' (copies[0]).
```

Two files land at one path in the recipe, and the named one wins: a copied file over the recipe's own file, and
a later copy over an earlier one. It is the recipe author's to fix, by adding the losing path to a copy's
`exclude`, or changing a `destination` or `modifyPath`. Only a build that reads the recipe from a working copy
(a project's own recipe, or a linked one) prints it; a subscriber's build of an installed recipe does not.
`sous repo release --check` lists the same paths.

## A copy that is refused

Each of these stops `sous repo release` (as an error naming the manifest) and a build that reads the recipe from a
working copy, and names the recipe and the path:

| Message | Cause, and the fix |
|---------|-------------------|
| `The pattern '../../../../outside/**' of core/example copies[0] climbs above the repository's root: it goes up 4 folders from 'recipes/core/example'.` | A `relativeTo: recipe` pattern with more `..` segments than the recipe is deep. A copy takes only files inside its own repository; name a folder inside it |
| `The recipe core/example copies 'docs/link.md', which is a symbolic link.` | A matched file is a link. Copy the file the link points at instead, or exclude the link |
| `The recipe core/example copies 'shared/linked/own.md', which leaves the repository: its real path is ...` | A matched file's real path is outside the repository, through a linked folder. Copy files that live inside the repository |
| `... which is reached through a symbolic link (its real path is ...)` | A matched file is inside the repository, but reached through a linked folder. Name the real folder in the copy's patterns |
| `The file 'docs/install.md' of core/example copies[0] would land at '' under 'references', but a landing path must not be empty.` | `modifyPath` left nothing of the path (or a path that is absolute, holds a backslash, or holds an empty, `.` or `..` segment). Change `modifyPath` so every file keeps a plain relative path |
| `copies[0]: holds an expression ('$if'); 'copies' takes plain values only, because every subscriber must fetch the same files` | An expression in `copies` refuses the whole manifest. Write plain values |

A copy with any other mistake (a missing `destination`, `relativeTo: project`, a `..` pattern without
`relativeTo: recipe`) is left out alone, with the reason, as any entry sous cannot read; the release check fails
on it:

```text
include[0]: the pattern '../docs/**' starts with '..', which only a copy with 'relativeTo: recipe' accepts
```

## A release that refuses a copied file

A release refuses to run while a file a copy takes has uncommitted changes, because the tag records the copied
files as committed:

```text
Error: Cannot release while files it publishes have uncommitted changes.

  docs/install.md (copied into core/example)
```

Commit the file, then release again. A file git does not track is never copied, so an untracked file under a
copied folder does not stop a release.

An edit to a copied file changes every recipe that copies it, so each one needs a version raise. Without one,
`--check` refuses it:

```text
version 0.1.0 was already published as the tag 'core/example@0.1.0', and a file its copies bring in from elsewhere in this repository has changed since. A published version never changes: bump the version in this manifest, or with 'sous repo release --bump patch'.
```

and `--ci` (or `--no-bump`), which raises no versions, refuses it naming both the recipe's own files and the
copied ones, since either could have changed:

```text
version 0.1.0 is already published as the tag 'core/example@0.1.0', and this recipe's files, or the files its copies bring in from elsewhere in this repository, have changed since it. Raise the version in this manifest; a published version never changes.
```

Raise the version of each recipe it names, or run `sous repo release --bump patch`.

## A sibling with no tag

Releasing a recipe whose sibling in the same repository has never been published fails:

```text
Error: recipes/workflow/task-files/sous.recipe.yaml:
  it depends on 'workflow/sat', which has never been published: this repository carries no tag
  for it. Release it first, which cuts the tag 'workflow/sat@1.0.0'.
```

Every problem is printed with the manifest it was found in, and the run ends with
`Error: This repository cannot be released yet: 1 problem is listed above.` Release the sibling
first, or widen the scope so one run publishes both; sous tags a sibling before whatever depends on
it. A sibling that HAS been tagged but has changed since is only a warning:

```text
WARNING:
recipes/workflow/task-files/sous.recipe.yaml:
'workflow/sat' has changes since 'workflow/sat@1.0.0' that are outside this release's scope;
'workflow/task-files@2.0.0' will depend on 'workflow/sat@1.0.0'.
```

If that is not what you want, include the sibling in the release scope.

## A release with no git identity

```text
Error: Cannot release: git does not know who is making the commit.
```

A release commits the version bumps and the index, and cuts an annotated tag for every version it
publishes; git refuses to do either without an author identity. The check runs after the plan is
accepted and before anything is committed or tagged, so a run that stops here has written nothing.
Set `git config user.name` and `git config user.email` and run the command again; in a continuous
integration job, configure the identity of the account the release runs as, which the workflow
`sous repo init` scaffolds already does.

## An index older than you expected

Sous re-checks a repository's index only once its freshness window has lapsed; the window and its
default are described under
[Control freshness and the store](repositories-consuming.md#control-freshness-and-the-store).
A check is due when the repository has never been checked, when the window has lapsed, or when the
last recorded check time is in the future (a clock moved under sous). Any browsing command run with
`--latest` (`sous repo list --latest`, `sous search <text> --latest`) forces one for every trusted
repository and writes what it read to the cache; a dry run reads upstream too, but caches nothing.
Re-adding an already-trusted repository forces one for that repository; it refreshes the index and
changes nothing else:

```term
$ sous repo add https://github.com/acme/recipes --name acme-recipes
    Repository: acme-recipes
    Namespaces: workflow

  This project already trusted 'acme-recipes', so only its index was refreshed.
```

A failed check never breaks a build. Sous falls back to the copy it already has, says so, and
records the failure, so an unreachable host is not retried on every single build:

```text
Sous could not check the repository 'acme-recipes' for updates, so it is using the copy of its
index that it already had.
fatal: unable to access 'https://github.com/acme/recipes/': Could not resolve host github.com
```

## A store entry that fails its hash

```text
The cached copy of github.com/sous-io/sous:core/sous-skills@0.2.0 did not match its
recorded content hash, so it was removed from the store and will be fetched again.
```

This is a warning, not an error, and the build carries on. Every store entry records the hash of its
own content and sous verifies the tree on every lookup, so a store damaged by a crash, a partial copy
or a stray edit heals itself on the next run. Never edit files inside `$SOUS_HOME/cache`; the edit is
discarded, and `sous repo link` is the supported way to work against a checkout. A warning on every
build points at the machine: a filesystem that reorders writes, or two accounts sharing one store.

To reclaim space rather than repair, run `sous repo gc --dry-run` to see what would go, then
`sous repo gc`; what it evicts, and what it protects, is described under
[Control freshness and the store](repositories-consuming.md#control-freshness-and-the-store).

## A lockfile written by an older sous

Older lockfiles recorded only a repository's URL; each entry now also carries the canonical identity
the machine-wide store is keyed by. Reading an old lockfile is not an error: sous derives the
identity from the URL, and the field fills itself in on the next write. It fails only when the URL
belongs to no provider sous knows:

```text
repos.acme.identity is missing, and sous could not work one out from the url
'svn://example.com/recipes' because no provider recognizes it. Add an 'identity' to this entry,
or remove the lockfile and subscribe again to have sous rebuild it.
```

The repair for a lockfile that has drifted from the config, whether from a hand edit, a bad merge or
a subscription removed by hand, is `sous lock rebuild`, with `--dry-run` first. It resolves every
subscription against the cached indexes and replaces the lockfile outright, asking nothing and
granting no trust; a subscription whose repository is not added, or whose index is missing, is
reported by name. It downloads only a recipe whose index does not record what it depends on, to read
its manifest; when that download fails, nothing is written and the recipe is named, since a lockfile
written without it would drop the pins of its dependencies. `sous doctor` and `sous build` hold to the
same rule.

## Core skills missing after a sous upgrade

Every project is subscribed to the `core` namespace, and the matching recipe ships inside the sous
package, so a first run with no network still gets it. Right after an upgrade the `sous` repository
has usually not published the matching version yet, so sous folds the packaged version
into that repository's published data in memory and leaves the cache untouched; see
[The built-in repositories](repositories.md#the-built-in-repositories-and-core). Seeding
never fails a build, and when it genuinely fails it says so and carries on:

```text
Sous could not seed the core recipe it ships with, so the skills in the 'core' namespace are
unavailable until this is fixed.
EACCES: permission denied, mkdir '/home/me/.sous/cache'
```

The second line is the underlying failure, and it is nearly always a store that cannot be written:
`$SOUS_HOME` pointing somewhere read-only, a full disk, or a permissions problem left by running sous
once under `sudo`.

## Every build says a repository is linked

```text
WARNING:
One repository is LINKED to a working copy on this machine.
Their recipes are read from those checkouts, so versions, the lockfile and
freshness checks do not apply to them.

acme-recipes -> /home/me/Projects/acme-recipes

Run 'sous repo unlink <name>' to go back to the published versions.
```

This is working as intended and cannot be suppressed. A link makes a build read a repository from a
working copy instead of a published version, so it can produce something different from what a
colleague's build produces from the same commit, and a silent change of that size would be worse than
a noisy one. Run `sous repo unlink <name>` when you are done editing; a colleague seeing this warning
is seeing a link on their own machine. Links are never committed: they live in
`.sous/sous.links.json` (this project) or `$SOUS_HOME/sous.links.json` (every project on the machine),
and sous keeps the project's own map out of version control through the managed block it maintains in
`.sous/.gitignore`; the machine-wide map lives outside any working copy.

## A variable pattern that runs out of time

```text
apiUrl could not be checked: the pattern ^(([a-z]+)+)+$, published by the recipe
workflow/task-files, took longer than 100 milliseconds to run, so sous stopped waiting for it.
The pattern is too slow to run, and the answer was not the problem; this needs to be reported to
whoever publishes the recipe.
```

Recipe variables may declare a validation pattern, and sous runs each under a time budget (100
milliseconds by default) so a backtracking regular expression cannot hang a build. No answer you can
type would finish a runaway pattern, so this is a bug report for the publisher; until it is fixed,
pin the recipe to a version published before the pattern arrived.

## A local repository named by a relative path

On the command line a relative path is fine; `sous repo add ../recipes` expands it and stores the
absolute result (see [The local provider](repositories-providers.md#the-local-provider) for what a
bad path prints). Inside a config file a bare relative path never reaches a provider: config
validation rejects it first, as `repos.acme.url: Invalid input` inside the `Invalid sous config at
<path>:` block. An entry that does name the local provider, through a `file://` URL or
`provider: local`, gets the fuller explanation; either way, write the absolute path:

```text
Error: 'file://../recipes' is not a local repository path that sous can read.
  A local repository is named by an absolute path, or by the same path in 'file:///...' form. A
  relative path is not accepted, because a repository entry is read from a config file that
  several working directories may run against.
```

## A store two accounts share

Permission failures writing the store, entries that keep failing their hash, `sous repo gc`
evicting entries another user's project was using (it keeps only what the lockfile in front of it
pins), and machine-wide links nobody on that project created all point at one cause: two accounts
sharing a `SOUS_HOME`.

`$SOUS_HOME` defaults to `~/.sous`, and what it holds is laid out under
[The store on disk](repositories-file-formats.md#the-store-on-disk). It is
per-user state, and nothing in it is locked against two people writing at once; that includes
`global.config.jsonc`, whose [overrides](config-overrides.md) then apply to both accounts' projects.
It is also the one `SOUS_*` variable that may be set in a project's env file, because it does not
decide which project is active, so a project needing its own store can say
`SOUS_HOME=~/caches/sous-home` in `.sous/.env.local`. An env override file cannot set it, because it
decides where the overrides are listed. A bare or whitespace-only value counts as unset, and a leading `~` expands;
compare [Discovery and location flags](config-discovery.md), where `SOUS_CONFIG`, `SOUS_DIR` and
`SOUS_CONFD` are read from the real environment only.

## A private repository sous cannot read

```text
Error: could not read gitlab.com/acme/private-recipes.
  HTTP with token      no token found (GITLAB_TOKEN unset; git has no stored credential for gitlab.com)
  HTTP without token   302 to sign-in page: the repository is private
  git                  Permission denied (publickey)
Fix one of these:
  export GITLAB_TOKEN=<a token with read_repository>
  set up git access to gitlab.com (an SSH key, or a credential helper)
```

Sous tried every way it has to read the repository, and each line says why that one failed. Any
one fix lets sous read the index and download recipe files: sous hands the token it found to git for an
HTTPS download, so a token alone is enough to build. `gh` and `glab` are not needed to read.

A token the host refused is named by where it came from, on its attempt's line and in the fix. When
another way then works, the build goes on and warns once that the token was refused; replace the token
there, or unset the variable.
The order sous tries, and where it finds a token, are under
[Private repositories](repositories-providers.md#private-repositories).

The fixes follow from what the attempts said. When every attempt could not connect, the one fix is to
check that this machine can reach the host, or to set `HTTPS_PROXY` on a network that needs a proxy;
sous's HTTP reads honor `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY`. When git reached the repository and
said the file is not there, the fix is to check the URL, and no token is offered.

## A repository with nothing to read

```text
Error: https://github.com/acme/recipes has no 'sous.repo.yaml' (at its root or in '.sous/') and no
  'sous.index.json', so it is not a sous recipe repository, or nothing in it has been released yet.
```

Sous reached the repository and found neither a manifest nor an index. Check the URL first. If the
repository is meant to publish recipes, its maintainers commit a `sous.repo.yaml` and release.

```text
Error: https://github.com/acme/recipes/sous.repo.yaml says its index is at 'published/index.json', and
  https://github.com/acme/recipes has no file there.
  The repository's maintainers fix this: release again, or correct 'index' in the manifest.
```

The manifest's `index` setting names a file the repository does not hold. Only the repository's
maintainers can fix it. Where sous looks, in order, is under
[How a project reads a repository](repositories-file-formats.md#how-a-project-reads-a-repository).

## A recipe that requires a plugin

A recipe may require a sous plugin from npm, with a version range. `sous subscription add` refuses such a
recipe while the plugin is missing or outside the range, and `sous build` and `sous update` stop before
writing anything when a subscribed recipe's requirement breaks later, for example after the plugin was
removed from `package.json`. Each message names the plugin and the command that installs it. Run that
command, or rerun the subscribe with `--install-plugins`, which installs it through the project's package
manager without asking. `--skip-plugin-checks` (or `SOUS_SKIP_PLUGIN_CHECKS=1` in the environment) runs a command
without the check, and prints a warning that starts `Warning: --skip-plugin-checks is on.`

## A recipe or a file that needs a newer sous

Sous stops, and names `sous upgrade`, when:

- the project config's `requires.sous` leaves out the running sous (every command but `sous upgrade`,
  `sous doctor`, `sous --help` and `sous --version`);
- the lockfile pins a recipe version whose `requires.sous` leaves it out, or whose manifest is in a newer
  format (`sous build`; `sous update` and `sous build --update` only when no newer version this sous can
  use is published, since they move the pin up to one first);
- a file sous reads (the lockfile, the links map, the project config's `version`) is in a newer format
  version than it reads.

The usual cause is a teammate on a newer sous. Run `sous upgrade` (or `sous upgrade --version "<range>"` for a version the
requirement names), then run the command again. The messages, and the other choices they offer, are under
[When a recipe needs a newer sous](repositories-consuming.md#when-a-recipe-needs-a-newer-sous) and
[`requires`](configuration.md#requires-what-the-project-needs). Sous never changes a file it cannot read,
so nothing is lost while you upgrade.

## A warning about a key sous does not know

A warning such as `Sous ignored the config key "complation"` or `has the key "exlude" in contents[0], which
this version of Sous (1.8.3) does not know` names a key sous left out while reading a file you wrote. It is
either a typo (fix the spelling) or a key a newer sous reads (upgrade sous, or leave it for teammates who
have). `sous config validate` and `sous repo release --check` fail on such keys, so a typo is caught by the
check. See [Content sous does not know](repositories-file-formats.md#content-sous-does-not-know).

## Where to go next

- [Quickstart](repositories-quickstart.md): the shortest path from an empty project to a skill
- [Repositories](repositories.md): the model, and what lives where
- [Consuming recipes](repositories-consuming.md): adding, subscribing, updating, removing
- [Recipe variables](repositories-variables.md): answers, env files, unanswered questions
- [Authoring a repository](repositories-authoring.md): publishing, linking, releasing
- [Providers](repositories-providers.md): which URLs sous recognizes, and what `local` can do
- [Repository file formats](repositories-file-formats.md) and the
  [command reference](commands.md): every schema, every command, every flag
