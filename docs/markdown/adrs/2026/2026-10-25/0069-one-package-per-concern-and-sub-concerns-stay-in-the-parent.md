---
summary: Every concern keeps its own package even when it is small, and a sub-concern lives in its parent's package unless another package uses it on its own.
related: ["0014"]
packages: ["sous-lib-core", "sous-plugin-api"]
---

# ADR 0069: One package per concern, and sub-concerns stay in the parent's package

ADR 0014 decides that the code becomes a pnpm monorepo with one package per concern. This record keeps two
package rules the user accepted on 2026-10-25, while the owner of each concern was being decided. The package
list is `ls packages`.

## Context

Splitting sous into plugins produced some very small packages, and some concerns that are parts of another
(a sub-concern). Each raised the same question: merge it into a neighbour, or give it a package of its own.

## Decision

1. **Every package is kept, one per concern, even when it is small** (ruled by Luke, 2026-10-25). Size is never
   a reason to merge two concerns.
2. **A sub-concern lives in its parent's package, unless another package uses it on its own. Then it moves down
   to a package both can depend on.** (Accepted by Luke, 2026-10-25, as rule 4 of the rules for owners.)

## Consequences

- A small package is not a defect to tidy away.
- Code two packages share moves into a package both depend on (as `sous-lib-repository-hosts` holds what the
  repository-host plugins share), never into one of them for the other to import.
