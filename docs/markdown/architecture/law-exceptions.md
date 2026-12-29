# Law Exceptions

An exception lets one part of sous break one law, because Luke has ruled that it may. A change it
covers does not break that law. The laws are in [docs/markdown/architecture/laws.md](laws.md).

Only Luke grants an exception. An agent never adds one on its own judgment: it records one only
after Luke rules, and quotes the ruling. Each entry names:

- the law (for example, L3)
- what the exception covers: files, a plugin, a command or a behavior, as narrowly as possible
- why the law does not hold there
- Luke's ruling, quoted, with an attribution line

When the covered code changes so that the exception is no longer needed, the entry is removed.

## Exceptions

### L6: an unmet Sous version or plugin requirement stops the command

- **Law:** L6, "Sous never forbids something a user or a plugin may want to do, unless a law
  requires it."
- **Covers:** a requirement the project or one of its recipes states, and that the running Sous or
  the installed plugins do not meet, stops the command instead of only reporting the problem: the
  project config's `requires.sous` (every command except `sous upgrade`, `sous doctor`,
  `sous --help` and `sous --version`), a recipe's `requires.sous`, and `requires.plugins` (`sous
  build`, `sous update` and `sous subscription add`).
- **Why the law does not hold there:** Sous is not the one forbidding anything. The requirement was
  written by whoever governs the project or the recipe, and Sous carries out their rule. The user
  can still get past it for one run: `--skip-sous-version-checks` skips every Sous version check,
  and `--skip-plugin-checks` skips every plugin requirement check, each with a warning.
- **Ruling:**

  > "Option 3. This is an obvious exception to the law. Sous is not the one blocking the user; the
  > user who put in the requirement is. This is self-governance."
  >
  >   -- **Luke Chavers** in an agent session (2026-11-04)

### L6: a copy's path that leaves the repository stops the command

- **Law:** L6, "Sous never forbids something a user or a plugin may want to do, unless a law
  requires it."
- **Covers:** a path a recipe manifest's `copies` list reaches that leaves the recipe's repository
  (through a `..` segment, or through a symbolic link whose real path is outside the repository)
  stops `sous repo release` and a build with an error naming the recipe and the path, instead of
  only reporting the problem.
- **Why the law does not hold there:** a recipe must build the same from a working copy as it does
  once installed, and an installed recipe can only hold files from its own repository. And a linked
  recipe written by someone else could otherwise read any file on the machine.
- **Ruling:** the option Luke was offered, and his answer in full:

  > "[O-1] Refused everywhere, with the exception to L6 recorded. Release and build both stop with
  > an error naming the recipe and the path."
  >
  >   -- the agent's option, in an agent session (2026-12-28)

  > "o1"
  >
  >   -- **Luke Chavers** in an agent session (2026-12-28)
