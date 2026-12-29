# @sous-io/sous-plugin-formats

Reads and writes sous's own files (lockfile, recipe, repository and namespace manifests, index files), finds a repository's manifest and published data, formats and parses release tags and their `Sous-Hash` and `Sous-Copies-Hash` lines, computes a recipe's content hash, and holds the path rule of a recipe's `copies`.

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
- `src/repo-location.ts`: where a repository's manifest is (the root, then `.sous/`), every path a client tries for it in order (`candidates()`), and where its published data is (`publishedDataOf`).
- `src/formats/common.ts`: how every format reads: the format version check, unknown keys dropped (`formatObject`), entries left out one at a time (`droppableList`, `droppableMap`), and what was left out put back on a rewrite (`restoreIgnored`). Its doc-blocks hold the rule for changing a schema.
- `src/formats/requirements.ts`: the `requires` block and what of it is unmet.
- `src/ignored.ts`: `formats.ignored`, the record of what the parsers left out, for another plugin to report.
- `src/formats/repo-manifest.ts`: the repository manifest, and `stringifyRepoManifest`, which writes one whole: a header line, the hand-edited fields in a fixed order, every other key, then a marker line and the `published:` block.
- `src/tags.ts`: release tag names and the `Sous-Hash` and `Sous-Copies-Hash` lines of a tag message.
- `src/recipe-hash.ts`: the content hash, of a folder (`hashDirectory`) or of a list of files (`hashFiles`).
- `src/copy-paths.ts`: the path rule of a manifest's `copies`: a copy's repository patterns (`copySourceOf`), `modifyPath`, and where each copied file lands (`copyLanding`).
- `src/formats/`: the format definitions.

## Testing

`test/support/forward-compat.ts` holds the checks a schema change uses: `expectOlderOutcome` (the file without the new content gives the older behavior) and `expectIgnoredSurviveRewrite`.

```bash
pnpm --filter @sous-io/sous-plugin-formats test
```
