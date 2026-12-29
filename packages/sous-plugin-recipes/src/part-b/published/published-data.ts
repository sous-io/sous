/**
 * `recipes.published`: the facts a recipe repository publishes, from one implementation that
 * `sous repo release` and every client reading a repository share.
 */

import type { Reporter } from "@sous-io/sous-plugin-api";
import type { IndexContentItem, IndexCopies, IndexFile, IndexReplacement, VariableDefinition } from "@sous-io/sous-plugin-formats/types";
import type { RefLocation, SousRef } from "@sous-io/sous-plugin-refs/types";
import type {
    DeclaredDependencies,
    DescribeVersionOptions,
    IndexReader,
    PublishedProblem,
    PublishedRecipe,
    PublishedRepo,
    ReadSnapshotOptions,
    RecipesPublished,
    RepositoryFiles,
    RepoSnapshot,
    SettledDependency,
    SettledRecommendation,
    SettleReplacementsInput,
    SettleResult,
    TreeReader,
    VariableDefinitionChange,
    VersionDescription,
} from "../../types.js";
import {
    declaredDependencies,
    dependencySiblingKeysOf,
    describeVersion,
    resolveRecommendations,
    settleReplacements,
    siblingKeysOf,
    siblingState,
} from "./describe.js";
import { needsSettling, readIndexThroughHost, settleDependencyLocations } from "./settle.js";
import { compareVariables } from "./changes.js";
import { describeContents } from "./contents.js";
import { describeCopies } from "./copies-of.js";
import { readRepoSnapshot } from "./snapshot.js";
import type { PublishedTools } from "./tools.js";
import { gitTreeReader, workingTreeReader } from "./tree-reader.js";

/** The `recipes.published` service, over the owners it works through. */
export class PublishedData implements RecipesPublished {
    constructor(private readonly tools: PublishedTools) {}

    workingTree(root: string): TreeReader {
        return workingTreeReader(root);
    }

    treeAt(root: string, ref: string): Promise<TreeReader> {
        return gitTreeReader(this.tools.git, root, ref);
    }

    readSnapshot(reader: TreeReader, options?: ReadSnapshotOptions): Promise<RepoSnapshot> {
        return readRepoSnapshot(this.tools, reader, options);
    }

    declaredDependencies(repo: PublishedRepo, recipe: PublishedRecipe, settled?: Map<string, SettledDependency>): DeclaredDependencies {
        return declaredDependencies(this.tools, recipe, repo, settled);
    }

    describeVersion(repo: PublishedRepo, recipe: PublishedRecipe, options: DescribeVersionOptions = {}): VersionDescription {
        const declared = options.declared ?? declaredDependencies(this.tools, recipe, repo, options.settled);

        const siblings = siblingState(repo, options.publishing);

        return describeVersion(recipe, declared, siblings, resolveRecommendations(this.tools, recipe, siblings, options.settled));
    }

    recommendations(repo: PublishedRepo, recipe: PublishedRecipe, options: DescribeVersionOptions = {}): SettledRecommendation[] {
        return resolveRecommendations(this.tools, recipe, siblingState(repo, options.publishing), options.settled);
    }

    siblingKeys(repo: PublishedRepo, key: string): string[] {
        return siblingKeysOf(this.tools, repo, key);
    }

    dependencySiblingKeys(repo: PublishedRepo, key: string): string[] {
        return dependencySiblingKeysOf(this.tools, repo, key);
    }

    settleReplacements(input: SettleReplacementsInput): { replacements: IndexReplacement[]; problems: PublishedProblem[] } {
        return settleReplacements(this.tools, input.key, input.written, input.live, input.where, input.settled);
    }

    needsSettling(readings: readonly SousRef[]): boolean {
        return needsSettling(readings);
    }

    settle(repo: PublishedRepo, readIndex?: IndexReader): Promise<SettleResult> {
        return settleDependencyLocations(this.tools, repo, readIndex);
    }

    readIndex(location: RefLocation, reporter?: Reporter): Promise<IndexFile> {
        return readIndexThroughHost(this.tools, location, reporter);
    }

    async contentsOf(reader: TreeReader, recipe: PublishedRecipe): Promise<IndexContentItem[] | undefined> {
        if (reader.objectIds === undefined) {
            return undefined;
        }

        return describeContents(this.tools.globs, recipe.manifest, await reader.objectIds(recipe.path));
    }

    copiesOf(files: RepositoryFiles, recipe: PublishedRecipe): Promise<IndexCopies | undefined> {
        return describeCopies(this.tools, files, recipe);
    }

    compareVariables(before: readonly VariableDefinition[], after: readonly VariableDefinition[]): VariableDefinitionChange[] {
        return compareVariables(before, after);
    }
}
