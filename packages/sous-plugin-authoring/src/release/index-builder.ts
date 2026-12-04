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
 * major as a sibling named with no range), how each was declared, and the variables it publishes.
 * Those are frozen with the entry. The consuming project's lockfile is the only lock (ADR 0023).
 */

import fs from "node:fs";
import path from "node:path";
import semver from "semver";
import type { DependencyKind, IndexDependency, IndexFile, IndexRecipe, IndexReplacement, IndexRetiredRecipe, IndexVersion } from "@sous-io/sous-plugin-formats/types";
import type { ReleaseProblem } from "../types.js";
import type { AuthoringTools } from "../tools.js";
import type { RepoGit } from "../shared/git.js";
import { describeError } from "../shared/problems.js";
import {
    declarationFor,
    foldDeclaration,
    isNamedRef,
    keyOf,
    locationOf,
    rangeOf,
    readingsOf,
    type CoveringEntry,
    type GatheredDeclaration,
} from "../shared/refs.js";
import { INDEX_FILE, toPosix, validateRepo, type RepoValidation, type ValidatedRecipe } from "../shared/repository.js";
import type { SettledDependency } from "./settle.js";
import { tagFor } from "@sous-io/sous-plugin-formats";
import type { RecipeTag } from "@sous-io/sous-plugin-formats/types";
import { groupTagsByKey, listRecipeTags } from "./tags.js";

/** A version ready to publish with no tag yet. */
export interface PendingRelease {
    readonly key: string;
    readonly path: string;
    readonly version: string;
    readonly tag: string;
    readonly hash: string;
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

    for (const [name, declaration] of Object.entries(validation.manifest.namespaces ?? {})) {
        namespaces[name] = declaration.description === undefined ? {} : { description: declaration.description };
    }

    const recipes: IndexFile["recipes"] = {};
    const publishing = options.publishing ?? {};
    const current = siblingState(validation, publishing);

    for (const recipe of validation.recipes) {
        if (!Object.hasOwn(namespaces, recipe.manifest.namespace)) {
            continue;
        }

        const key = recipe.key;
        const existingVersions = existing?.recipes[key]?.versions ?? {};
        const versions: Record<string, IndexVersion> = { ...existingVersions };
        const recipeTags = tagsByKey.get(key) ?? [];
        const manifestName = path.basename(recipe.manifestPath);

        // Rule 3: every tagged version belongs in the index, resolved against the repository as it
        // stood at the tag.
        for (const tag of recipeTags) {
            if (Object.hasOwn(versions, tag.version)) {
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
        const declared = declaredDependencies(tools, recipe, validation, options.settled);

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
            const sameFiles = tools.hash.equal(taggedHash, workingHash);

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

                // An entry with no dependencies at all was published before sous recorded them.
                if (sameFiles && published.dependencies !== undefined) {
                    problems.push(...checkRecordedDependencies(key, version, published.dependencies, declared));
                }

                if (sameFiles) {
                    problems.push(...checkRecordedLists(key, version, published, recipe));
                }
            }

            if (!sameFiles) {
                // A scoped release leaves unpublished changes in recipes it is not publishing.
                const publishingThis = options.publishing === undefined || Object.hasOwn(publishing, key);

                problems.push({
                    level: publishingThis ? "error" : "warning",
                    recipe: key,
                    where,
                    message: publishingThis
                        ? `version ${version} was already published as the tag '${tagName}', and the files in this folder ` +
                          `no longer match what that tag carries. A published version never changes: bump the version in ` +
                          `this manifest, or with 'sous repo release --bump patch'.`
                        : `version ${version} is published as the tag '${tagName}', and this folder has changed since. Those ` +
                          `changes are outside this release, so they stay unpublished; release '${key}' to publish them.`,
                });
            }
        } else {
            // No tag yet: one this run is about to cut, or one a release commit recorded and CI will tag.
            const published = existingVersions[version];

            if (options.publishing?.[key] === version || published !== undefined) {
                versions[version] = {
                    hash: workingHash,
                    tag: tagName,
                    prerelease: semver.prerelease(version) !== null,
                    releasedAt: published?.releasedAt ?? now.toISOString(),
                    ...describeVersion(recipe, declared, current),
                };
            }

            pending.push({ key, path: recipe.path, version, tag: tagName, hash: workingHash });
        }

        if (Object.keys(versions).length > 0) {
            const entry: IndexRecipe = { path: recipe.path, versions };

            if (recipe.manifest.description !== undefined) {
                entry.description = recipe.manifest.description;
            }

            recipes[key] = entry;
        }
    }

    const retiring = await retiredRecipes(tools, git, { validation, existing, tagsByKey, settled: options.settled });

    problems.push(...retiring.problems);

    const index: IndexFile = {
        formatVersion: 1,
        name: validation.manifest.name,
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

    return { index, text, stale, pending, problems, tags };
}

/** How a committed index differs from a regenerated one, in sentences an author can act on. */
export function describeIndexDrift(existing: IndexFile | undefined, rebuilt: IndexFile): string[] {
    if (existing === undefined) {
        return [`there is no ${INDEX_FILE} in this repository yet`];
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

        for (const version of Object.keys(recipe.versions)) {
            if (!Object.hasOwn(before.versions, version)) {
                lines.push(`version ${version} of '${key}' is missing from the index`);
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

type DeclaredLocation =
    | { readonly where: "remote"; readonly repo: string; readonly range: string }
    | {
          readonly where: "sibling";
          readonly range?: string;
          /** True when the manifest names this recipe itself, not only its namespace. */
          readonly named: boolean;
      };

type DeclaredDependency = DeclaredLocation & { readonly declared: string; readonly kind: DependencyKind };

interface DeclaredDependencies {
    /** Keyed `namespace/recipe`; a later declaration wins. */
    readonly byKey: Map<string, DeclaredDependency>;
    /** The namespaces of this repository the manifest declares whole. */
    readonly namespaces: Set<string>;
}

interface SiblingState {
    /** The version each recipe is released at: a sibling named with no range takes its major. */
    readonly settled: Map<string, string>;
}

/** The dependencies a manifest declares, a whole-namespace one expanded into its recipes. */
function declaredDependencies(
    tools: AuthoringTools,
    recipe: ValidatedRecipe,
    validation: RepoValidation,
    settled: Map<string, SettledDependency> = new Map(),
): DeclaredDependencies {
    const byKey = new Map<string, DeclaredLocation>();
    const namespaces = new Set<string>();
    const gathered = new Map<string, GatheredDeclaration>();
    const declared: ReadonlyArray<readonly [DependencyKind, string]> = [
        ...(recipe.manifest.depends ?? []).map((written) => ["depends", written] as const),
        ...(recipe.manifest.subscribes ?? []).map((written) => ["subscribes", written] as const),
    ];
    const cover = (key: string, entry: CoveringEntry): void => {
        gathered.set(key, foldDeclaration(gathered.get(key), entry));
    };
    const addSibling = (key: string, range: string | undefined, named: boolean): void => {
        const before = byKey.get(key);
        const namedBefore = before?.where === "sibling" && before.named;

        byKey.set(key, { where: "sibling", ...(range === undefined ? {} : { range }), named: named || namedBefore });
    };

    for (const [kind, written] of declared) {
        const answer = settled.get(written.trim());

        if (answer !== undefined) {
            for (const key of answer.keys) {
                byKey.set(key, { where: "remote", repo: answer.identity, range: answer.range ?? "*" });
                cover(key, { written, kind, named: answer.keys.length === 1 });
            }

            continue;
        }

        const readings = readingsOf(tools, written);
        const parsed = readings?.[0];

        // Several readings, or a browser path, are settled above or reported by settling.
        if (readings === undefined || readings.length !== 1 || parsed === undefined || !isNamedRef(parsed)) {
            continue;
        }

        const location = locationOf(tools, parsed);

        if (location !== undefined) {
            // A whole namespace elsewhere is read from that repository's own index by the consumer.
            if (parsed.kind === "recipe") {
                byKey.set(keyOf(tools, parsed), { where: "remote", repo: location.identity, range: rangeOf(tools, parsed) ?? "*" });
                cover(keyOf(tools, parsed), { written, kind, named: true });
            }

            continue;
        }

        if (parsed.kind === "recipe") {
            addSibling(keyOf(tools, parsed), rangeOf(tools, parsed), true);
            cover(keyOf(tools, parsed), { written, kind, named: true });
            continue;
        }

        namespaces.add(parsed.name);

        for (const entry of validation.recipes) {
            if (entry.manifest.namespace === parsed.name && entry.key !== recipe.key) {
                addSibling(entry.key, undefined, false);
                cover(entry.key, { written, kind, named: false });
            }
        }
    }

    const described = new Map<string, DeclaredDependency>();
    const source = { depends: recipe.manifest.depends ?? [], subscribes: recipe.manifest.subscribes ?? [] };
    // An entry settled from several readings is known only here; otherwise the owner says.
    const usesSettled = [...source.depends, ...source.subscribes].some((entry) => settled.has(entry.trim()));

    for (const [key, dependency] of byKey) {
        const fold = gathered.get(key)!;
        const how = (usesSettled ? undefined : declarationFor(tools, source, key, fold)) ?? fold;

        described.set(key, { ...dependency, declared: how.declared, kind: how.kind });
    }

    return { byKey: described, namespaces };
}

/**
 * What each recipe is released at for one resolution. A new version counts this run's versions; a
 * version rebuilt from its tag counts the manifests at that tag.
 */
function siblingState(validation: RepoValidation, publishing?: Record<string, string>): SiblingState {
    const settled = new Map<string, string>();

    for (const recipe of validation.recipes) {
        settled.set(recipe.key, publishing?.[recipe.key] ?? recipe.manifest.version);
    }

    return { settled };
}

/**
 * A recipe's declared dependencies as the ranges its entry publishes (ADR 0023). A sibling with no
 * range may take the same major as the version released alongside it (`^<that version>`); a declared
 * range is recorded as written; one in another repository records that repository and the range. No
 * exact version is recorded: the consuming project's lockfile is the only lock.
 */
function resolveIndexDependencies(declared: DeclaredDependencies, siblings: SiblingState): Record<string, IndexDependency> {
    const resolved: Record<string, IndexDependency> = {};

    for (const [key, dependency] of declared.byKey) {
        const how = { declared: dependency.declared, kind: dependency.kind };

        if (dependency.where === "remote") {
            resolved[key] = { repo: dependency.repo, range: dependency.range, ...how };
            continue;
        }

        resolved[key] = { range: dependency.range ?? siblingRange(siblings.settled.get(key)), ...how };
    }

    return resolved;
}

/** The range a sibling named with no range is recorded with: its major at release, else anything. */
function siblingRange(version: string | undefined): string {
    return version === undefined ? "*" : `^${version}`;
}

type VersionDescription = Pick<IndexVersion, "dependencies" | "depends" | "subscribes" | "variables">;

/** What a version records beyond its hash, tag and date; recorded even when empty. */
function describeVersion(recipe: ValidatedRecipe, declared: DeclaredDependencies, siblings: SiblingState): VersionDescription {
    return {
        dependencies: resolveIndexDependencies(declared, siblings),
        depends: (recipe.manifest.depends ?? []).map((written) => written.trim()),
        subscribes: (recipe.manifest.subscribes ?? []).map((written) => written.trim()),
        variables: recipe.manifest.variables ?? [],
    };
}

/** The lists the index records for a published version must still equal its manifest's. */
function checkRecordedLists(key: string, version: string, published: IndexVersion, recipe: ValidatedRecipe): ReleaseProblem[] {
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
    return git.withTree(tag.tag, ".", async (treeDir) => {
        let snapshot: RepoValidation | undefined;
        let tagged: ValidatedRecipe | undefined;
        let reason = `The repository manifest at that tag does not list '${key}'.`;

        try {
            snapshot = await validateRepo(tools, treeDir);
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

        const hash = await tools.hash.hashDirectory(path.join(treeDir, ...recipePath.split("/")));
        const summary = tagged?.manifest.description === undefined ? {} : { summary: tagged.manifest.description };

        if (snapshot !== undefined && tagged !== undefined) {
            const description = describeVersion(tagged, declaredDependencies(tools, tagged, snapshot, settled), siblingState(snapshot));

            return { hash, path: recipePath, ...summary, description, problems: [] };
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
    });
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

        const settled = settleReplacements(tools, key, declared[key]?.replacements ?? [], live, where, input.settled);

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

/**
 * The replacements `sous.repo.yaml` names for one retired recipe, each settled to one recipe: in
 * this repository (which must publish it) or in another one (named by a locator, and recorded with
 * that repository's identity). Nothing is read upstream for a locator that reads one way.
 */
function settleReplacements(
    tools: AuthoringTools,
    key: string,
    written: readonly string[],
    live: ReadonlySet<string>,
    where: string,
    settled: Map<string, SettledDependency> = new Map(),
): { replacements: IndexReplacement[]; problems: ReleaseProblem[] } {
    const replacements: IndexReplacement[] = [];
    const problems: ReleaseProblem[] = [];
    const refuse = (index: number, message: string): void => {
        problems.push({ level: "error", recipe: key, where: `${where}.replacements[${index}]`, message });
    };

    written.forEach((entry, index) => {
        const declared = entry.trim();
        const answer = settled.get(declared);

        if (answer !== undefined) {
            if (answer.keys.length !== 1) {
                refuse(index, `'${declared}' names ${answer.keys.length === 0 ? "no recipe" : "several recipes"}, and a replacement names exactly one recipe.`);
            } else {
                replacements.push({ key: answer.keys[0]!, repo: answer.identity, declared });
            }

            return;
        }

        const readings = readingsOf(tools, declared);

        if (readings === undefined || readings.length === 0) {
            refuse(index, `'${declared}' could not be read as a recipe ref. Write 'namespace/recipe', or a locator naming a recipe in another repository.`);

            return;
        }

        // Several readings were settled above, or settling reported why it could not.
        if (readings.length > 1) {
            return;
        }

        const reading = readings[0]!;

        if (reading.kind !== "recipe") {
            refuse(
                index,
                `'${declared}' names a ${reading.kind === "namespace" ? "namespace" : "repository"}, and a replacement names one recipe: ` +
                    `write 'namespace/recipe', or a locator naming a recipe in another repository.`,
            );

            return;
        }

        const replacement = keyOf(tools, reading);
        const location = locationOf(tools, reading);

        if (location !== undefined) {
            replacements.push({ key: replacement, repo: location.identity, declared });

            return;
        }

        if (replacement === key) {
            refuse(index, `'${declared}' names the retired recipe itself.`);
        } else if (!live.has(replacement)) {
            refuse(
                index,
                `'${declared}' names a recipe this repository does not publish. A replacement in this repository must be a ` +
                    `recipe listed under 'recipes'; one in another repository is written as a locator.`,
            );
        } else {
            replacements.push({ key: replacement, declared });
        }
    });

    return { replacements, problems };
}

/** The replacements of a retired recipe as one comparable string. */
function describeReplacements(replacements: IndexRetiredRecipe["replacements"]): string {
    return (replacements ?? []).map((entry) => `${entry.repo ?? ""} ${entry.key} ${entry.declared}`).join("\n");
}

function sameExceptStamp(tools: AuthoringTools, left: IndexFile, right: IndexFile): boolean {
    const strip = (index: IndexFile) => tools.indexFile.stringify({ ...index, generatedAt: "" });

    return strip(left) === strip(right);
}

function relativeTo(rootDir: string, target: string): string {
    return toPosix(path.relative(rootDir, target));
}
