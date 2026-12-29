# Using Repositories in a Project

These commands run in a sous project and change which recipe repositories it trusts, or look at
them. Trusting a repository authorizes its recipes to run code on this machine; nothing from a
repository runs, and only its index is read, before it is trusted. The trusted repositories are
the config key `repos`, written by these commands into `.sous/conf.d/500-repos.jsonc`.

## Adding and Trusting

- `sous repo add <url>` (or `--url`) adds a repository, which trusts it, then reads its index and
  reports its namespaces and recipe count. `<url>` is the repository's address or a path on this
  machine.
  - `--name <short-name>` sets the short name refs use for it (lowercase kebab-case); the default
    comes from the URL. A name already taken by a different repository is refused.
  - `--provider <id>` names the host when the URL does not give it away, for example a self-hosted
    GitLab: `github`, `gitlab`, `local`, or any host a plugin adds.
  - `--yes` (also `--trust`, `--force`) trusts it without asking. Without a terminal, pass it.
  - `--dry-run` shows what would change; a repository not yet trusted is not read.
- `sous repo trust <name|url|identity>` trusts a repository without adding anything else. Naming a
  repository the config switched off (such as `the-pantry` after `enabled: false`) switches it back
  on with no question. A URL or an identity (`github.com/owner/name`) is trusted under a short name
  made from it; a short name sous has no URL for needs `--url <url>`. `--yes` and `--dry-run` work
  as for `add`.
- `repo add`, `repo trust` and `repo remove` write the project's committed file by default
  (`--for-everyone`). `--for-me`, `--for-me-everywhere` or `--for-this-checkout` writes
  `500-repos.jsonc` in an override folder outside the project instead, so the trust is yours alone
  (see `about-sous-configuration`).

## Looking

- `sous repo list` (also `repo ls`) shows every repository the project trusts, switched-off ones
  included: URL, host, who added it, whether it always pulls, its range, the path of any link, and
  its recipe count.
  - `--installed` shows only the repositories this project has installed recipes from, with the
    pinned versions, never going upstream.
  - `--verbose` adds each repository's namespaces.
  - `--latest` (also `--remote`) reads every index upstream now, even one read moments ago.
- `sous repo search <text>` (also `sous search`, or `--text`) finds namespaces, recipes and
  variables whose name or description holds the text, in every trusted repository, best match
  first.
  - `--limit <n>` shows at most this many matches (default 20).
  - `--installed` searches only the recipes this project has installed, never going upstream.
  - `--latest` reads every index upstream first.

## Removing

`sous repo remove <name>` (also `repo rm`) stops trusting a repository. It first lists everything
that goes: the subscriptions that resolve into it, the locked recipes held only through them, the
built files the next build deletes, and this project's link to it (the checkout stays on disk).
Then it asks "Stop trusting '<name>'?" (`--yes` answers) and rebuilds (`--no-build` skips that);
`--dry-run` shows the list and changes nothing.

- A repository sous provides itself (`the-pantry`) is switched off instead, by recording
  `enabled: false`; `sous repo trust the-pantry` switches it back on.
- The repository `sous`, which publishes the core recipe, cannot be removed or switched off.
- A repository or subscription written in one of the project's own config files, rather than the
  file sous manages, is never edited: the repository is refused, naming the file to edit, and such
  a subscription stays.

## The Machine-Wide Store

Every recipe version a project fetches is kept in a machine-wide store shared by every project.
The files a version copies from elsewhere in its repository (its manifest's `copies`) are a second
entry beside it, `<version>+copies`, which `sous repo gc` keeps whenever it keeps the version.
A build downloads them from the version's tag and checks them against the index's hash; nothing
about them goes in the lockfile.
`sous repo gc` evicts the least recently used versions until the store fits its size cap (the
config key `store.maxBytes`, 1 GiB by default), never one this project's lockfile pins and never
one a newer sous wrote (it counts as kept), and removes what an interrupted download left behind. An evicted version is downloaded again by the next build
that needs it. `--max-bytes <n>` collects down to another cap; `--dry-run` prints what would be
evicted.

## Recipes Built Without Their Copied Files

A build that cannot have a recipe's copied files still builds the recipe, without them, and warns
once per version, under a `WARNING:` heading
(`recipes.copy-warnings: The recipe <recipe> <version> ...`). What each
warning means, and what to do:

- `... but the repository host <host> cannot download them (its plugin is older than Sous 1.8.0)`:
  update the plugin for that host; `... no repository host plugin installed here reads its
  repository`: install it.
- `... no copy of its repository's index on this machine lists the recipe, and Sous needs it to
  know which files to download`: run `sous repo list --latest` while online, then build again.
  This is the one offline limit: with no cached index listing the recipe, the copied files cannot
  be used.
- `... declares copies, but it was released by a version of Sous older than 1.8.0, which recorded
  no copied files`: the repository's maintainers release it again with Sous 1.8.0 or later; the
  project changes nothing.
- `... some of its copies are written for a newer version of Sous, which this one cannot read`: a
  tags-only repository's version uses a copy feature of a later Sous; update Sous, then build
  again.
- `In the recipe <recipe>, the copied file '<path>' (copies[<n>]) replaces the recipe's own file
  '<path>'.` (or `two copied files land at`): printed only by a build that reads the recipe from a
  working copy (the project's own recipe, or a linked one); the recipe author's to fix, with a
  copy's `exclude`. A subscriber's build of an installed recipe does not print it.

A command that downloads nothing (`sous repo list`) says nothing about missing copied files. A Sous
older than 1.8.0 builds such a recipe without its copied files and says nothing. The MCP server
(`sous mcp`) sees a copied file added or removed only after its config is rebuilt (restart it);
edits to a copied file's text are seen at once.
