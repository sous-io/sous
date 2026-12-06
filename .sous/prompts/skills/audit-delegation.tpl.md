## How to Run the Audit

The user's instruction for every audit:

> "Conduct this audit using up to 5 parallel, background, sub-agents for research. Optimize for parallelism, speed, and efficient token usage."
>
>   -- **Luke Chavers** in an agent session (2026-12-05)

> "we just want to avoid >5 opus agents because the cost could get out of hand"
>
>   -- **Luke Chavers** in an agent session (2026-12-05)

- Sub-agents never run a top-tier model (such as {{ topTierModel }}).
- Choose each sub-agent's tier by what its task needs:
  - A fast-tier agent (such as {{ fastTierModel }}) for checks with a clear answer: is this flag
    on that page, does this path still exist, is this issue already done, does this file match the
    format. Most of an audit's checks are like this, and the fast tier keeps the cost bounded.
  - A mid-tier agent (such as {{ midTierModel }}) for judgment: whether a design decision is
    recorded anywhere, whether two documents disagree and which one is right, whether text is
    history or a rule's source, or writing anything that will be committed.
  - A light-tier agent (such as {{ lightTierModel }}) for rote listing or reformatting, when a
    script cannot do it.
- At most 5 mid-tier agents run at once, plus at most 5 fast-tier agents at the same time.
- Split the work so no two agents read the same file or check the same thing. The main session
  merges their results, removes duplicates, and decides what each finding means.
- The cheapest model is code. Lists of commands, flags, config keys, pages, links and file sizes
  come from `pnpm features:list`, `grep`, `find` and short scripts run in the main session, never
  from an agent.
- Every sub-agent prompt is self-contained: it names the skills the agent MUST load, the exact
  files it owns, what to look for, and the shape of its report (one line per finding, with the
  file and line). Sub-agents never edit files unless the audit's outcome rule says to fix, and then
  only inside the files they own.
