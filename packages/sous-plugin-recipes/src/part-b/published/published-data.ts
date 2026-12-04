/**
 * `recipes.published`: the facts a recipe repository publishes, from one implementation that
 * `sous repo release` and every client reading a repository share.
 */

import type { Reporter } from "@sous-io/sous-plugin-api";
import type { IndexFile, IndexReplacement } from "@sous-io/sous-plugin-formats/types";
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
    RepoSnapshot,
    SettledDependency,
    SettleReplacementsInput,
    SettleResult,
    TreeReader,
    VersionDescription,
} from "../../types.js";
import { declaredDependencies, describeVersion, settleReplacements, siblingKeysOf, siblingState } from "./describe.js";
import { needsSettling, readIndexThroughHost, settleDependencyLocations } from "./settle.js";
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

        return describeVersion(recipe, declared, siblingState(repo, options.publishing));
    }

    siblingKeys(repo: PublishedRepo, key: string): string[] {
        return siblingKeysOf(this.tools, repo, key);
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
}
