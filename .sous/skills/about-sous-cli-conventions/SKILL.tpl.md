---
name: about-sous-cli-conventions
description: >
  YOU MUST load this skill when adding or changing any sous command, intent, flag, prompt,
  question, help text, command output, error message, table, reference argument, or a config
  file sous writes. It holds sous's own CLI conventions and the code that enforces each one.
user-invocable: false
---

# About Sous CLI Conventions

These conventions bind every command, flag, question, table and file sous writes. Where the code
already holds the mechanism, use it rather than building a second one beside it.

The agent performing this work MUST also load `about-cli-command-design`. It holds the general
rules that sous follows too: help describes exactly the thing it names, in one sentence, with no
tips and no "see also"; command output never ends in a footer hinting at another command; a
command never prompts without a terminal and its error names the question and the flag that would
have answered it; informed consent, never prevention, and never stating what a user intended; an
error carries a literal `Error: ` prefix. This skill adds sous's own rules and where their code is.

**A stated requirement that is unmet stops the command.** This is the one exception to informed
consent: a `requires.sous` or `requires.plugins` that the project or a recipe states, and that the
running sous or the installed plugins do not meet, stops the command, because the requirement's
author set the rule, not sous (law L6's exception, in `docs/markdown/architecture/law-exceptions.md`).
Every such stop ends with numbered choices, the recommended one first, one of them the switch that
gets past it for one run: `--skip-sous-version-checks` or `--skip-plugin-checks`. A check reads its
switch through `skipsSousVersionChecks` or `skipsPluginChecks`
(`packages/sous-plugin-api/src/checks.ts`), never a flag of its own, and a Sous version stop builds
its choices with `sousRequirementChoices` (`packages/sous-plugin-api/src/errors.ts`).

## Names and Flags

- **Names read like speech, and a small fixed set of choices gets one switch per choice.** Strip
  the punctuation from a command or flag and it should sound like something one person would say
  to another: `--move-includes`, `--copy-includes` and `--leave-includes` (help names the default),
  never `--included-files <move|leave>`. A convention may force an exception, such as a `--no-`
  form, but natural phrasing is always the aim. The user, 2026-11-15: "if I remove the special
  characters, operators, and all of that, from <x>, does it sound like something a person would
  say to another person? \"included files leave\" ... umm ... no. `--move-includes` ... yes."
- **Topics are singular** (`repo`, `subscription`, `config`); `vars` is the deliberate plural.
  Every topic accepts both spellings, with the alternate hidden (`BUILT_IN_GROUPS` in
  `packages/sous-plugin-cli/src/groups.ts`, whose `aliases` hold the hidden spelling).
- **One confirmation flag family, from the shared flag options** (`yesFlag` and `yesFlagNoTrust` in
  `packages/sous-plugin-recipes/src/part-a/intents/schema.ts`; the command line reads `-y` and `-f` in
  `packages/sous-plugin-cli/src/flags.ts`): `--yes` with `-y` is the primary spelling, `--force`
  and `-f` are aliases of it, and `--trust` is added where trust is the question. Aliases render
  as a suffix on the primary's help line; never declare a second flag.
- **Only `sous repo release` edits a version number, and only in the repository it is run in.**
  It raises a changed recipe whose version still equals its last tag; `--bump` chooses how far
  (a patch step by default) and `--no-bump`, which `--ci` implies, makes an unraised change an
  error instead. The rule lives in `buildReleasePlan` (`packages/sous-plugin-authoring/src/release/plan.ts`).
- **Variable definitions require `description` and `example`.** The description says, in full
  sentences, what the setting is for, what the default does, and what else is acceptable; the
  prompt itself stays one plain question.

## References

How refs are read and matched is written down in "Ref forms" in
`docs/markdown/repositories-file-formats.md`; this section holds only the rules about the code.

- **Every command that takes a reference resolves it through `packages/sous-plugin-refs/src/`.**
  `RefsResolver.resolve` (`createRefsResolver`, `resolver.ts`) reads what a word on the command
  line names, over the kinds the command accepts (repository, namespace, recipe, variable,
  environment variable name). `RefsPicker` (`createRefsPicker`, `picker.ts`) settles which meaning
  a run proceeds with: one match, a question, `--accept-first`, or the shared non-interactive
  failure. The listing order is the contract. The picker reports what a reference resolved to
  with `reporter.resolvedReference(reason, facts)`, which the terminal draws
  (`formatResolvedReference`, `packages/sous-plugin-cli/src/views/ref-report.ts`) as the facts in
  a key and value list, then one sentence saying why that candidate won. Never resolve a name by
  walking an index or a definition list in a command.
- **One ref parser, told where the ref came from**: `RefsParser` (`createRefsParser`,
  `packages/sous-plugin-refs/src/parser/parser.ts`) reads every form and returns every reading,
  and the `RefPrunerEntity` (`packages/sous-plugin-refs/src/pruners/pruners.ts`) for the ref's
  `RefSource` (the place it was written) drops what that place refuses, saying what to write
  instead. Never parse a ref, or split a key, anywhere else (`splitRecipeKey` and
  `namespaceOfKey` in `packages/sous-plugin-recipes/src/part-a/catalog.ts` take stored keys
  apart). A ref is stored and printed as its published identity (namespace and recipe), never as
  a folder path. Any spelling that settles to one identity is accepted, including a folder path
  or a pasted browser URL; host-specific readings belong to each provider's `readLocation`.

## Prompts

- **Never prompt when the terminal is not ours**: `--non-interactive`, a `CI` that is set and not a
  "no" spelling, or no TTY (`canPrompt` and `whyCannotPrompt` in
  `packages/sous-plugin-cli/src/terminal-prompter.ts`). Whether sous runs in CI is decided only by
  `inContinuousIntegration` (`packages/sous-plugin-api/src/booleans.ts`); any other behavior that
  differs in CI calls it too. Fail
  instead, naming both the question that could not be asked and the flag that would have answered
  it, and print the command's help under the error. All of it goes to stderr, so piped stdout
  stays clean.
  The one exception is an optional offer, which the command does not need in order to do what was
  asked: a recipe's recommendations (ADR 0044) and a retired recipe's replacements (ADR 0042).
  Without a terminal and without the switch that answers it, such an offer is neither accepted nor
  declined; the command finishes and its output lists what is pending.
- **A question has room around it**: two blank lines above the "Question N of M" header
  (`questionEntry`, `packages/sous-plugin-cli/src/terminal/render-entry.ts`) and one above every
  prompt (`TerminalPrompter.setApart`, `packages/sous-plugin-cli/src/terminal-prompter.ts`).
- **A prompt reads one line.** `TerminalPrompter` shows the value Enter alone accepts in parentheses
  after a text question, numbers a list's choices and takes the number (`Pick a number (1):`), and
  shows `[Y/n]` or `[y/N]` after a yes-or-no question; an answer that does not fit is refused with
  the reason and the question asked again. There are no arrow-key pickers and no key legends.
- **Every yes-or-no value read from text goes through `indicatesEnabled`**
  (`packages/sous-plugin-api/src/booleans.ts`): flags given a value, prompt answers, variable
  answers, migration answers, environment variables and template options. Never write a word list
  of your own. Where a person typed the value, an unrecognized word is an error listing
  `BOOLEAN_SPELLINGS`; an environment variable checks "unset or empty" first. Machine output (`gh`,
  `git`) and JavaScript truthiness in config expressions are not yes-or-no text and stay as they are.

## Results and Output

- **A result is returned, never printed; everything else is reported, never formatted.** An intent
  returns `IntentOutputs` built from payloads (`VariableSet`, `Table`, ...;
  `packages/sous-plugin-api/src/outputs.ts`; ADR 0022); while it runs it reports through the level and
  style methods (`BaseReporter`, `packages/sous-plugin-api/src/reporter.ts`; ADR 0021). No caller writes
  a glyph, pads a label, indents a line or joins lines with "\n". The CLI knows no domain: there are
  no per-intent views.
- **How each payload, style and result looks is decided once, in `TerminalReporter`**
  (`packages/sous-plugin-cli/src/terminal/render-entry.ts`): aligned label and value blocks with
  details muted, the responsive table renderer (`packages/sous-plugin-cli/src/views/table.ts`: per-column
  priorities, identifiers truncate, prose wraps, a non-TTY run never drops a column), one wrap
  (`wrapText`), the real `BULLET` character, and one palette (`packages/sous-plugin-cli/src/views/style.ts`):
  a warning is bright yellow with its sharpest words in orange; a note (an explanation that is
  neither warning nor error) is bright teal; an error is bright red and is always preceded by the
  literal `Error: `, so it stays findable with color off.
- **A result goes to stdout; everything else goes to stderr** (progress, warnings, errors, the
  banner, questions), at every level. Under `--json`, stdout holds only `outputs.toPlain()`. The
  user, 2026-10-30: "I'm fine following the convention that results go to stdout and everything
  else goes to stderr."
- **Prefer a list over a paragraph.** Facts belong in a key and value list with one short sentence
  after it, not in a sentence with the facts buried inside it.

## Files sous Writes

- **Machine-written config layers are `.jsonc`** with a header comment saying what the file
  holds and who writes it, edited by key so comments, key order and formatting survive
  (`managedHeader` and `ConfdManagedImpl` in `packages/sous-plugin-confd/src/managed.ts`). Users
  may edit them too. Where strict JSON makes a comment property unavoidable, the key is `//`.
- **Every directory sous creates for itself carries `README.md`, `AGENTS.md` and `CLAUDE.md`**
  (`createDirectories` in `packages/sous-plugin-host/src/directories.ts`, with `KNOWN_READMES` in
  `readmes.ts`); rendered output directories carry none of the three.

## Source for this Skill

This is a hand-maintained, sous-specific skill. Its source is
`.sous/skills/about-sous-cli-conventions/SKILL.tpl.md` in the sous repository; the copy under
`.claude/skills/` is compiled output and must not be edited directly.
