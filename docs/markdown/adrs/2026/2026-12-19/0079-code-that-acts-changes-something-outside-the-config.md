---
summary: In law L8, "code that acts" means code that changes anything outside the config.
related: ["0032"]
issues: [359]
laws: ["L8"]
---

# ADR 0079: "Code that acts" is code that changes something outside the config

The question came up in the work on [gh-359](https://github.com/sous-io/sous/issues/359)
("Implement Forward-Compatibility Improvements"). The law is in
`docs/markdown/architecture/laws.md`.

## Context

L8 said "Code that acts reads the finished config, and never reads the declaration's source
itself", without saying what "code that acts" is. An agent designing a check of a project's
required Sous version read that check as code that acts, and asked for an exception to L8. The
maintainer asked:

> "Is this "code that acts" ?"
>
>   -- **Luke Chavers** in an agent session (2026-12-19)

It is not. A contributor that reads a value another contributor added to the config, and stops the
run when the value cannot be honored, changes nothing outside the config. It follows L8 as written
and needs no exception.

## Decision

L8 defines the phrase. Its sentences now read:

> "Other contributors respond to those values by adding more config. Code that acts (code that
> changes anything outside the config) reads the finished config, and never reads the
> declaration's source itself."
>
>   -- **Luke Chavers** in an agent session (2026-12-19)

## Consequences

- A check made while the config is being built (for example, a required Sous version that the
  running Sous does not meet) is not covered by the "reads the finished config" rule.
- Code that writes project files, the store or a remote repository is covered, and reads the
  finished config.
