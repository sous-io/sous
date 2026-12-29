/**
 * Regenerating a repository's `sous.index.json` from what it actually publishes. Three rules:
 *
 * 1. A published version never changes. An entry already in the index with a tag keeps the hash and
 *    dependencies it was published with; disagreement is an error, never written over.
 * 2. A version is published when a tag carries it, and every version the index records needs one —
 *    except the version a manifest declares right now, whose tag the release is about to cut on the
 *    very commit that carries this index.
 * 3. The tags are the backstop. A tagged version missing from the index is rebuilt from its tree, so
 *    deleting the index and regenerating it restores the same catalog.
 * 4. A recipe the repository no longer lists is retired, never dropped. Every version it published
 *    stays in the index under `retired`, with the replacements `sous.repo.yaml` names for it, so a
 *    project whose lockfile pins one still restores on a fresh machine.
 *
 * Each new version also records the range each dependency may take (the declared range, or the same
 * major as a sibling named with no range), how each was declared, its recommendations (settled the
 * same way, each with its reason, and never counted as dependencies) and the variables it publishes.
 * Those are frozen with the entry. The consuming project's lockfile is the only lock (ADR 0023).
 */

import fs from "node:fs";
import path from "node:path";
import semver from "semver";
import type { DependencyKind, IndexCopies, IndexDependency, IndexFile, IndexRecipe, IndexRecommendation, IndexRetiredRecipe, IndexVersion } from "@sous-io/sous-plugin-formats/types";
import type { DeclaredDependencies, DeclaredDependency, RepoSnapshot, SettledDependency, SettledRecommendation, SnapshotRecipe, TreeReader, VersionDescription } from "@sous-io/sous-plugin-recipes/types";
import type { ReleaseProblem } from "../types.js";
import type { AuthoringTools } from "../tools.js";
import type { RepoGit } from "../shared/git.js";
import { describeError } from "../shared/problems.js";
import { INDEX_FILE, indexContentsWarning, toPosix, type RepoValidation, type ValidatedRecipe } from "../shared/repository.js";
import { recommendationsOf, tagFor } from "@sous-io/sous-plugin-formats";
import type { RecipeTag } from "@sous-io/sous-plugin-formats/types";
import { groupTagsByKey, listRecipeTags } from "./tags.js";
import { hasCopies, taggedCopies, taggedCopiesHash, workingCopies, type RecipeWithCopies } from "../shared/copies.js";

/** A version ready to publish with no tag yet. */
export interface PendingRelease {
    readonly key: string;
    readonly path: string;
    readonly version: string;
    readonly tag: string;
    readonly hash: string;
    /** What the version records about its copies; absent for a recipe without copies. */
    readonly copies?: IndexCopies;
}

/** What one regeneration produced. */
export interface IndexBuildResult {
    readonly index: IndexFile;
    /** The index exactly as it would be written. */
    readonly text: string;
    /** True when the committed index differs from the regenerated one. */
    readonly stale: boolean;
    readonly pending: PendingRelease[];
    readonly problems: ReleaseProblem[];
    readonly tags: RecipeTag[];
}

/** What `buildIndex` needs. */
export interface BuildIndexOptions {
    readonly validation: RepoValidation;
    /** The committed index, when there is a readable one. */
    readonly existing?: IndexFile;
    /** Recorded as the generator. */
    readonly sousVersion: string;
    /** Default now. */
    readonly now?: Date;
    readonly tags?: RecipeTag[];
    /** The versions this run is about to publish, keyed `namespace/recipe`. Their tags do not exist yet. */
    readonly publishing?: Record<string, string>;
    /** The dependencies settled from several readings, keyed by the dependency as written. */
    readonly settled?: Map<string, SettledDependency>;
    /**
     * Only the version each manifest declares: tagged versions missing from `existing` are not
     * rebuilt, and no `retired` section is worked out. For a repository that publishes through its
     * tags alone, whose release writes no index.
     */
    readonly currentOnly?: boolean;
    /** What problems call the published data in `where` (default `sous.index.json`). */
    readonly label?: string;
}

/** The index file's path in a repository. */
export function indexFilePath(rootDir: string): string {
    return path.join(rootDir, INDEX_FILE);
}

/**
 * Reads and checks the committed index, or `undefined` when there is none. A file present but
 * unreadable throws; the caller decides whether to fail or regenerate.
 */
export function readIndexFile(tools: AuthoringTools, rootDir: string): IndexFile | undefined {
    const filePath = indexFilePath(rootDir);

    if (!fs.existsSync(filePath)) {
        return undefined;
    }

    return tools.indexFile.parse(JSON.parse(fs.readFileSync(filePath, "utf8")), filePath);
}

/** Regenerates a repository's index from its manifests and its tags. */
export async function buildIndex(tools: AuthoringTools, git: RepoGit, options: BuildIndexOptions): Promise<IndexBuildResult> {
    const { validation, existing, sousVersion } = options;
    const rootDir = validation.rootDir;
    const now = options.now ?? new Date();
    const tags = options.tags ?? (await listRecipeTags(git));
    const tagsByKey = groupTagsByKey(tags);
    const problems: ReleaseProblem[] = [];
    const pending: PendingRelease[] = [];
    const namespaces: IndexFile["namespaces"] = {};

    // Every namespace a recipe is in, every one the repository manifest lists, and every one described.
    const names = [...validation.recipes.map((recipe) => recipe.manifest.namespace), ...Object.keys(validation.manifest.namespaces ?? {}), ...validation.namespaceDescriptions.keys()];

    for (const name of [...new Set(names)].sort()) {
        const description = validation.namespaceDescriptions.get(name);

        namespaces[name] = description === undefined ? {} : { description };
    }

    const recipes: IndexFile["recipes"] = {};
    const publishing = options.publishing ?? {};

    for (const recipe of validation.recipes) {
        const key = recipe.key;
        const existingVersions = existing?.recipes[key]?.versions ?? {};
        const versions: Record<string, IndexVersion> = { ...existingVersions };
        const recipeTags = tagsByKey.get(key) ?? [];
        const manifestName = path.basename(recipe.manifestPath);

        // Rule 3: every tagged version belongs in the index, resolved against the repository as it
        // stood at the tag.
        for (const tag of recipeTags) {
            if (Object.hasOwn(versions, tag.version) || options.currentOnly === true) {
                continue;
            }

            const rebuilt = await rebuildTaggedVersion(tools, git, tag, key, recipe.path, options.settled);

            problems.push(...rebuilt.problems);
            versions[tag.version] = {
                hash: rebuilt.hash as IndexVersion["hash"],
                tag: tag.tag,
                prerelease: semver.prerelease(tag.version) !== null,
                ...(await releasedAtOf(git, tag.tag)),
                ...rebuilt.description,
            };
        }

        const version = recipe.manifest.version;
        const tagName = tagFor(recipe.manifest.namespace, recipe.manifest.name, version);
        const hasTag = recipeTags.some((entry) => entry.tag === tagName);
        const workingHash = await tools.hash.hashDirectory(recipe.dir);
        const where = relativeTo(rootDir, recipe.manifestPath);
        const declared = tools.published.declaredDependencies(validation, recipe, options.settled);

        // History with a missing tag is a published version nothing can fetch.
        for (const [known, published] of Object.entries(existingVersions)) {
            if (known === version || recipeTags.some((entry) => entry.version === known)) {
                continue;
            }

            problems.push({
                level: "error",
                recipe: key,
                where: `${INDEX_FILE} recipes['${key}'].versions['${known}']`,
                message:
                    `the index publishes version ${known}, but the tag '${published.tag}' does not exist in this ` +
                    `repository. A missing tag must never hide a published version; restore the tag, or remove the ` +
                    `version from the index.`,
            });
        }

        if (hasTag) {
            problems.push(...(await checkTaggedMetadata(tools, git, tagName, recipe.path, manifestName, version, where, key)));

            const taggedHash = await git.withTree(tagName, recipe.path, (dir) => tools.hash.hashDirectory(dir));
            const published = existingVersions[version];
            const sameFolder = tools.hash.equal(taggedHash, workingHash);
            // Only an unchanged folder holds the manifest the tag carries, so only then are the copies compared.
            const copies = sameFolder ? await compareTaggedCopies(tools, git, rootDir, tagName, recipe) : undefined;
            const sameFiles = sameFolder && (copies === undefined || copies.same);

            if (published !== undefined && !tools.hash.equal(published.hash, taggedHash)) {
                problems.push({
                    level: "error",
                    recipe: key,
                    where: `${INDEX_FILE} recipes['${key}'].versions['${version}']`,
                    message:
                        `the index records a different content hash from the one the tag '${tagName}' now carries. A ` +
                        `published version never changes, so either the tag was moved or the index was edited; restore ` +
                        `whichever is wrong before releasing again.`,
                });
            } else if (published !== undefined) {
                // Carried forward as it stands; only a missing release date is filled in.
                if (published.releasedAt === undefined) {
                    versions[version] = { ...published, ...(await releasedAtOf(git, tagName)) };
                }

                if (copies !== undefined && published.copies !== undefined && copies.tagged !== undefined && !tools.hash.equal(published.copies.hash, copies.tagged)) {
                    problems.push({
                        level: "error",
                        recipe: key,
                        where: `${INDEX_FILE} recipes['${key}'].versions['${version}'].copies`,
                        message:
                            `the index records a different hash for the files this version's copies bring in from the one the tag ` +
                            `'${tagName}' carries. A published version never changes, so either the tag was moved or the index was ` +
                            `edited; restore whichever is wrong before releasing again.`,
                    });
                } else if (copies !== undefined && copies.same && published.copies === undefined) {
                    // Released by a Sous that recorded no copies; the tag holds the files, so the entry regains them.
                    versions[version] = { ...versions[version]!, copies: copies.working };
                }

                // An entry with no dependencies at all was published before sous recorded them.
                if (sameFiles && published.dependencies !== undefined) {
                    problems.push(...checkRecordedDependencies(key, version, published.dependencies, declared));
                }

                if (sameFiles && published.recommends !== undefined) {
                    problems.push(...checkRecordedRecommendations(key, version, published.recommends, tools.published.recommendations(validation, recipe, { publishing, ...(options.settled === undefined ? {} : { settled: options.settled }) })));
                }

                if (sameFiles) {
                    problems.push(...checkRecordedLists(key, version, published, recipe, copies?.working));
                }
            }

            if (!sameFiles) {
                // A scoped release leaves unpublished changes in recipes it is not publishing.
                const publishingThis = options.publishing === undefined || Object.hasOwn(publishing, key);

                problems.push(changedSinceTag(key, version, tagName, where, publishingThis, sameFolder ? "copies" : "folder"));
            }
        } else {
            // No tag yet: one this run is about to cut, or one a release commit recorded and CI will tag.
            const published = existingVersions[version];
            let copies: IndexCopies | undefined;

            if (options.publishing?.[key] === version || published !== undefined) {
                // A version a release commit recorded keeps the contents it was recorded with, or none.
                const contents = published === undefined ? await tools.published.contentsOf(tools.published.workingTree(rootDir), recipe) : published.contents;

                // The tag is cut on the commit that carries this, so the copies are what the working tree holds, as the hash is.
                copies = await workingCopies(tools, rootDir, recipe);

                versions[version] = {
                    hash: workingHash,
                    tag: tagName,
                    prerelease: semver.prerelease(version) !== null,
                    releasedAt: published?.releasedAt ?? now.toISOString(),
                    ...tools.published.describeVersion(validation, recipe, { declared, publishing, ...(options.settled === undefined ? {} : { settled: options.settled }) }),
                    ...(contents === undefined ? {} : { contents }),
                    ...(copies === undefined ? {} : { copies }),
                };
            }

            pending.push({ key, path: recipe.path, version, tag: tagName, hash: workingHash, ...(copies === undefined ? {} : { copies }) });
        }

        if (Object.keys(versions).length > 0) {
            const entry: IndexRecipe = { path: recipe.path, versions };

            if (recipe.manifest.description !== undefined) {
                entry.description = recipe.manifest.description;
            }

            recipes[key] = entry;
        }
    }

    const retiring =
        options.currentOnly === true
            ? { retired: {}, problems: [] }
            : await retiredRecipes(tools, git, { validation, existing, tagsByKey, settled: options.settled });

    problems.push(...retiring.problems);

    const index: IndexFile = {
        formatVersion: 1,
        name: validation.name,
        generatedAt: now.toISOString(),
        generator: sousVersion,
        namespaces,
        recipes,
        ...(Object.keys(retiring.retired).length === 0 ? {} : { retired: retiring.retired }),
    };

    // The stamp changes every run, so it changes the file only when something else did too.
    if (existing !== undefined && sameExceptStamp(tools, existing, index)) {
        index.generatedAt = existing.generatedAt;
    }

    const text = tools.indexFile.stringify(index);
    const stale = existing === undefined || tools.indexFile.stringify(existing) !== text;

    const label = options.label ?? INDEX_FILE;

    // Said once per repository: the first time its published data records contents.
    if (options.currentOnly !== true && recordsContents(index) && (existing === undefined || !recordsContents(existing))) {
        problems.push({ level: "warning", where: label, message: indexContentsWarning(label) });
    }

    const labelled = problems.map((problem) => (problem.where.startsWith(INDEX_FILE) ? { ...problem, where: `${label}${problem.where.slice(INDEX_FILE.length)}` } : problem));

    return { index, text, stale, pending, problems: labelled, tags };
}

/**
 * How the committed published data differs from regenerated data, in sentences an author can act
 * on. `label` names where it lives (default `sous.index.json`).
 */
export function describeIndexDrift(existing: IndexFile | undefined, rebuilt: IndexFile, label: string = INDEX_FILE): string[] {
    if (existing === undefined) {
        return [`there is no published data in ${label} yet`];
    }

    const lines: string[] = [];

    if (existing.name !== rebuilt.name) {
        lines.push(`the index calls this repository '${existing.name}', and its manifest calls it '${rebuilt.name}'`);
    }

    if (existing.generator !== rebuilt.generator) {
        lines.push(`the index was generated by sous ${existing.generator}, and this is sous ${rebuilt.generator}`);
    }

    for (const name of Object.keys(rebuilt.namespaces)) {
        if (!Object.hasOwn(existing.namespaces, name)) {
            lines.push(`the namespace '${name}' is missing from the index`);
        }
    }

    for (const name of Object.keys(existing.namespaces)) {
        if (!Object.hasOwn(rebuilt.namespaces, name)) {
            lines.push(`the index still declares the namespace '${name}'`);
        }
    }

    for (const [key, recipe] of Object.entries(rebuilt.recipes)) {
        const before = existing.recipes[key];

        if (before === undefined) {
            lines.push(`the recipe '${key}' is missing from the index`);
            continue;
        }

        if (before.path !== recipe.path) {
            lines.push(`the recipe '${key}' is listed at '${before.path}' in the index and at '${recipe.path}' in the repository`);
        }

        if (before.description !== recipe.description) {
            lines.push(`the description of '${key}' has changed since the index was written`);
        }

        for (const [version, entry] of Object.entries(recipe.versions)) {
            if (!Object.hasOwn(before.versions, version)) {
                lines.push(`version ${version} of '${key}' is missing from the index`);
            } else if (entry.copies !== undefined && before.versions[version]!.copies === undefined) {
                lines.push(`version ${version} of '${key}' copies files from elsewhere in this repository, and the index does not record them yet`);
            }
        }
    }

    for (const [key, recipe] of Object.entries(existing.recipes)) {
        const after = rebuilt.recipes[key];

        if (after === undefined) {
            // A recipe the rebuilt index keeps as retired is reported with the retired ones.
            if (rebuilt.retired?.[key] === undefined) {
                lines.push(`the index still publishes '${key}', which this repository does not`);
            }

            continue;
        }

        for (const version of Object.keys(recipe.versions)) {
            if (!Object.hasOwn(after.versions, version)) {
                lines.push(`the index still publishes version ${version} of '${key}'`);
            }
        }
    }

    for (const [key, recipe] of Object.entries(rebuilt.retired ?? {})) {
        const before = existing.retired?.[key];

        if (before === undefined) {
            lines.push(`the recipe '${key}' is retired, and the index does not record it as retired yet`);
            continue;
        }

        if (describeReplacements(before.replacements) !== describeReplacements(recipe.replacements)) {
            lines.push(`the replacements of the retired recipe '${key}' have changed`);
        }

        for (const version of Object.keys(recipe.versions)) {
            if (!Object.hasOwn(before.versions, version)) {
                lines.push(`version ${version} of the retired recipe '${key}' is missing from the index`);
            }
        }
    }

    if (lines.length === 0) {
        lines.push("the index differs from what this repository describes");
    }

    return lines;
}

// --- Dependencies ---------------------------------------------------------------------------

// --- Recommendations ------------------------------------------------------------------------

/**
 * The settled recommendations of a published version must still match its manifest: the same
 * entries, each reaching the same key in the same repository with the same range. A sibling written
 * with no range was recorded as `^<its version then>`, so any such range is accepted for it. The
 * reasons are compared with the lists, in `checkRecordedLists`.
 */
function checkRecordedRecommendations(key: string, version: string, recorded: readonly IndexRecommendation[], resolved: readonly SettledRecommendation[]): ReleaseProblem[] {
    const differences: string[] = [];
    const describe = (entry: IndexRecommendation): string =>
        `'${entry.key}'${entry.range === undefined ? "" : ` at the range '${entry.range}'`}${entry.repo === undefined ? "" : ` from ${entry.repo}`}, through the entry '${entry.declared}'`;
    const unmatched = [...recorded];

    for (const fresh of resolved) {
        const at = unmatched.findIndex((entry) => entry.declared === fresh.entry.declared && entry.key === fresh.entry.key);
        const entry = at === -1 ? undefined : unmatched.splice(at, 1)[0];

        if (entry === undefined) {
            differences.push(`the manifest recommends ${describe(fresh.entry)}, and the index records nothing for it`);
            continue;
        }

        const sameRange = fresh.siblingDefault ? entry.range !== undefined && isSiblingRange(entry.range) : entry.range === fresh.entry.range;

        if (entry.repo !== fresh.entry.repo || !sameRange) {
            differences.push(`the index records ${describe(entry)}, and the manifest recommends ${describe(fresh.entry)}`);
        }
    }

    for (const entry of unmatched) {
        differences.push(`the index records ${describe(entry)}, and the manifest does not recommend it`);
    }

    if (differences.length === 0) {
        return [];
    }

    return [
        {
            level: "error",
            recipe: key,
            where: `${INDEX_FILE} recipes['${key}'].versions['${version}'].recommends`,
            message:
                `version ${version} of '${key}' is already published, and the recommendations the index records for it ` +
                `disagree with what its manifest recommends:\n` +
                differences.map((line) => `    - ${line}\n`).join("") +
                `  A published version never changes. If the index was edited, restore the entry. To publish different ` +
                `recommendations, bump the version in this manifest, or with 'sous repo release --bump patch'.`,
        },
    ];
}

/**
 * The lists the index records for a published version must still equal its manifest's: `depends`,
 * `subscribes`, `recommends`, and the patterns of its copies (`copies` is the working tree's, which
 * an unchanged folder makes the tag's).
 */
function checkRecordedLists(key: string, version: string, published: IndexVersion, recipe: ValidatedRecipe, copies?: IndexCopies): ReleaseProblem[] {
    const differences: string[] = [];

    for (const list of ["depends", "subscribes"] as const) {
        const recorded = published[list];

        if (recorded === undefined) {
            continue;
        }

        const declared = (recipe.manifest[list] ?? []).map((written) => written.trim());

        if (JSON.stringify(recorded) !== JSON.stringify(declared)) {
            differences.push(`'${list}': the index records [${recorded.join(", ")}], and the manifest declares [${declared.join(", ")}]`);
        }
    }

    if (published.recommends !== undefined) {
        // Each entry as written, its reason included: a published reason never changes either.
        const describe = (entry: { declared: string; reason?: string | undefined }): string =>
            entry.reason === undefined ? `'${entry.declared}'` : `'${entry.declared}' (reason: ${JSON.stringify(entry.reason)})`;
        // A browser URL settled to several recipes records one entry per recipe, under one entry as written.
        const recorded = published.recommends
            .map((entry) => ({ declared: entry.declared, ...(entry.reason === undefined ? {} : { reason: entry.reason }) }))
            .filter((entry, index, all) => index === 0 || JSON.stringify(entry) !== JSON.stringify(all[index - 1]));
        const declared = recommendationsOf(recipe.manifest).map((entry) => ({ declared: entry.ref, ...(entry.reason === undefined ? {} : { reason: entry.reason }) }));

        if (JSON.stringify(recorded) !== JSON.stringify(declared)) {
            differences.push(`'recommends': the index records [${recorded.map(describe).join(", ")}], and the manifest declares [${declared.map(describe).join(", ")}]`);
        }
    }

    if (published.copies !== undefined) {
        // Key by key, since an index read back from its file may hold a source's keys in another order.
        const describe = (sources: IndexCopies["sources"]): string =>
            sources.map((source) => JSON.stringify({ include: source.include, ...(source.exclude === undefined ? {} : { exclude: source.exclude }) })).join(", ");
        const declared = copies?.sources ?? [];

        if (describe(published.copies.sources) !== describe(declared)) {
            differences.push(`'copies': the index records the sources [${describe(published.copies.sources)}], and the manifest declares [${describe(declared)}]`);
        }
    }

    if (differences.length === 0) {
        return [];
    }

    return [
        {
            level: "error",
            recipe: key,
            where: `${INDEX_FILE} recipes['${key}'].versions['${version}']`,
            message:
                `version ${version} of '${key}' is already published, and the lists the index records for it disagree ` +
                `with its manifest:\n` +
                differences.map((line) => `    - ${line}\n`).join("") +
                `  A published version never changes. If the index was edited, restore the entry; to publish different ` +
                `lists, bump the version in this manifest, or with 'sous repo release --bump patch'.`,
        },
    ];
}

/**
 * The recorded dependencies of a published version must honour its manifest: every recipe named is
 * there, nothing undeclared is, a sibling sits inside its range, a remote one carries its repository
 * and range. They are frozen, so they are never compared with a fresh resolution.
 */
function checkRecordedDependencies(
    key: string,
    version: string,
    recorded: Record<string, IndexDependency> | undefined,
    declared: DeclaredDependencies,
): ReleaseProblem[] {
    const differences: string[] = [];
    const entries = recorded ?? {};

    for (const [name, dependency] of declared.byKey) {
        const entry = entries[name];

        if (entry === undefined) {
            if (dependency.where === "remote" || dependency.named) {
                differences.push(`'${name}': the manifest declares ${describeDeclared(dependency)}, and the index records nothing for it`);
            }

            continue;
        }

        if (!recordedSatisfies(entry, dependency)) {
            differences.push(`'${name}': the index records ${describeRecorded(entry)}, and the manifest declares ${describeDeclared(dependency)}`);
        }
    }

    for (const [name, entry] of Object.entries(entries)) {
        if (declared.byKey.has(name)) {
            continue;
        }

        // A recipe the declared namespace held at release time, and no longer does, is history.
        const namespace = name.slice(0, name.indexOf("/"));

        if (entry.repo === undefined && declared.namespaces.has(namespace)) {
            continue;
        }

        differences.push(`'${name}': the index records ${describeRecorded(entry)}, and the manifest does not declare it`);
    }

    if (differences.length === 0) {
        return [];
    }

    return [
        {
            level: "error",
            recipe: key,
            where: `${INDEX_FILE} recipes['${key}'].versions['${version}'].dependencies`,
            message:
                `version ${version} of '${key}' is already published, and the dependencies the index records for it ` +
                `disagree with what its manifest declares:\n` +
                differences.map((line) => `    - ${line}\n`).join("") +
                `  A published version never changes, so a release carries its dependencies forward exactly as they ` +
                `were published. If the index was edited, restore the entry. To publish different dependencies, bump the ` +
                `version in this manifest, or with 'sous repo release --bump patch'.`,
        },
    ];
}

function recordedSatisfies(entry: IndexDependency, dependency: DeclaredDependency): boolean {
    if (entry.declared !== undefined && entry.declared !== dependency.declared) {
        return false;
    }

    if (entry.kind !== undefined && entry.kind !== dependency.kind) {
        return false;
    }

    if (dependency.where === "remote") {
        return entry.repo === dependency.repo && entry.range === dependency.range && entry.version === undefined;
    }

    if (entry.repo !== undefined) {
        return false;
    }

    // An entry written before ADR 0023 records the exact version the release resolved.
    if (entry.version !== undefined) {
        return dependency.range === undefined || semver.satisfies(entry.version, dependency.range);
    }

    if (dependency.range === undefined) {
        return entry.range !== undefined && isSiblingRange(entry.range);
    }

    return entry.range === dependency.range;
}

/** Whether a range is one a release records for a sibling named with no range: `^<version>`, or `*`. */
function isSiblingRange(range: string): boolean {
    return range === "*" || (range.startsWith("^") && semver.valid(range.slice(1)) !== null);
}

/** `build dependency`, `co-subscription`. */
export function describeDependencyKind(kind: DependencyKind | undefined): string {
    if (kind === "depends") {
        return "build dependency";
    }

    return kind === "subscribes" ? "co-subscription" : "not recorded";
}

function describeRecorded(entry: IndexDependency): string {
    const what = entry.version !== undefined ? `version ${entry.version}` : `the range '${entry.range}'`;
    const from = entry.repo === undefined ? what : `${what} from ${entry.repo}`;

    return entry.declared === undefined || entry.kind === undefined
        ? from
        : `${from}, through the entry '${entry.declared}' as a ${describeDependencyKind(entry.kind)}`;
}

function describeDeclared(dependency: DeclaredDependency): string {
    const how = `, through the entry '${dependency.declared}' as a ${describeDependencyKind(dependency.kind)}`;

    if (dependency.where === "remote") {
        return `the range '${dependency.range}' from ${dependency.repo}${how}`;
    }

    return dependency.range === undefined ? `it with no range${how}` : `the range '${dependency.range}'${how}`;
}

// --- Tags --------------------------------------------------------------------------------------

interface RebuiltVersion {
    /** Missing only when the recipe's folder at the tag could not be found. */
    readonly hash?: string;
    /** The recipe's folder the version was rebuilt from. */
    readonly path?: string;
    /** The recipe's description at the tag. */
    readonly summary?: string;
    readonly description: VersionDescription;
    readonly problems: ReleaseProblem[];
}

/**
 * Rebuilds one tagged version from the repository as it stood at the tag. `knownPath` is the folder
 * the recipe is read from; without one (a retired recipe the index never recorded), the folder the
 * repository manifest at the tag lists for it.
 */
async function rebuildTaggedVersion(
    tools: AuthoringTools,
    git: RepoGit,
    tag: RecipeTag,
    key: string,
    knownPath: string | undefined,
    settled?: Map<string, SettledDependency>,
    section: "recipes" | "retired" = "recipes",
): Promise<RebuiltVersion> {
    let snapshot: RepoSnapshot | undefined;
    let tagged: SnapshotRecipe | undefined;
    let reader: TreeReader | undefined;
    let reason = `The repository manifest at that tag does not list '${key}'.`;

    // The manifests are read from the git object store; only the recipe's own folder is checked out, to hash it.
    try {
        const configName = tools.configName();

        reader = await tools.published.treeAt(git.rootDir, tag.tag);
        snapshot = await tools.published.readSnapshot(reader, configName === undefined ? {} : { configName });
        tagged = snapshot.recipes.find((entry) => entry.key === key);
    } catch (error) {
        reason = describeError(error);
    }

    const where = `${INDEX_FILE} ${section}['${key}'].versions['${tag.version}']`;
    const recipePath = knownPath ?? tagged?.path;

    if (recipePath === undefined) {
        return {
            description: {},
            problems: [
                {
                    level: "warning",
                    recipe: key,
                    where,
                    message: `version ${tag.version} is left out of the index, because sous could not find the recipe's folder at the tag '${tag.tag}'.\n  ${reason}`,
                },
            ],
        };
    }

    const hash = await git.withTree(tag.tag, recipePath, (dir) => tools.hash.hashDirectory(dir));
    const summary = tagged?.manifest.description === undefined ? {} : { summary: tagged.manifest.description };

    if (snapshot !== undefined && tagged !== undefined) {
        const contents = reader === undefined ? undefined : await tools.published.contentsOf(reader, tagged);
        const copies = await rebuildCopies(tools, git, tag, tagged, where);
        const description = {
            ...tools.published.describeVersion(snapshot, tagged, { ...(settled === undefined ? {} : { settled }) }),
            ...(contents === undefined ? {} : { contents }),
            ...(copies.copies === undefined ? {} : { copies: copies.copies }),
        };

        return { hash, path: recipePath, ...summary, description, problems: copies.problems };
    }

    return {
        hash,
        path: recipePath,
        description: {},
        problems: [
            {
                level: "warning",
                recipe: key,
                where,
                message:
                    `version ${tag.version} was rebuilt from the tag '${tag.tag}' without its dependencies, because sous ` +
                    `could not read the recipe at that tag.\n  ${reason}`,
            },
        ],
    };
}

/**
 * What a tagged version being rebuilt records about its copies, from a checkout of the tag; none
 * for a recipe without copies. Copied files that cannot be listed there leave the field out, with
 * a warning, so the rest of the version is still recorded.
 */
async function rebuildCopies(tools: AuthoringTools, git: RepoGit, tag: RecipeTag, tagged: RecipeWithCopies, where: string): Promise<{ copies?: IndexCopies; problems: ReleaseProblem[] }> {
    try {
        const copies = await taggedCopies(tools, git, tag.tag, tagged);

        return { ...(copies === undefined ? {} : { copies }), problems: [] };
    } catch (error) {
        return {
            problems: [
                {
                    level: "warning",
                    recipe: tagged.key,
                    where,
                    message:
                        `version ${tag.version} was rebuilt from the tag '${tag.tag}' without the files its copies bring in, because ` +
                        `sous could not list them at that tag, so a subscriber builds it without them.\n  ${describeError(error)}`,
                },
            ],
        };
    }
}

/** The copies of a tagged version compared with the working tree's; `undefined`, reading nothing, for a recipe without copies. */
interface ComparedCopies {
    /** What the working tree's copies record. */
    readonly working: IndexCopies;
    /** The copies hash the tag records; `undefined` when the recipe at the tag has none. */
    readonly tagged?: string;
    /** Whether the two agree. */
    readonly same: boolean;
}

async function compareTaggedCopies(tools: AuthoringTools, git: RepoGit, rootDir: string, tag: string, recipe: ValidatedRecipe): Promise<ComparedCopies | undefined> {
    if (!hasCopies(recipe)) {
        return undefined;
    }

    const working = (await workingCopies(tools, rootDir, recipe))!;
    const tagged = await taggedCopiesHash(tools, git, tag, recipe);

    return { working, ...(tagged === undefined ? {} : { tagged }), same: tagged !== undefined && tools.hash.equal(working.hash, tagged) };
}

/**
 * The problem for a published version whose files changed since its tag: an error when this run
 * publishes the recipe, a warning when a scoped release leaves it alone. `changed` says what
 * changed: the recipe's folder, or (its folder unchanged) a file its copies bring in.
 */
function changedSinceTag(key: string, version: string, tag: string, where: string, publishingThis: boolean, changed: "folder" | "copies"): ReleaseProblem {
    const level = publishingThis ? "error" : "warning";

    if (changed === "copies") {
        return {
            level,
            recipe: key,
            where,
            message: publishingThis
                ? `version ${version} was already published as the tag '${tag}', and a file its copies bring in from elsewhere in ` +
                  `this repository has changed since. A published version never changes: bump the version in this manifest, or ` +
                  `with 'sous repo release --bump patch'.`
                : `version ${version} is published as the tag '${tag}', and a file its copies bring in from elsewhere in this ` +
                  `repository has changed since. That change is outside this release, so it stays unpublished; release '${key}' ` +
                  `to publish it.`,
        };
    }

    return {
        level,
        recipe: key,
        where,
        message: publishingThis
            ? `version ${version} was already published as the tag '${tag}', and the files in this folder ` +
              `no longer match what that tag carries. A published version never changes: bump the version in ` +
              `this manifest, or with 'sous repo release --bump patch'.`
            : `version ${version} is published as the tag '${tag}', and this folder has changed since. Those ` +
              `changes are outside this release, so they stay unpublished; release '${key}' to publish them.`,
    };
}

async function releasedAtOf(git: RepoGit, tag: string): Promise<{ releasedAt?: string }> {
    const date = await git.commitDate(tag);

    return date === undefined ? {} : { releasedAt: date };
}

/** The manifest a tag carries must declare the version the tag names. */
async function checkTaggedMetadata(
    tools: AuthoringTools,
    git: RepoGit,
    tag: string,
    recipePath: string,
    manifestName: string,
    version: string,
    where: string,
    key: string,
): Promise<ReleaseProblem[]> {
    const file = `${recipePath}/${manifestName}`;
    const text = await git.readFileAt(tag, file);

    if (text === undefined) {
        return [
            {
                level: "error",
                recipe: key,
                where,
                message: `the tag '${tag}' does not carry a '${manifestName}' at '${recipePath}'. The tag and the recipe metadata must agree about what was published.`,
            },
        ];
    }

    let taggedVersion: string | undefined;

    try {
        taggedVersion = tools.recipeManifest.parse(tools.manifests.parseText(text, manifestName), `${tag}:${file}`).version;
    } catch (error) {
        return [
            {
                level: "warning",
                recipe: key,
                where,
                message: `the recipe manifest at the tag '${tag}' could not be read, so sous cannot confirm the tag and the metadata agree.\n  ${describeError(error)}`,
            },
        ];
    }

    if (taggedVersion !== version) {
        return [
            {
                level: "error",
                recipe: key,
                where,
                message:
                    `the tag '${tag}' carries a manifest declaring ${taggedVersion === undefined ? "no version" : `version ${taggedVersion}`}, not ${version}. Recipe metadata ` +
                    `is the source of truth for versions, so the tag is wrong; delete it and let 'sous repo release' cut it again.`,
            },
        ];
    }

    return [];
}

// --- Retired recipes ------------------------------------------------------------------------

/** What `retiredRecipes` needs. */
interface RetiredInput {
    readonly validation: RepoValidation;
    readonly existing?: IndexFile;
    readonly tagsByKey: Map<string, RecipeTag[]>;
    readonly settled?: Map<string, SettledDependency>;
}

/**
 * Every recipe this repository published once and no longer lists, with every version it
 * published: the ones the committed index records (under `retired`, or still under `recipes` when
 * it was retired since), and any other its tags carry, rebuilt from the tag. Each keeps the
 * replacements `sous.repo.yaml` names for it.
 */
async function retiredRecipes(tools: AuthoringTools, git: RepoGit, input: RetiredInput): Promise<{ retired: Record<string, IndexRetiredRecipe>; problems: ReleaseProblem[] }> {
    const { validation, existing, tagsByKey } = input;
    const declared = validation.manifest.retired ?? {};
    const manifestName = relativeTo(validation.rootDir, validation.manifestPath);
    const live = new Set(validation.recipes.map((recipe) => recipe.key));
    const problems: ReleaseProblem[] = [];
    const retired: Record<string, IndexRetiredRecipe> = {};
    const keys = new Set([...Object.keys(existing?.retired ?? {}), ...Object.keys(existing?.recipes ?? {}), ...tagsByKey.keys(), ...Object.keys(declared)]);

    for (const key of [...keys].sort()) {
        const where = `${manifestName} retired['${key}']`;

        if (live.has(key)) {
            if (Object.hasOwn(declared, key)) {
                problems.push({
                    level: "error",
                    recipe: key,
                    where,
                    message:
                        `'${key}' is listed as retired, and 'recipes' still lists its folder. A recipe is either published or ` +
                        `retired: remove its folder from 'recipes' to retire it, or remove this entry to keep publishing it.`,
                });
            }

            continue;
        }

        const before = existing?.retired?.[key] ?? existing?.recipes[key];
        const versions: Record<string, IndexVersion> = { ...(before?.versions ?? {}) };
        const tags = [...(tagsByKey.get(key) ?? [])].sort((left, right) => semver.compare(left.version, right.version));
        let recipePath = before?.path;
        let summary = before?.description;

        // Rule 3 holds for a retired recipe too: every tagged version belongs in the index.
        for (const tag of tags) {
            if (Object.hasOwn(versions, tag.version)) {
                continue;
            }

            const rebuilt = await rebuildTaggedVersion(tools, git, tag, key, before?.path, input.settled, "retired");

            problems.push(...rebuilt.problems);

            if (rebuilt.hash === undefined) {
                continue;
            }

            versions[tag.version] = {
                hash: rebuilt.hash as IndexVersion["hash"],
                tag: tag.tag,
                prerelease: semver.prerelease(tag.version) !== null,
                ...(await releasedAtOf(git, tag.tag)),
                ...rebuilt.description,
            };

            // With nothing recorded before, the newest tag says where the folder was and what it did.
            if (before === undefined) {
                recipePath = rebuilt.path;
                summary = rebuilt.summary;
            }
        }

        for (const [known, published] of Object.entries(versions)) {
            if (tags.some((tag) => tag.version === known)) {
                continue;
            }

            problems.push({
                level: "error",
                recipe: key,
                where: `${INDEX_FILE} retired['${key}'].versions['${known}']`,
                message:
                    `the index keeps version ${known} of the retired recipe '${key}', but the tag '${published.tag}' does not ` +
                    `exist in this repository. A project whose lockfile pins that version can no longer restore it; restore ` +
                    `the tag, or remove the version from the index.`,
            });
        }

        if (Object.keys(versions).length === 0 || recipePath === undefined) {
            if (Object.hasOwn(declared, key)) {
                problems.push({
                    level: "warning",
                    recipe: key,
                    where,
                    message: `'${key}' is listed as retired, and this repository never published it, so the index records nothing for it.`,
                });
            }

            continue;
        }

        const settled = tools.published.settleReplacements({ key, written: declared[key]?.replacements ?? [], live, where, ...(input.settled === undefined ? {} : { settled: input.settled }) });

        problems.push(...settled.problems);
        retired[key] = {
            path: recipePath,
            ...(summary === undefined ? {} : { description: summary }),
            ...(settled.replacements.length === 0 ? {} : { replacements: settled.replacements }),
            versions,
        };
    }

    return { retired, problems };
}

/** The replacements of a retired recipe as one comparable string. */
function describeReplacements(replacements: IndexRetiredRecipe["replacements"]): string {
    return (replacements ?? []).map((entry) => `${entry.repo ?? ""} ${entry.key} ${entry.declared}`).join("\n");
}

/** Whether any version of published data records what it installs. */
function recordsContents(index: IndexFile): boolean {
    return [...Object.values(index.recipes), ...Object.values(index.retired ?? {})].some((recipe) => Object.values(recipe.versions).some((version) => version.contents !== undefined));
}

function sameExceptStamp(tools: AuthoringTools, left: IndexFile, right: IndexFile): boolean {
    const strip = (index: IndexFile) => tools.indexFile.stringify({ ...index, generatedAt: "" });

    return strip(left) === strip(right);
}

function relativeTo(rootDir: string, target: string): string {
    return toPosix(path.relative(rootDir, target));
}
