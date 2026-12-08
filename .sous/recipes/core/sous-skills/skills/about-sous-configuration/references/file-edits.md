# Declared File Edits (`editor.edits`)

Sous overwrites the files it owns (compiled skills, agents, memory files) on every build. Files that
belong to the project or to another tool (`.claude/settings.json`, `.mcp.json`, `.gitignore`, a
YAML file, the frontmatter of a Markdown file, a file in the home directory) are changed through
**declared edits** instead: an entry in the config key `editor.edits` says what must be true in the
file, and on every build sous makes exactly that change, leaves every other byte alone, records
what it did, and undoes it once the entry is no longer declared.

Use a declared edit whenever a project or a recipe needs part of a file sous does not own to hold
something. NEVER write such a change by hand and expect it to stay in step with the recipes, and
NEVER edit a file sous compiled (those are changed at their source).

## Where Entries Come From

`editor.edits` (`object[] = []`) is one list, filled from three places:

- **The project's own config**: the primary `sous.config.*` file or a `conf.d/` layer the project
  writes (never `conf.d/500-*` to `conf.d/599-*`). A relative `file` is read from the project root.
- **A recipe's manifest**: a top-level `edits:` list in `sous.recipe.yaml`, in exactly the same
  shape. Every active recipe's entries are added to `editor.edits`, marked with the recipe's id.
  In a recipe entry, `${name}` reads the recipe's own variable answers, an entry may be a config
  expression (`$if`, `$expr`), and a `$file` path is relative to the recipe's folder.
- **A sous plugin**, from its code. The website page linked at the end describes the plugin API.

The order of the list decides conflicts: a later entry wins. Recipes' entries come first, in the
order of their ids (`acme/a` before `acme/b`), and the project's own config files are applied after
every recipe, so **the project's entry wins** over a recipe's at the same place.

`sous config get editor.edits --layers` shows every entry and which recipe, plugin or file added
it. `sous config validate` checks every entry.

## An Entry

Each entry names one `file`, then one or more **operations**. An operation's key always holds an
object with everything it needs, including `path`, the place in the file it acts on. There is no
short form: `set: "x"` is a ConfigError; write `set: { path: ..., value: "x" }`.

```yaml
# .sous/sous.config.yaml (the project's own config)
editor:
  edits:
    # The list holds these items; sous adds the missing ones.
    - file: .claude/settings.json
      ensureIncludes:
        path: permissions.allow
        items: ["Bash(git-commit.sh:*)", "Bash(issues.sh:*)"]

    # One value at a path.
    - file: .claude/settings.json
      set:
        path: env.SESSION_HARNESS_MODE
        value: strict

    # A line in a plain text file.
    - file: .gitignore
      ensureLine:
        line: "docs/context/.kw-session-*"
```

The same entries in JSONC:

```jsonc
{
    "editor": {
        "edits": [
            { "file": ".claude/settings.json", "set": { "path": "env.SESSION_HARNESS_MODE", "value": "strict" } }
        ]
    }
}
```

In a recipe, the same entries go under `edits:` at the top level of `sous.recipe.yaml`.

### The keys of an entry

- `file` (`string`): the file, relative to the project root. `~` and `${variables}` work, and a
  file outside the project is allowed. Required, except in an `ensureDirectoryExists` entry.
- One or more operation keys, by name or by any of their other names (the tables below).
- `operations` (`object[]`): instead of operation keys, a list in which each item holds exactly
  one operation. Use it for an exact order, or to run one operation twice. An entry has operation
  keys or `operations`, never both.
- `assert` (`object`): an assertion about the file (see "Assertions").
- `silence` (`object`): quiets this declarer's automatic assertions on the file (see "Automatic
  Assertions").
- `once` (`boolean = false`): applies the entry on the first run only; later changes to the value
  are kept. A `once` entry gets no automatic assertions.
- `rollback` (`boolean = true`): undoes the entry when it is no longer declared. `false` leaves
  its result in place.
- `backupBeforeChange` (`boolean = false`): copies the file to `.sous/backups/` before sous
  changes it.
- `backupOnRemoval` (`boolean = true`): copies the file to `.sous/backups/` before a rollback
  deletes it.

An entry needs at least one operation, an `assert` or a `silence`. Any other key, a misspelt
operation or a missing parameter is a ConfigError naming the entry.

### Paths

`path` names a place in the document: keys joined by dots, `[n]` for a list index from 0, and a
key holding other characters in double quotes. `""` or no `path` is the whole document.

```text
permissions.allow
hooks.PreToolUse[0].hooks
env."MY.DOTTED.NAME"
```

In a Markdown file the document is its YAML frontmatter (`path: model`). The text operations
(`ensureLine`, `removeLine`, `ensureBlock`, `appendText`, `prependText`, `replaceText`,
`replacePattern`) work on the whole file's text when `path` is the root, and on a string value
when `path` names one. In a plain text file, the document is its list of lines, so the list
operations work on lines too.

### Several operations in one entry

Operation keys in one entry run in a fixed order (the "Order" column below), not the order they
are written: for example a `sort` always runs after an `ensureIncludes`. An `operations` list runs
as written.

```yaml
- file: .claude/settings.json
  operations:
    - ensureIncludes: { path: permissions.allow, items: ["Bash(git-commit.sh:*)"] }
    - ensureIncludes: { path: permissions.deny, items: ["Bash(rm:*)"] }
```

## Operations

Most operations state what must be true, and change the file only when it is not already true.
**Actions** (marked below) act every time they run, so sous runs each one once, when the entry is
first applied, and never again while the entry stays the same.

Every operation also takes `path`, `assertion: none` (drops its automatic assertion) and
`document` (in a YAML file holding several documents, which one, from 0; see "Formats").

### Files and folders

| Order | Operation | Parameters | Other names | What it makes true |
| --- | --- | --- | --- | --- |
| 0 | `ensureFileExists` | `content` | `createIfMissing` | The file exists. A missing file is created with `content`; an existing one is left exactly as it is. |
| 0 | `ensureDirectoryExists` | `paths` | | The folders exist. Goes in an entry of its own, with no `file`. Paths are relative to the project root. |

`content` may be a string (written as it is) or a structured value (written in the file's format).
`{ $file: starter/settings.json }` reads it from a file: a `.json`, `.jsonc`, `.yaml` or `.yml`
file gives its value, any other file its text, and a file whose name holds `.tpl.` is rendered as
a Liquid template first.

```yaml
edits:
  - ensureDirectoryExists:
      paths: [docs/context, docs/work]
  - file: .kw/descriptor.json
    ensureFileExists:
      content: { $file: starter/descriptor.tpl.json }
```

### Values and objects

| Order | Operation | Parameters | Other names | What it makes true |
| --- | --- | --- | --- | --- |
| 10 | `ensureObject`, `ensureList` | | | The value is an object (or a list); anything else is replaced by an empty one. |
| 10 | `wrapInList` | | | A value that is not a list becomes a list holding it. |
| 10 | `unwrapList` | | | A list of exactly one item becomes that item. |
| 20 | `set` | `value`, `ifMissing` | `ensureValue`, `replace`; `setIfMissing`, `ensureDefault` (with `ifMissing: true`) | The path has exactly this value. With `ifMissing: true`, only a missing value is set. |
| 20 | `setIfEquals` | `value`, `equals` | | Sets the value only while the path holds `equals`. |
| 20 | `renameKey` | `name` | | The key is renamed, keeping its place and value. Nothing happens when the new name is taken. |
| 20 | `copy` | `to`, `ifMissing` | | The value at `to` is a copy of the value at `path`, as the file holds it on each build. |
| 20 | `move` | `to`, `ifMissing` | | The value at `path` moves to `to`. Within one object it is a rename. `path` must end in a key. |
| 25 | `merge` | `value`, `ifMissing` | `ensureKeys`, `deepMerge`; `mergeIfMissing` (with `ifMissing: true`) | The object has these keys with these values, deeply; a list in `value` adds its missing items. With `ifMissing: true`, only missing keys are added. |
| 50 | `delete` | | `ensureAbsent` | The path does not exist. |
| 50 | `deleteIfEquals` | `value` | | Deletes the value only while it equals `value`. |
| 50 | `deleteIfEmpty` | | | Deletes the value only while it is `{}`, `[]`, `""` or `null`. |
| 50 | `deleteKeys` | `keys` | | None of these keys exist in the object. |
| 50 | `keepOnlyKeys` | `keys` | | The object has no keys but these. |
| 70 | `increment`, `decrement` (actions) | `value` | | Adds (or subtracts) `value`, default 1; a missing number counts as 0. |
| 70 | `toggle` (action) | | | Turns `true` into `false` and back; a missing value becomes `true`. |
| 95 | `sortKeys` | | | The object's keys are in order. |
| 95 | `moveKeyBefore`, `moveKeyAfter` | `key`, `anchor` | | The key `key` comes just before (after) the key `anchor`. Nothing happens when either is missing. |
| 95 | `moveKeyFirst`, `moveKeyLast` | `key` | | The key `key` comes first (last). Nothing happens when it is missing. |

`copy` and `move` do nothing while `path` is missing; a value already at `to` is replaced (and put
back on rollback), or kept with `ifMissing: true`. When the value is known while writing the
entry, `set` says the same thing more directly.

### Lists

| Order | Operation | Parameters | Other names | What it makes true |
| --- | --- | --- | --- | --- |
| 25 | `replaceWhere` | `where`, `item` | | Every item whose fields match `where` is replaced by `item`. |
| 25 | `updateWhere` | `where`, `value` | | Every matching item has the keys of `value` set on it. |
| 25 | `mergeWhere` | `where`, `value` | | Every matching item has `value` merged into it, deeply. |
| 30 | `upsertWhere` | `match`, `item` | `ensureItemWhere` | The list has an item matching `match`, equal to `item`: a matching item is replaced, or `item` is added. |
| 40 | `ensureIncludes` | `items` (or `item`), `position` | `appendIfMissing`, `union`; `ensureFirst`, `ensureLast`; `ensureAt` (with `index`) | The list contains each item; missing ones are added. With `position` `first`, `last` or an index, the items are at that place, moved there if needed. |
| 40 | `prependIfMissing` | `items` (or `item`) | | A missing item goes at the start, in the order given; an item already there stays where it is. |
| 40 | `append` (action) | `items` (or `item`), `position` | `prepend`; `insertAt` (with `index`); `insertBefore`, `insertAfter` (with `before` or `after`) | Adds the items even if they are already there. |
| 40 | `insertBeforeWhere`, `insertAfterWhere` (actions) | `where`, `items` (or `item`) | | Adds the items just before (after) the first item matching `where`, or at the end when none matches. |
| 50 | `remove` | `values` or `where` | `removeValues`, `ensureExcludes`; `removeValue` (with `value`); `removeWhere`, `ensureNoItemWhere` (with `where`) | The list holds none of these values, or no item matching `where`. |
| 50 | `removeAt` (action) | `index` | | Removes the item at `index`. |
| 80 | `dedupe` | `by` | `ensureUnique`; `dedupeBy` (with `by`) | The list has no duplicates; the first of each is kept. `by` compares one field. |
| 90 | `sort` | `by`, `descending` | `ensureSorted`; `sortBy` (with `by`) | The list is in order: numbers by value, text by code point. `by` sorts by one field. |
| 95 | `moveItem` | `item` or `where`, `position` | `moveItemWhere` (with `where`) | The item is at `position`. Nothing happens when the item, or the item to put it beside, is missing. |

`where` and `match` are objects of fields: an item matches when each field equals the item's field
of that name (`where: { matcher: Bash }`).

`position` takes `first` (or `start`), `last` (or `end`), an index from 0, `{ before: <item> }`,
`{ after: <item> }` or `{ line: n }` (from 1). An `after` or `before` item that is not found means
the end. `moveItem` also takes `{ beforeWhere: {...} }` and `{ afterWhere: {...} }`.

Prefer the statements (`ensureIncludes`, `upsertWhere`) over the actions (`append`,
`insertAfterWhere`): a statement keeps the item in the list once, whatever builds come and go.

```yaml
- file: .claude/settings.json
  upsertWhere:
    path: hooks.PreToolUse
    match: { matcher: Bash }
    item: { matcher: Bash, hooks: [{ type: command, command: acme-guard.sh }] }
```

### Text and lines

| Order | Operation | Parameters | Other names | What it makes true |
| --- | --- | --- | --- | --- |
| 50 | `removeLine` | `line` | | The text does not contain this line. |
| 60 | `ensureLine` | `line`, `position` | | The text contains this line, anywhere. A missing line goes at `position` (default: the end). |
| 60 | `ensureBlock` | `name`, `content`, `position`, `comment` | | The text holds a block between two marker lines, holding exactly `content`. |
| 60 | `appendText`, `prependText` (actions) | `value` | | Adds `value` at the end (start) of the text. |
| 60 | `replaceText` | `match`, `value` | | Every occurrence of `match` becomes `value`. |
| 60 | `replacePattern` | `match`, `value` | | Every match of the regular expression `match` (`"^a"` or `"/^a/i"`) becomes `value`, with `$1` and so on. |

`ensureBlock` writes its markers in the file's comment style (`#`, `//`, `<!-- -->`, `/* */`, `--`
or `;`, chosen from the file's name; `comment` overrides it):

```text
# >>> sous managed: kw (do not edit between these markers)
docs/context/.kw-session-*
# <<< sous managed: kw
```

If a marker line is missing or appears twice, sous does not guess: it skips the edit with a
warning, and the block's assertion fails.

### Comments

| Order | Operation | Parameters | What it makes true |
| --- | --- | --- | --- |
| 100 | `setCommentBefore` | `text` | The key or list item at `path` has this comment on the lines directly above it (`text` may have several lines). |
| 100 | `setCommentAfter` | `text` | The key or list item has this comment at the end of its line (one line). |
| 100 | `removeComment` | `before`, `after` | The comment is gone: `before: true` or `after: true` for one place, neither for both. |

`text` is the comment's words, without `#` or `//`. Comments work in JSONC, YAML and Markdown
frontmatter. Plain JSON (such as `.claude/settings.json`) has no comments, so a comment edit there
is skipped with a warning; so is one on a value that shares its line with others (inside `[...]`
or `{...}`).

## Formats

The format comes from the file's name:

- **JSON** (`.json`), and **JSONC** (`.jsonc`, plus `tsconfig*.json`, `jsconfig*.json`,
  `devcontainer.json`, `.eslintrc.json` and any `.json` file in a `.vscode/` folder): comments,
  key order and layout are kept.
- **YAML** (`.yaml`, `.yml`): comments and each string's quoting style are kept.
- **Markdown** (`.md`, `.markdown`, `.mdx`): the document is the YAML frontmatter; the body is
  kept byte for byte.
- **Plain text lines**: ignore files (`.gitignore` and any `.<name>ignore`), `.gitattributes`,
  `CODEOWNERS`, `.env` and `.env.*`, `.nvmrc` and other version pins, `.txt`, and any file sous
  does not recognize.
- **TOML** files are skipped with a warning.

A YAML file holding several documents separated by `---` lines (a Kubernetes manifest, for
example) is edited one document at a time: each operation names its document with `document`,
an index from 0, and every other document stays byte for byte. An operation without `document` on
such a file skips the file; an index past the last document skips the edit with a warning.

```yaml
- file: deploy/web.yaml
  set: { document: 1, path: spec.replicas, value: 3 }
```

## When Edits Run

- **`sous build`** applies every declared entry after compiling and pruning (so an entry can edit
  a file sous just compiled), and before the recipes' `afterBuild` handlers. Every command that
  runs a build does the same: `sous init`, `sous launch`, `sous build --update`, the commands that
  subscribe or change recipes, and each rebuild of `sous build --watch`.
- **No edits run** on `sous prune`, `sous build --no-compile`, or a build whose compile step
  failed.
- **`sous build --dry-run`** works out every edit and checks every assertion, and writes nothing.
- **`sous doctor`** checks every assertion the same way, writing nothing (`sous doctor --only
  assertions` runs that check alone). A failing assertion at level `error` is a problem; at level
  `warn`, a warning.

On each build, sous:

1. **Undoes entries no longer declared** (the recipe was unsubscribed, the entry was deleted, a
   condition stopped matching), last applied first. A value sous set goes back to what it was; an
   item sous added is removed while items others added stay; a key sous deleted comes back in its
   old place with its comments; a sort or key move restores the old order. Undoing happens only
   when the config loaded without errors and every entry could be read. `rollback: false` skips it.
2. **Applies every declared entry**, in list order. If someone changed a value an entry sets, sous
   puts it back.
3. **Creates a missing file** an entry edits, and the folders that hold it. When no entry names a
   file sous created any more, it is backed up and removed, with each folder sous created for it
   that is now empty. A folder that was already there, or that holds anything, stays.
4. **Checks the assertions** on the file as it is about to be written.
5. **Writes each file once**, unless an assertion at level `error` failed.

A file sous cannot parse is skipped with a warning and left exactly as it is. What sous did is
reported only in debug output (`--log-level debug`); an ordinary build stays quiet.

The record of what sous applied is `.sous/sous.edits.json` (`editor.historyFile` moves it), and
backups go to `.sous/backups/<date>/<time>/<path>`. Sous adds both to `.sous/.gitignore`. NEVER
edit or delete the record by hand: without it sous cannot undo what it applied.

## Assertions

An assertion states something that must hold in a file after every edit. Use one where a tool
breaks without the value:

```yaml
edits:
  - file: .claude/settings.json
    assert:
      path: permissions.allow
      includes: "Bash(git-commit.sh:*)"
      message: The session harness cannot commit without this rule.

  - file: AGENTS.override.md
    assert:
      maxBytes: 32768
      level: warn
      message: Codex cuts project instructions off at 32 KiB.
```

The keys of `assert`:

- `path` (`string = ""`): where the checks read; `""` is the whole document (or the whole text,
  for text and size checks).
- `level` (`"error" | "warn" = "error"`): `error` fails the build; `warn` prints a warning.
- `message` (`string`): what to tell the person whose build failed.
- `not` (`boolean = false`): turns every check in this `assert` around.
- One or more checks, from the table below. Each check is a separate assertion with the same
  settings.

| Check | Argument | Holds when |
| --- | --- | --- |
| `equals` | a value | The value equals it, deeply. |
| `includes` | a value | A list has the item (an object item matches on the fields given); a string contains the text; an object has these keys and values. |
| `excludes` | a value | The opposite of `includes`. |
| `exists` | `true` or `false` | The path exists (`false`: it does not). |
| `first`, `last` | an item | The list's first (last) item equals it. |
| `at` | `{ index, item }` | The list's item at `index` equals `item`. |
| `itemWhere` | fields, or `{ match, item }` | An item has these fields (and, with `item`, equals it). |
| `noItemWhere` | fields | No item has these fields. |
| `unique` | `true`, a field name, or `{ by }` | The list has no duplicates. |
| `sorted` | `true`, a field name, or `{ by, descending }` | The list is in order. |
| `sortedKeys` | `true` | The object's keys are in order. |
| `type` | `object`, `array`, `string`, `number`, `boolean`, `null` or `missing` | The value is of that type. |
| `matches` | a regular expression (`"^a"` or `"/^a/i"`) | The string value matches it. |
| `includesLine` | a line | The text holds that line. |
| `includesBlock` | a name, or `{ name, content }` | The text holds that managed block (with that content). |
| `lessThan`, `lessThanOrEqualTo`, `greaterThan`, `greaterThanOrEqualTo` | a number | The number value compares so. |
| `fileExists`, `fileDoesNotExist` | `true` or `false` | The file exists (does not). `fileExists: false` means `fileDoesNotExist: true`. |
| `directoryExists`, `directoryDoesNotExist` | `true` or `false` | `file` names a folder that exists (does not). |
| `maxBytes`, `minBytes` | a number | The file's size in bytes is at most (at least) this. |
| `maxCharacters`, `minCharacters` | a number | The same, in characters. |
| `maxTokens`, `minTokens` | a number | The same, in tokens (the `o200k_base` tokenizer, so approximate for any one model). |

A check that reads the document fails on a missing or unparseable file; a size check fails on a
missing file.

### When an assertion fails

- At level `error`, that file is **not written**; every other file is, and the build ends with exit
  code 1. The message shows every edit that changed the value in this build, in order:

```text
Assertion failed in .claude/settings.json at permissions.allow
  voltagrid/session-harness expects it to include "Bash(git-commit.sh:*)".
  The session harness cannot commit without this rule.

  What changed this value, in order:
    1. voltagrid/session-harness   ensureIncludes   ["Bash(git-commit.sh:*)"]
    2. acme/strict-permissions     set              []
```

- At level `warn`, the message is printed as a warning, and the file is written.
- `sous build --ignore-failed-assertions` prints every failed assertion as a warning, writes the
  files and ends the build as successful. `sous build --keep-going` does the same and also ignores
  failed `check` handlers. `sous build --watch --ignore-failed-assertions` keeps it for every
  rebuild. No config setting makes it permanent: fix what the assertion expects instead.

### Automatic assertions

Most operations also check, at level `warn`, that their own result still holds once every edit to
the file is made: `set` checks `equals`, `ensureIncludes` checks `includes`, `sort` checks `sorted`,
`ensureLine` checks `includesLine`, and so on. When two declarers set different values at one
path, the later one wins and the earlier one's automatic assertion warns, with the history above.
A declarer that writes its own `assert` at a path gets no automatic assertion there.

To quiet an automatic assertion that is wrong for the case:

```yaml
edits:
  # On one operation.
  - file: .claude/settings.json
    sort: { path: permissions.allow, assertion: none }

  # At a path, for chosen kinds (the kinds are the check names above).
  - file: .claude/settings.json
    silence: { path: permissions, kinds: [sorted, unique] }

  # Every kind except these, at this key only.
  - file: .claude/settings.json
    silence: { path: permissions.allow, except: [includes], scope: key-only }

  # The whole file.
  - file: .claude/settings.json
    silence: {}
```

`scope` is `key-and-below` (the default), `key-only` or `below`. A silence covers only the
automatic assertions of the same declarer's entries: a project cannot silence a recipe's, and a
recipe cannot silence another recipe's.

## Gotchas

- **An entry is identified by who declared it plus what it says**, after `${variables}` are filled
  in. Changing any parameter, or a variable answer it uses, makes it a new entry: the old one is
  undone and the new one applied in the same build. A `once` entry or an action that is changed
  runs again.
- **Between recipes, the id decides who wins**, not the order of subscribing. A project that needs
  a different value declares it in its own config, which wins over every recipe.
- **Actions run once.** `append`, `insertAfterWhere` and the other actions do not put their item
  back if someone removes it later. Use a statement for anything that must stay true.
- **An edit to a file sous compiles** works, because edits run after the compiler; but the edit is
  usually better made in the file's source template.
- **`~` is expanded in `file` only**; `ensureDirectoryExists` paths are read from the project root.
- **Comments cannot go in plain JSON**: a comment operation on `.claude/settings.json` is skipped
  with a warning.
- **A recipe edit cannot be removed by the project** except by switching the recipe off, or by a
  `conf.d/*.patch.json` file that removes the list item (fragile: its index is never recomputed).
  Overriding the value with a later entry is the usual answer.
- **A recipe edit that a `$if` on `harness.id` gives to one harness only is skipped** (a known
  gap, up to at least sous 1.7.0), such as one under `"$if": "harness.id == 'claude-code'"`. The
  configuration page says such an entry is added to `editor.edits` marked with its harness, but the mark is a `harness` key the entry check does not accept, so the build warns
  `editor.edits[N] was skipped: 'harness' is not an operation or a setting of an entry.` Condition
  the edit on one of the recipe's own variable answers instead; for example, a `team/helper` edit
  to `.claude/settings.json` with `"$if": "useClaudeCode"` rather than
  `"$if": "harness.id == 'claude-code'"`.

The full page, with more examples and the plugin API for adding entries from code, is
`editing-files.md` in the installed sous package's `docs/markdown/` folder (the
`about-sous-configuration` skill gives its path), also published at
https://sous.io/markdown/#/editing-files.
