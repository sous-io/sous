---
summary: One generated script sets up every new checkout, and Husky is dropped.
supersedes: ["0035: the parts that install git hooks through Husky"]
issues: [323]
---

# ADR 0047: One generated script sets up every new checkout, and Husky is dropped

The living answers are [`sous init hooks`](../commands.md#sous-init-hooks-directory) and specification
[S14](../architecture/specifications/S14-init-and-git-hooks.md) ("`sous init hooks`"). The work is
[#323](https://github.com/sous-io/sous/issues/323) ("Address New Workspace Population (once and for all)").

## Context

Sous's output is git-ignored, so a new checkout starts without the agent files. ADR 0035's hooks ran the
package manager's install through Husky, whose `prepare` script ran `sous build`. That reached a `git worktree
add` only once Husky had been installed in the clone, did not copy the gitignored files a worktree needs (the
machine's `.sous/.env.local`), did nothing for a worktree a tool created outside git's hooks, and could not run
in this repository, where `sous` is not on the PATH. Each IDE also needed its own "after a worktree is created"
script.

## Decision

Rulings by Luke in an agent session (2026-12-05), recorded in the task for #323:

> "Husky is dropped (`[O-1]`): hooks live in a tracked `.githooks/` folder and git is pointed at it
> with `core.hooksPath`; when a project already sets `core.hooksPath` (its own Husky, lefthook),
> sous writes into that folder instead. Projects already set up with Husky keep working; only
> `--overwrite` moves them, if asked."

- `sous init hooks` writes `scripts/init-new-worktree.mjs` once, generated for the project's package manager. It
  gets everything from git, copies the listed gitignored files from the main checkout into a linked worktree,
  installs and builds when needed, and is readable by a developer new to the project. The project owns it, and
  sous never changes it again.
- Hooks in a tracked `.githooks/` folder (`post-checkout`, `post-merge`, `post-rewrite`) only find Node and run
  the script; they never stop git. `core.hooksPath` points git at them, set by `sous init hooks` and by the
  script's first run, which a fresh clone's first install triggers through the package script.
- A Claude Code `SessionStart` hook, declared as an editor edit in a `conf.d` layer, runs the script in the
  background when the agent files are missing, and `~/worktrees` is added to `permissions.additionalDirectories`.
- `sous init --hooks` and `sous init --worktree-script` work on a project already set up; `--overwrite` replaces
  existing files, asking before each, and `--overwrite --yes` replaces all of them.
- The `sous doctor` hooks check reports only hooks that are off in this clone, and its fix only sets
  `core.hooksPath`.

## Superseded

From ADR 0035's decision, the sentence on `sous init hooks`: Husky added with `.husky/post-checkout` running the
install, and Husky with a guarded `sous build` in `prepare` or `postinstall`; the repository's own hook running
`sous build` without a `package.json`; `post-merge` and `post-rewrite` being offered rather than installed; and
`sous init` skipping its build when the install it ran built. From its consequences: Husky pointing git at
`.husky/` and silently turning off another hook manager.

## Consequences

- A new worktree, a branch checkout, a pull and a rebase each get what they need, and a fresh clone needs only
  its first install.
- A clone with no `package.json` has no install, so its one manual step is `git config core.hooksPath .githooks`;
  `sous doctor` reports it.
- Projects set up with Husky keep their hooks until they pass `--overwrite`.
- A project that uses another hook manager keeps it: sous writes into the folder it already points git at.
