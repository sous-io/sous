# @sous-io/sous-plugin-formats

Reads and writes sous's own files (lockfile, recipe, repository and namespace manifests, index files), finds a repository's manifest and published data, formats and parses release tags and their `Sous-Hash` line, and computes a recipe's content hash.

It adds no commands.

## Using it from another plugin

```ts
import type {} from "@sous-io/sous-plugin-formats/types";

const manifests = ctx.services.get("formats.manifests");
const { manifest } = await manifests.requireRecipe("./my-recipe");
```

## Where things are

- `src/parsers.ts`: one parser per file format.
- `src/manifests.ts`: finding and reading manifests.
- `src/repo-location.ts`: where a repository's manifest is (the root, then `.sous/`), every path a client tries for it in order (`candidates()`), and where its published data is.
- `src/tags.ts`: release tag names and the `Sous-Hash` line of a tag message.
- `src/recipe-hash.ts`: the content hash.
- `src/formats/`: the format definitions.

## Testing

```bash
pnpm --filter @sous-io/sous-plugin-formats test
```
