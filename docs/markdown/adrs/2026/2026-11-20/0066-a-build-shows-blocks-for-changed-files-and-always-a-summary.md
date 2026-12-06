---
summary: A build shows a block only for a file it wrote, removed or failed to write, always ends with a summary line before "Done.", and BaseReporter.shows(level) is public.
related: ["0021"]
issues: [230]
packages: ["sous-plugin-api", "sous-plugin-build", "sous-plugin-compiler"]
---

# ADR 0066: A build shows blocks for changed files and always a summary

The issue is [#230](https://github.com/sous-io/sous/issues/230), item 6, about the noise of a build's output.

## Context

A build printed a block for every unit, changed or not, so the files that changed were hard to find in the
output.

## Decision

The user's ruling on #230 item 6:

> "keep the output exactly the same, EXCEPT, only show blocks for changed files unless verbose/debug output is
> enabled. Also, _always_ show a summary of files written and changed."
>
>   -- **Luke Chavers** in an agent session (2026-11-20)

and:

> "let's report token counts even for unchanged files in verbose mode."
>
>   -- **Luke Chavers** in an agent session (2026-11-20)

1. A build reports a block only for a file it wrote, removed or could not write. A unit whose outputs are all
   unchanged is reported at the `debug` level, with token counts.
2. A build then reports one summary line counting the files, before "Done." The reporter has an
   `operationSummary(text)` style for it.
3. A build reports its Command Variables first, on standard error, instead of returning them after "Done."
4. `BaseReporter.shows(level)` was protected and is now public, and the `Reporting` mixin forwards it, so a
   plugin can skip work (such as counting tokens of an unchanged file) unless the level will be shown.

## Consequences

- The default output shows only what changed, and the summary line says how much of the project that was.
- Counting tokens for unchanged files costs time, so it happens only when the debug level is shown.
