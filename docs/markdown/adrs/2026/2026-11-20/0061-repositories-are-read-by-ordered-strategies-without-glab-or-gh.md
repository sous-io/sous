---
summary: A repository is read by ordered strategies (HTTP with a token, HTTP without, git) using the GitLab API address and ordered token sources, the working choice is remembered, and glab and gh are never required to read.
related: ["0045"]
issues: [230, 212, 213]
packages: ["sous-plugin-gitlab", "sous-lib-repository-hosts", "sous-plugin-recipes"]
---

# ADR 0061: Repositories are read by ordered strategies, and `glab` and `gh` are never required

The work was tracked in [#230](https://github.com/sous-io/sous/issues/230) (Eleven deferred CLI bugs from #204,
#229 and e2e that each need a decision; items 7, 8 and 10),
[#212](https://github.com/sous-io/sous/issues/212) (Self-managed GitLab on a port or under a sub-path gets
correct clone and API URLs) and [#213](https://github.com/sous-io/sous/issues/213) (Recipes can be read and
downloaded on a token-only machine, behind a proxy, and without known_hosts).

## Context

An agent working in a project that subscribes to a private GitLab recipe repository reported two failures
against sous 0.2.33 (2026-10-12):

- The GitLab provider requested `-/raw/HEAD/sous.index.json`. With a valid token, sent either as
  `Authorization: Bearer` or as `PRIVATE-TOKEN`, GitLab answered `302` to its sign-in page. The same file
  requested through the API (`/api/v4/projects/<url-encoded path>/repository/files/<file>/raw?ref=HEAD`) with
  the bearer token answered `200`. The raw address does not accept a token.
- The provider took the token from `glab auth token`. glab 1.114.0 has no such subcommand: it prints the help
  for `glab auth` and exits `0`, so sous could take help text as the token.

Until both were fixed, every developer on that project ran a script that copied a fresh index into sous's
cache.

## Decision

1. **`glab` and `gh` are never required to read a repository.** They are required only to contribute and to
   submit. Normal `git` access works without a token, a token is used when one is found, and a chain of
   fallbacks does everything possible to make reading work.
2. **A repository is read by strategies tried in order:** HTTP with a token (when one is found), HTTP without a
   token (public repositories), then git, a shallow, sparse fetch of the one file with the user's own git
   credentials. Each repository host plugin registers its strategies, so a plugin can add one.
3. **GitLab is read through its API address**, with the whole project path encoded (a nested group's `/`
   becomes `%2F`), never through the raw address. The API address sends no ETag, so sous keeps
   `X-Gitlab-Content-Sha256` in the ETag's place and checks it with one `HEAD` request before downloading.
4. **Token sources are tried in order, and a missing source is skipped:** the environment (`GITLAB_TOKEN`,
   `GITHUB_TOKEN`), then `git credential fill`, then `glab` or `gh` when installed (for GitLab,
   `glab config get token --host <host>`). A command's output counts as a token only when the command exits
   `0` and prints exactly one non-empty line with no whitespace; this holds for every provider's token
   command, so help text is never taken as a token.
5. **A refused token (`401` or `403`) sends the next source's token to the same strategy.** When the read then
   succeeds, one warning per command names where the refused token came from and how to replace it.
6. **The token that read the index is handed to git for an HTTPS recipe download**, for that one clone and
   never in a URL; a token from `git credential fill` is not handed over, because git sends it itself. A clone
   that fails with the token is tried once more without it.
7. **Self-managed GitLab may use a port and a sub-path.** The HTTPS port stays in the HTTPS and API addresses;
   the SSH URL never carries it unless an SSH URL names one. A sub-path is settled by asking the server once
   and remembered per host, or taken as given from the GitLab plugin's `hosts` option.
8. **Sous remembers what worked,** per repository, in the user's own sous directory: the read strategy, and
   the clone URL a recipe download worked with. A remembered choice goes first for
   `store.strategyMemorySeconds` (seven days by default) from the moment it became first, however often it
   works in between; after that the chain's own order goes first again, so a better-ranked strategy that works
   again takes over. A read that fails drops the remembered strategy, and a download that fails every URL
   drops the remembered URL.
9. **A missing file is an answer, not a failure,** and does not drop the remembered strategy. A file is
   missing when git or a working tree found no such file, or a strategy answered `404` and none failed to
   connect or was refused, since a `404` alone may also mean a private repository.
10. **When every strategy fails, one error lists each attempt and why it failed,** then names the fixes
    (set a token, or set up git access to the host).

## Consequences

- A private GitLab repository is readable with a token alone, with git credentials alone, or with neither when
  it is public; no copy of the index needs to be placed by hand.
- A machine with no `glab` or `gh` can read and subscribe; only contributing and submitting need them.
- A recipe download that must use a token needs the token found by the read, so the order of token sources
  decides which credential git is given.
