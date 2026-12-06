---
summary: Every front end (the CLI, the MCP server, a web GUI) can do anything any other front end can, because they all submit the same intents.
related: ["0014", "0016"]
packages: ["sous-plugin-cli", "sous-plugin-mcp"]
---

# ADR 0075: Every front end can do everything another can

ADR 0016 makes front ends plugins that submit intents. This record keeps Luke's ruling on what each front end may
do.

## Context

The CLI, the MCP server and a planned web GUI each reach sous's operations. A front end could have been given
only the operations that suit it, for example an MCP server without the commands meant for people.

## Decision

Every front end can do anything any other front end can, because they all submit the same intents.

> "ideally that web gui we'll be building will allow the user to do anything that they could do
> via the CLI or an AGENT could do from mcp, and more.. so, yes, we want versatility...
> always...."
>
>   -- **Luke Chavers** in an agent session (2026-10-28)

## Consequences

- An operation is never written for one front end; a new intent reaches every front end at once.
- A front end may add more (a web GUI's live previews), but never has less.
