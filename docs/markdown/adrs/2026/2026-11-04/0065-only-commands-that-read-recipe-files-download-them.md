---
summary: Only a command that reads recipe files downloads the ones the machine lacks; every other command uses what is already stored and stays silent about the rest.
related: ["0050", "0064"]
issues: [204]
packages: ["sous-plugin-api", "sous-plugin-recipes", "sous-plugin-build", "sous-plugin-cli"]
---

# ADR 0065: Only commands that read recipe files download them

The issue is [#204](https://github.com/sous-io/sous/issues/204), bug 3: a command that never reads a recipe
still tried to download recipe files, so it failed on a fresh clone without credentials.

## Context

Every config build downloaded the recipe files the machine lacked. Commands such as `repo list` and
`subscription list` do not read those files, yet they failed where the download could not happen.

## Decision

Decided by Luke in an agent session (2026-11-04, #204 bug 3):

1. Only commands that need recipe files download them: `build`, `launch`, `subscription add` and `update`,
   `vars ask` and `list`, `config get`, and commands a recipe's plugin adds. Every other command skips the
   download and says nothing about recipes.
2. An intent declares that it reads recipe files. The agent filled in the other intents that do, and the copies
   already in the store still count for the rest.
3. The front end reports what a line will run, and the config build keeps that for the run. When the front end
   cannot tell (a library caller, or a command a later plugin adds), the download happens.
4. When a command that skipped the download then runs an intent that needs the files (`subscription disable`
   runs `build`), the config is rebuilt first, with the downloads.

## Consequences

- A fresh clone without credentials can still run the commands that never read recipe files.
- The plan also carries whether the line asks for a dry run, so a contributor writes nothing while the config is
  built (ADR 0050).
