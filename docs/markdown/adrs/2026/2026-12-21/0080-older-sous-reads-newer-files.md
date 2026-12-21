---
summary: Every file sous reads against a schema ignores what it does not know and keeps it on rewrite; each format has its own version; a file or recipe can require a Sous version and plugins, and an unmet requirement stops the command unless a skip flag is passed; sous reports ignored content only to whoever can fix the file.
supersedes: ["0001: one `formatVersion: 1` shared by every file", "0007: every other machine-written format stays strict", "0044: item 7, a warning for every unknown key in any recipe manifest", "0030: the consequence that an older sous refuses a lockfile with a key it does not know", "0035: the consequence that the lockfile format is strict", "0033: an unregistered content kind is a ConfigError in a subscriber's project"]
related: ["0079"]
issues: [359, 302, 336]
packages: ["sous-plugin-formats", "sous-plugin-api", "sous-plugin-recipes", "sous-plugin-config-files", "sous-plugin-authoring", "sous-plugin-cli", "sous-lib-core"]
laws: ["L6"]
---

# ADR 0080: An older sous reads what a newer one wrote, and stops when it cannot

The work was tracked in [gh-359](https://github.com/sous-io/sous/issues/359) ("Implement
Forward-Compatibility Improvements"),
[gh-302](https://github.com/sous-io/sous/issues/302) ("A project or a recipe can require a Sous
version, and an older Sous stops and says how to upgrade") and
[gh-336](https://github.com/sous-io/sous/issues/336) ("A build fails and names the install command
when a subscribed recipe's required plugin is missing or out of range"). How it works now is in
the docs page "Repository File Formats", section "Content sous does not know".

## Context

Sous read unknown content three ways: the recipe manifest dropped unknown keys with a warning, the
index kept them, and every other format refused them. One `formatVersion` covered every file, and
no file could say which Sous it needed. A feature that added a key therefore broke every subscriber
on an older sous, or had to be designed around that. The maintainer proposed one rule:

> "for every type of file that Sous can consume and parse, against a schema, I think Sous should
> ignore AND prune anything it does not recognize before processing, but it should not error."
>
>   -- **Luke Chavers** in an agent session (2026-12-19)

> "This will be discipline on the "new feature/schema change" side. When adding a new field, for
> example, the author must ensure that Sous will continue to behave properly, in older versions, if
> it drops the key."
>
>   -- **Luke Chavers** in an agent session (2026-12-19)

## Decision

1. **One rule for unknown content.** Every format leaves out a key it does not know, at any depth,
   and reads the rest. In lists and maps whose entries stand alone, an entry it cannot read is left
   out alone. Keys starting `x-` are left out and never reported. A contents group whose kind no
   plugin registers is left out of a subscriber's build with a warning, the same rule applied to
   what no plugin would act on.
2. **A version per format.** Each format carries its own `formatVersion`. An author raises it when
   leaving out the new content would make an older sous do the wrong thing; the older sous then
   refuses the file, unchanged, naming `sous upgrade`:

   > "If the author does not think that it will, then the schema version for that type of thing is
   > incremented and Sous will refuse it in the most graceful way possible, but with a warning
   > (usually) that tells the user a new version of Sous is necessary to use that file."
   >
   >   -- **Luke Chavers** in an agent session (2026-12-19)

   The rule for authors is in the doc-blocks of `formatObject` and `droppableList`.
3. **Keep on rewrite.** A file sous rewrites keeps what it left out while reading it. A lockfile,
   store entry marker or links map in a newer format version is never overwritten.
4. **Choosing a version.** The index publishes each version's `manifestFormatVersion` and
   `requires`. Sous takes the newest version it can use and says so. A pinned version it cannot use
   stops `sous build` and `sous update` instead of being skipped, and `sous update` never moves a
   pin down.
5. **Requirements.** A recipe manifest's `requires.sous` and the project config's `requires`
   (`sous`, `plugins`) take ranges with their plain npm meaning, as in `depends`. An unmet one stops
   the command, an exception to L6 recorded with its ruling in
   `docs/markdown/architecture/law-exceptions.md`:

   > "things probably won't go well for the user if they ignore this. We should stop them as part
   > of the "self-governance" philosophy."
   >
   >   -- **Luke Chavers** in an agent session (2026-12-21)

   `--skip-sous-version-checks` and `--skip-plugin-checks` (and their environment variables) get
   past them for one run, each with one fixed warning. The project's own `requires.sous` stops
   every command but `sous upgrade`, `sous doctor`, `--help` and `--version`.
6. **`sous migrate` stops too.** A project whose requirement the running sous does not meet was
   probably built by a newer one, whose migrations have probably run; an older sous's migration
   could change back a setting a newer migration changed.
7. **Sous speaks only when it matters.**

   > "we only say shit when it matters."
   >
   >   -- **Luke Chavers** in an agent session (2026-12-21)

   Ignored content in a file the user wrote in the project is a warning on every command that
   reads it. In a published file, or one sous writes, it is a debug line. There are no summary
   lines. An unknown top-level project config key is a warning; `sous config validate` and
   `sous repo release --check` fail on unknown keys, so a typo is still caught by the check.

## Rejected Alternatives

All of these were rejected by the maintainer during the design:

- **Skipping a pinned recipe this sous cannot use.** The command stops with numbered choices
  instead (decision 4).
- **A table or test of when each key was added, a `sous doctor` compatibility report, a
  machine-wide record of warnings already shown, a store folder or cache file per format version,
  a "written by" sous version in files, and summary lines counting what was ignored.**

## Consequences

- Sous 1.7.0 and earlier keep reading as they did: they refuse an unknown key outside the recipe
  manifest and the index, and ignore `requires.sous`.
- A misspelled key in a hand-written file no longer fails a command; it is a warning, and the
  checks fail on it.
- A key added to a format is safe for older versions only if dropping it removes the whole feature
  and nothing else; otherwise the format's version goes up.
