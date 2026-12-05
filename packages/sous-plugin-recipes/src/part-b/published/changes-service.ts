/**
 * `recipes.changes`: what an update changes, for every report of one (the update plan, a pin a build
 * moves, the newer versions a build reports), from the indexes alone (ADR 0052). Nothing is read
 * upstream and no recipe is fetched: a version whose index entry records no contents says so.
 */

import type { ServiceContext } from "@sous-io/sous-plugin-api";
import type { IndexFile, Lockfile } from "@sous-io/sous-plugin-formats/types";
import type { LockDiff, RecipesChanges, VersionChangeRequest, VersionChanges } from "../../types.js";
import { versionChanges } from "./changes.js";

/** `recipes.changes`. */
export class ChangesService implements RecipesChanges {
    constructor(private readonly ctx: Pick<ServiceContext, "services">) {}

    between(request: VersionChangeRequest): VersionChanges {
        const lock = this.ctx.services.get("recipes.lock");
        const lockfile = request.lockfile ?? lock.read();
        const repo = request.repo ?? lockfile.recipes[request.key]?.repo ?? "";
        const index = request.index ?? this.cachedIndex(repo);
        const retired = lockfile.recipes[request.key] === undefined ? undefined : lock.retired(lockfile, [request.key])[0];

        return versionChanges({ key: request.key, repo, from: request.from, to: request.to, index, ...(retired === undefined ? {} : { retired }) });
    }

    ofDiff(diff: LockDiff, before: Lockfile, indexes?: ReadonlyMap<string, IndexFile>): VersionChanges[] {
        return diff.updated.flatMap((change) => {
            const repo = before.recipes[change.key]?.repo;

            if (change.from === undefined || change.to === undefined || repo === undefined) {
                return [];
            }

            const index = indexes?.get(repo);

            return [this.between({ key: change.key, from: change.from, to: change.to, repo, lockfile: before, ...(index === undefined ? {} : { index }) })];
        });
    }

    /** The cached copy of a repository's index, or `undefined` when there is none. */
    private cachedIndex(repo: string): IndexFile | undefined {
        try {
            return repo === "" ? undefined : this.ctx.services.get("recipes.index-cache").cached(repo)?.index;
        } catch {
            return undefined;
        }
    }
}
