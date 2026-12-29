# @sous-io/sous-lib-repository-hosts

Code the repository host plugins (GitHub, GitLab, local) share: addresses, token lookup, reading a repository over HTTP or git, and driving `gh` or `glab`.

It is a library, not a plugin: import it directly, not through `ctx`. It adds no commands.

## Using it from another plugin

```ts
import { splitRepoUrl } from "@sous-io/sous-lib-repository-hosts";

const parts = splitRepoUrl("https://github.com/sous-io/the-pantry");
```

## Where things are

- `src/urls.ts`: repository addresses.
- `src/token-sources.ts`: finding a token.
- `src/http-strategy.ts`, `src/git-strategy.ts`: the two ways to read a repository's files.
- `src/recipe-tree.ts`: fetching a recipe's folder at a tag, and the files a recipe version copies from elsewhere in its repository (`fetchCopiedFiles`, or `copyWorkingTreeFiles` from a working tree), which files they are coming from the `recipes.copies` service's `listSources` on the host's context; each host exposes them as `fetchRecipeTree` and `fetchCopiedFiles`.
- `src/git-tags.ts`: listing a repository's tags and fetching what a reader asks for at them, for a repository that publishes through its tags alone; each host exposes it as the `tags` member of its `repository-host` entity.
- `src/cli.ts`: running `gh` and `glab`.
- `src/testing.ts`: stand-ins for tests, and `realGitRunner` and `gitRepository` for a test that clones a repository it builds in a temporary directory.

## Testing

```bash
pnpm --filter @sous-io/sous-lib-repository-hosts test
```
