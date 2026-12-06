# Laws

Laws are rules that every change to sous follows. A change either breaks a law or it does not;
there is no weighing. No agent breaks a law for any reason. If the work cannot go on without
breaking one, stop and ask Luke.

**Ranking:** laws, then goals ([docs/markdown/architecture/goals.md](goals.md)), then
specifications ([docs/markdown/architecture/specifications/README.md](specifications/README.md)),
then everything else (GitHub issues, ADRs, task files, notes outside `docs/markdown/architecture/`).
Where any of those disagrees with a law, the law wins and the other is wrong.

**Standing alone:** the files in `docs/markdown/architecture/` are the source of truth for how sous
is built. They never cite anything outside `docs/markdown/architecture/`; whatever they rely on is
copied in. Outside writings point here, never the other way.

**Exceptions:** an exception Luke has granted to a law is listed in
[docs/markdown/architecture/law-exceptions.md](law-exceptions.md). A change it covers does not
break that law. Read it only when checking whether something breaks a law.

**Changing a law:** a law changes only by an explicit ruling from Luke, recorded with its reason in
an ADR.


- **L1.** Every concern has exactly one owner. Code that needs a concern uses its owner, and never
  reimplements the concern or reaches into the owner's data. Owners collaborate freely, and a
  concern may be made of smaller concerns, each with its own owner.
- **L2.** Each concern has one implementation. No old code path survives the refactor.
- **L3.** Services never print, prompt or exit the process. They return data and results, and
  report progress or ask questions only through interfaces the command layer supplies; only the
  command layer presents anything to the user.
- **L4.** Anything sous lets a user do through an interactive prompt can also be done without one,
  through a flag or argument, so an agent running sous can do what the user wants.
- **L5.** Every core stage, and every call into a plugin (contributors, intents, listeners and
  service methods), is timed, and each has a budget.
- **L6.** Sous never forbids something a user or a plugin may want to do, unless a law requires it.
  Where a choice is risky, sous identifies the problem, reports it, and lets it happen.

  > "I'm not especially interested in policing, only in identifying problems and reporting them,
  > and in versatility."
  >
  >   -- **Luke Chavers** in an agent session (2026-10-28)
- **L7.** When two approaches serve the goals equally, choose the one that gives users and plugins
  more versatility.
- **L8.** Declarations as config. Anything that declares what sous should do or produce (a recipe
  manifest, and every file like it added later) is added to the config as values, by a
  contributor, during config building. Other contributors respond to those values by adding more
  config. Code that acts reads the finished config, and never reads the declaration's source
  itself. All new code and every refactor of existing code follows this law.

  > "I want us to implement a rule, or law, that all new code and all refactors of existing code
  > should follow this concept, unless it is definitely impractical (which should lead to
  > discussion)."
  >
  >   -- **Luke Chavers** in an agent session (2026-11-16)

  Where following it looks impractical, the opening rule of this file applies: stop and ask Luke.
- **L9.** The core recipes (`.sous/recipes/core/`) and the documentation (`docs/markdown/`)
  describe every feature sous has, as it is now. Every release of sous ships both in step with
  what it does: the core recipes tell agents in other projects everything they need to operate
  sous well, and the documentation tells people. In the core recipes, memories stay very light and
  skills stay light; the detail goes in a skill's reference files, which may hold any amount,
  nested to any depth. A change that adds, changes or removes a feature updates both in the same
  change.

  > "It is VITAL that those recipes maintain parity with Sous' actual features."
  >
  >   -- **Luke Chavers** in an agent session (2026-12-05)

  > "we should tweak L9 to say that the appropriate `/docs/markdown` documents have the same burden
  > of being kept up-to-date."
  >
  >   -- **Luke Chavers** in an agent session (2026-12-05)
- **L10.** The code is its own documentation. It is written to be read: plain names, small
  functions, and a doc-block on everything another module uses, so a reader can skip the body. An
  inline comment appears only where the code cannot say something itself, most often why. No
  document describes the internals again. Where the code is unclear, the fix is clearer code, never
  a description elsewhere.

  > "I don't think describing it all, again, externally, is a good approach for anything except
  > creating stale docs and/or tons of work for agents."
  >
  >   -- **Luke Chavers** in an agent session (2026-12-05)
