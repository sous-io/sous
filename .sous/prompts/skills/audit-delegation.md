## How to Run the Audit

The user's instruction for every audit:

> "Conduct this audit using up to 5 parallel, background, sub-agents for research. Optimize for parallelism, speed, and efficient token usage."
>
>   -- **Luke Chavers** in an agent session (2026-12-05)

- Use at most 5 sub-agents, all in the background, started in one message.
- Split the work so no two agents read the same file or check the same thing. The main session
  merges their results, removes duplicates, and decides what each finding means.
- Sub-agents run the second model tier for research and judgment, and the third tier for rote
  listing, as the always-loaded "Sub-Agent Delegation" memory sets out.
- The cheapest model is code. Lists of commands, flags, config keys, pages, links and file sizes
  come from `pnpm features:list`, `grep`, `find` and short scripts run in the main session, never
  from an agent.
- Every sub-agent prompt is self-contained: it names the skills the agent MUST load, the exact
  files it owns, what to look for, and the shape of its report (one line per finding, with the
  file and line). Sub-agents never edit files unless the audit's outcome rule says to fix, and then
  only inside the files they own.
