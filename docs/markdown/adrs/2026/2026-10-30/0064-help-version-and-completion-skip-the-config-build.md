---
summary: Help, the version and shell completion run on the built-in plugins alone, without the config build, so they meet the 150 ms startup budget.
related: ["0016"]
packages: ["sous", "sous-lib-core", "sous-plugin-api", "sous-plugin-cli"]
---

# ADR 0064: Help, version and completion skip the config build

The agent made this decision while the user was away, as a guess for the user to review; the user has not
ruled on it.

## Context

The engine specification rules that `sous --help` and shell completion take under 150 ms:

> "`sous --help` and shell completion take under 150ms (ruled 2026-10-25)."
>
>   -- sous engine specification, section "Timing and Budgets"

Measured on the author's machine inside this repository, `sous --help` took about 470 ms, because the bin built
the whole config before it answered. These commands read only what the built-in plugins registered (the command
tree and the version), so the build was wasted work.

## Decision

1. A command that needs no config is answered from the built-in plugins alone. The bin loads them first and asks
   the front end whether the line needs the config. The CLI answers no for help, the version, and any intent
   that declares it runs without config. A line that does not parse needs the config, since a later plugin may
   add the command.
2. After every successful config build the bin records, in the sous home's cache, whether the project loads no
   plugin beyond the built-in ones. A config-free line takes the fast path only when that record holds for the
   project's current files; otherwise the config is built as before, with its over-budget report switched off so
   the report never prints above help, the version or completion.
3. The recipe store verifies a stored recipe's content hash only when a file's name, size or modification time
   differs from the last verified read, so a build reads no recipe file twice.

## Consequences

- A project that loads a plugin beyond the built-ins still builds the config for help, since that plugin may add
  commands.
- The record is keyed on files and the environment but not on files a config module imports, so an edit there is
  seen only after `sous build` records it again.
- A run writes its record in the sous home, never in the project.
