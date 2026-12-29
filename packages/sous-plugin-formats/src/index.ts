/**
 * sous-plugin-formats: One parser per on-disk format, reading manifests, where a repository's
 * manifest is, release tag names, and the recipe content hash.
 *
 * The contract other plugins code against is `./types.ts`.
 * Parsing is pure: a lockfile never gets an identity worked out here (`recipes.lock` does that after
 * parsing), and the only service `sous-plugin-formats` reads is `refs.resolver`, for the refs in a manifest.
 */

import { definePlugin, SousError, type PluginDefinition, type ServiceContext } from "@sous-io/sous-plugin-api";
import { createManifests } from "./manifests.js";
import { locateRepoManifest, publishedDataOf, REPO_MANIFEST_DIRECTORIES, repoManifestCandidates } from "./repo-location.js";
import { recipeTags } from "./tags.js";
import {
  createRecipeManifestFormat,
  indexFileFormat,
  linksMapFormat,
  lockfileFormat,
  namespaceManifestFormat,
  repoManifestFormat,
  storeEntryFormat,
  variableDefinitionFormat,
} from "./parsers.js";
import { recipeHash } from "./recipe-hash.js";
import { createIgnoredRecord, recording } from "./ignored.js";
import { reportIgnoredAfterCommand } from "./report-ignored.js";
import "@sous-io/sous-plugin-refs/types";
import "./types.js";
import packageJson from "../package.json" with { type: "json" };

/** The plugin's name. */
export const PLUGIN_NAME = "@sous-io/sous-plugin-formats";

/**
 * Checks a manifest ref with `refs.resolver`, read when first needed. While the config is being
 * built (a recipe fetched by a contributor), `refs.resolver` cannot be made yet, so the check is
 * skipped there; the refs are read through `refs.resolver` again when they are used.
 */
function manifestRefChecker(ctx: ServiceContext): (ref: string) => void {
    return (ref) => {
        let resolver;

        try {
            resolver = ctx.services.get("refs.resolver");
        } catch (error) {
            if (error instanceof SousError && error.message.includes("cannot be used while the config is being built")) {
                return;
            }

            throw error;
        }

        resolver.parse(ref, "manifest");
    };
}

/** The plugin. */
export const formatsPlugin: PluginDefinition = definePlugin({
    name: PLUGIN_NAME,
    version: packageJson.version,
    description: "One parser per on-disk format, reading manifests, and the recipe content hash.",
    dependsOn: {
        "@sous-io/sous-plugin-refs": `^${packageJson.version}`,
    },

    register(sous) {
        const once = { lifetime: "singleton" } as const;

        // Every parser the container hands out records what it leaves out in `formats.ignored`.
        sous.services.add("formats.ignored", () => createIgnoredRecord(), once);
        const ignoredOf = (ctx: ServiceContext) => () => ctx.services.get("formats.ignored");

        sous.services.add("formats.lockfile", (_config, ctx) => recording(lockfileFormat, ignoredOf(ctx)), once);
        sous.services.add("formats.repo-manifest", (_config, ctx) => recording(repoManifestFormat, ignoredOf(ctx)), once);
        sous.services.add("formats.namespace-manifest", (_config, ctx) => recording(namespaceManifestFormat, ignoredOf(ctx)), once);
        sous.services.add(
            "formats.repo-location",
            () => ({
                directories: REPO_MANIFEST_DIRECTORIES,
                candidates: () => repoManifestCandidates(),
                find: (root, isFile) => locateRepoManifest(root, isFile),
                publishedData: (manifest, location, exists) => publishedDataOf(manifest, location, exists),
            }),
            once,
        );
        sous.services.add("formats.tags", () => recipeTags, once);
        sous.services.add("formats.index-file", (_config, ctx) => recording(indexFileFormat, ignoredOf(ctx)), once);
        sous.services.add("formats.links-map", (_config, ctx) => recording(linksMapFormat, ignoredOf(ctx)), once);
        sous.services.add("formats.store-entry", (_config, ctx) => recording(storeEntryFormat, ignoredOf(ctx)), once);
        sous.services.add("formats.variable-definition", (_config, ctx) => recording(variableDefinitionFormat, ignoredOf(ctx)), once);
        sous.services.add("formats.recipe-hash", () => recipeHash, once);
        sous.services.add(
            "formats.recipe-manifest",
            (_config, ctx) => recording(createRecipeManifestFormat(manifestRefChecker(ctx)), ignoredOf(ctx)),
            once,
        );
        sous.services.add("formats.manifests", (_config, ctx) => createManifests({ checkRef: manifestRefChecker(ctx), ignored: ignoredOf(ctx) }), once);

        // Once a command finishes, what was left out is reported, by who can fix each file. Last,
        // so what the command's own listeners read is included.
        const report = reportIgnoredAfterCommand();

        sous.on("*.after", report, { priority: Number.MIN_SAFE_INTEGER });
        sous.on("*.error", report, { priority: Number.MIN_SAFE_INTEGER });
    },
});

export default formatsPlugin;

export { createManifests, findRecipeManifest, parseManifestText, readManifestFile } from "./manifests.js";
export { createIgnoredRecord, describeIgnored, describeIgnoredInFile, describeIgnoredPlace, inFile, recording } from "./ignored.js";
export { ignoredFixedBy, reportIgnored, reportIgnoredAfterCommand } from "./report-ignored.js";
export type { IgnoredFixedBy, ReportIgnoredOptions } from "./report-ignored.js";
export {
    exceedsRequirement,
    readRequirementRange,
    requirementRangeSchema,
    requirementsSchema,
    satisfiesRequirement,
    unmetRequirements,
} from "./formats/requirements.js";
export type { RunningSoftware } from "./formats/requirements.js";
export type { ManifestsDeps } from "./manifests.js";
export {
    createRecipeManifestFormat,
    indexFileFormat,
    linksMapFormat,
    lockfileFormat,
    namespaceManifestFormat,
    repoManifestFormat,
    storeEntryFormat,
    variableDefinitionFormat,
} from "./parsers.js";
export { locateRepoManifest, publishedDataOf, REPO_MANIFEST_DIRECTORIES, repoManifestCandidates } from "./repo-location.js";
export {
    formatCopiesHashTrailer,
    formatHashTrailer,
    parseCopiesHashTrailer,
    parseHashTrailer,
    parseRecipeTag,
    recipeTagKey,
    recipeTags,
    SOUS_COPIES_HASH_TRAILER,
    SOUS_HASH_TRAILER,
    tagFor,
    tagMessageWithHash,
    tagOfKey,
} from "./tags.js";
export { INDEX_FORMAT_VERSION } from "./formats/index-file.js";
export { LINKS_MAP_FORMAT_VERSION } from "./formats/links-map.js";
export { LOCKFILE_FORMAT_VERSION } from "./formats/lockfile.js";
export { NAMESPACE_MANIFEST_FORMAT_VERSION } from "./formats/namespace-manifest.js";
export { RECIPE_MANIFEST_FORMAT_VERSION } from "./formats/recipe-manifest.js";
export { STORE_ENTRY_FORMAT_VERSION } from "./formats/store-entry.js";
export {
    embeddedIndexOf,
    INDEX_EMBEDDED,
    REPO_MANIFEST_FORMAT_VERSION,
    INDEX_TAGS,
    REPO_MANIFEST_FIELD_ORDER,
    REPO_MANIFEST_GENERATED_MARKER,
    REPO_MANIFEST_HEADER,
    stringifyRepoManifest,
} from "./formats/repo-manifest.js";
export { hashDirectory, hashDirectorySync, hashesEqual, hashFiles, isContentHash, recipeHash } from "./recipe-hash.js";
export { compileModifyPath, copyGitPaths, copyLanding, copySourceMatches, copySourceOf, modifyPath, patternBase } from "./copy-paths.js";
export { mergeLinksMaps } from "./formats/links-map.js";
export { storeEntryKey } from "./formats/store-entry.js";
export {
    INDEX_CACHE_DIRNAME,
    INDEX_FILENAME,
    RECOMMENDATION_REASON_MAX_LENGTH,
    LINKS_FILENAME,
    LOCKFILE_FILENAME,
    MANIFEST_EXTENSIONS,
    NAMESPACE_MANIFEST_BASENAME,
    RECIPE_MANIFEST_BASENAME,
    REPO_MANIFEST_BASENAME,
    SOUS_DIRNAME,
    STORE_ENTRY_FILENAME,
    CONTENT_HASH_PATTERN,
    KEBAB_NAME_PATTERN,
    RECIPE_KEY_PATTERN,
    REF_KEY_PATTERN,
    REPO_IDENTITY_PATTERN,
    VARIABLE_NAME_PATTERN,
    ENV_VAR_NAME_PATTERN,
    stableJsonStringify,
    checkFormat,
    droppableList,
    droppableMap,
    formatObject,
    parseFormat,
    readFormat,
    relativePathProblem,
} from "./formats/common.js";
export type { FormatInfo, FormatRead } from "./formats/common.js";
export type { DependencyRefChecker, PossibleContentGroup } from "./formats/recipe-manifest.js";
export {
    branchValues,
    CONTENT_KINDS,
    COPY_RELATIVE_TO,
    isManifestExpression,
    parseRecipeContentGroup,
    parseRecipeCopy,
    possibleContentGroups,
    possibleContentKinds,
    readsEveryCopy,
    recommendationsOf,
} from "./formats/recipe-manifest.js";
export { VariablePriority } from "./types.js";
export type * from "./types.js";
