# Keeping the Docs Current

`docs/markdown/` answers one question: how does sous work right now? The rules below let an agent
write that correctly the first time, so no later audit has to tidy up. The `/audit-docs` skill
checks these same rules.

## What the Docs Hold

- **Everything users meet.** Every command, flag, config key and feature has a place. A change that
  adds, renames or removes one updates the docs in the same change.
- **Nothing stale.** A removed feature, a renamed flag or an old default is corrected where it appears.
- **No history.** No change logs, no "Changes" sections, no "previously" or "used to". History goes
  into a decision record (see [decision-records.md](decision-records.md)).
- **A line naming a current rule's source is not history.** "The user ruled this on 2026-12-05:
  <quote>" explains why a rule holds today, and it stays.

## Checking Coverage

Run `pnpm features:list`. It prints JSON listing every command with its flags and arguments, and
every config key. A command, flag or key that no page mentions is a gap; a page that mentions one
the list lacks is stale. Never keep your own list of features in a document; the code is the list.

## The Sidebar

`docs/markdown/_sidebar.md` lists the pages users read. Decision records (`adrs/`) and the
architecture pages (`architecture/`) are for people changing sous and are NEVER listed there.
A link to an ADR, anywhere, is the bare number ("ADR 0053"), never a path.

## Architecture Documents

`docs/markdown/architecture/` follows the same rules, plus its own "Standing alone" rule: its files
never cite anything outside that folder, and whatever they rely on is copied in. Read
`docs/markdown/architecture/laws.md` before changing one. A change to a law is recorded in a
decision record.

## Copy and Format

The copy rules and the formatting palette are in the skill's main file.
