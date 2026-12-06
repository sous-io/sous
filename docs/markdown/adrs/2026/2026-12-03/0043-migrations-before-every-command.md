---
summary: Every command runs the waiting migrations before itself.
supersedes: ["0030: points 3 and 4"]
issues: [207]
---

# ADR 0043: Every command runs the waiting migrations first

The living answer is [S11](../architecture/specifications/S11-migrations-and-doctor.md), "When they run", and
the [`sous migrate`](../commands.md#sous-migrate) entry in the command reference. The work is part of
[gh-207](https://github.com/sous-io/sous/issues/207) ("The sous repository publishes its own recipes, and any
project can easily be a recipe repository"), whose move of the recipes needs a migration every project runs.

## Context

ADR 0030 had `sous upgrade` and `sous doctor` run migrations, and every other command print one line saying
they were waiting. A project upgraded any other way (a teammate's install, a pull) kept working on files a
newer sous no longer reads the same way, until someone ran `sous doctor`.

## Decision

> "ok, every command runs migrations if they're pending. We resolve if it has any questions, first. If it has
> questions and there is no terminal, it fails with "Sous was upgraded without running migrations, please run
> 'sous migrate' or 'sous doctor', first". If it has no questions, it succeeds. If it has a terminal, it asks if
> they want to run migrations; if they refuse, it fails. If they provide --yes, it migrates, accepting
> defaults. If something doesnt have a default, it fails. If they add `--force`, it runs migrations, but if
> there is a problem, it skips the migration and runs the command."
>
>   -- **Luke Chavers** in an agent session (2026-12-03); `--force` renamed `--skip-failed-migrations` by his
>   choice

1. **Every command runs the pending migrations before itself**, once their questions are worked out. With a
   terminal it asks first, always; a no fails the command. Without one, a question left unanswered fails the
   command with the message above; with none left, they run.
2. **`--yes` (also `-y`, `--force`, `-f`) and `--skip-failed-migrations` exist on every command.** `--yes` takes
   each default, and a question with no default fails the command. `--skip-failed-migrations` skips a migration
   that fails or cannot be answered for that command only, and runs the command. The skipped migration is not
   recorded as run: the project stays recorded at the version before it, so the next command tries it, and every
   migration after it, again.
3. **`sous migrate` is the command that runs them on their own**; `sous migrations run`, its hidden earlier
   name, keeps working.

## Rejected

- The one-line notice of ADR 0030: it left the project on files the running sous may misread.
- Recording a migration skipped by `--skip-failed-migrations` as run, so it never runs again: a skip could then
  silently drop an important migration, such as one that rewrites every lockfile.

## Consequences

- A script that runs sous without a terminal on a project with a waiting question now fails until someone
  runs `sous migrate` (or passes `--yes`); before, it carried on with the notice.
- A skipped migration stays pending: a script that always passes `--skip-failed-migrations` keeps working, and
  keeps being warned, until the migration runs.
- Which commands run none first (the ones that run migrations themselves, and the ones that show something
  about sous rather than work on the project) is listed in S11; the agent chose it.
