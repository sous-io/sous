/**
 * Reading and checking a recipe repository before a release or a submission does anything: every
 * folder the repository manifest lists exists and holds a recipe manifest, no two recipes share a
 * key, no namespace is described twice, no recipe publishes a symbolic link, every file a recipe's
 * copies bring in can be taken, and no two variable definitions quietly claim the same environment
 * variable.
 *
 * The files are read by `recipes.published` (`readSnapshot`), which a client reading a repository at a
 * tag shares; the checks a release adds are here. Nothing here touches the network, and only the
 * check of a recipe's copies runs git (`recipes.copies` lists the files git tracks).
 */

import fs from "node:fs";
import path from "node:path";
import semver from "semver";
import { ConfigError } from "@sous-io/sous-plugin-api";
import { copySourceOf, parseRecipeCopy, possibleContentKinds, RECOMMENDATION_REASON_MAX_LENGTH, recommendationsOf } from "@sous-io/sous-plugin-formats";
import type { FoundNamespaceFile, NamespaceSource, PublishableRecipeManifest } from "@sous-io/sous-plugin-recipes/types";
import type { PublishedDataLocation, RepoManifest, RepoManifestLocation } from "@sous-io/sous-plugin-formats/types";
import type { ReleaseProblem } from "../types.js";
import type { AuthoringTools } from "../tools.js";

/** The file name of a repository manifest, as messages name it. */
export const REPO_MANIFEST_FILE = "sous.repo.yaml";

/** The file name of a recipe manifest, as messages name it. */
export const RECIPE_MANIFEST_FILE = "sous.recipe.yaml";

/** The index file a repository keeps beside its manifest, unless the manifest names another. */
export const INDEX_FILE = "sous.index.json";

/** The file name of a namespace manifest, as messages name it. */
export const NAMESPACE_MANIFEST_FILE = "sous.namespace.yaml";

/** The version a recipe is first published at when its manifest names none. */
export const FIRST_VERSION = "1.0.0";

/**
 * Where a namespace came from when a release has to write it down before publishing, so the
 * published key can never change: the config's name, a `package.json`, the git remote or the
 * folder's name all change with the project around the recipe.
 */
export const NAMESPACE_SOURCES_TO_RECORD: readonly NamespaceSource[] = ["config-name", "package-json", "git-origin", "project-folder"];

/** Every name a manifest may have, in the order they are looked for. */
export const MANIFEST_EXTENSIONS = [".yaml", ".yml", ".json", ".jsonc"] as const;

/**
 * A recipe manifest a release can publish: it names its namespace and its version. The manifest
 * format leaves both optional; a release requires them. Owned by sous-plugin-recipes.
 */
export type { PublishableRecipeManifest };

/** One recipe folder that was found, read and checked. */
export interface ValidatedRecipe {
    /** The folder, relative to the repository root. */
    readonly path: string;
    /** The folder, absolute. */
    readonly dir: string;
    /** The recipe manifest inside it, absolute. */
    readonly manifestPath: string;
    /**
     * The manifest, with the namespace worked out for it and, when it names no version, the first
     * version (`FIRST_VERSION`) a release writes into it.
     */
    readonly manifest: PublishableRecipeManifest;
    /** `namespace/name`. */
    readonly key: string;
    /** The manifest exactly as it was parsed, `x-` keys included. */
    readonly raw: unknown;
    /** True when the manifest names no version, so a release writes `FIRST_VERSION` into it. */
    readonly versionMissing: boolean;
    /** Where its namespace came from. */
    readonly namespaceFrom: NamespaceSource;
}

/** Everything one pass over a repository found. */
export interface RepoValidation {
    readonly rootDir: string;
    readonly manifestPath: string;
    /** Where the repository manifest is: at the root, or in `.sous/`. */
    readonly location: RepoManifestLocation;
    readonly manifest: RepoManifest;
    /** The name the published data gives the repository: the manifest's, else the root folder's. */
    readonly name: string;
    /** Where the published data lives, by the manifest's `index` setting and what sits beside it. */
    readonly published: PublishedDataLocation;
    /** Every recipe that could be read, bytewise by key. */
    readonly recipes: ValidatedRecipe[];
    /** Every `sous.namespace.yaml` between a recipe and the root. */
    readonly namespaceFiles: FoundNamespaceFile[];
    /** Each namespace's description, from the repository manifest or a namespace file. */
    readonly namespaceDescriptions: ReadonlyMap<string, string>;
    /** Errors and warnings together. */
    readonly problems: ReleaseProblem[];
}

/**
 * Names an operating system, a shell or a well-known tool already owns. Claiming one is legal and
 * occasionally right (binding an existing `GITHUB_TOKEN`), so it is a warning, silenced by
 * `x-intentional: true` on the definition.
 */
export const WELL_KNOWN_ENV_NAMES: readonly string[] = ["PATH", "HOME", "USER", "SHELL", "GITHUB_TOKEN", "GITLAB_TOKEN", "NPM_TOKEN"];

/** Prefixes treated the same way. `SOUS_VAR_` is exempt: every name sous derives starts with it. */
export const WELL_KNOWN_ENV_PREFIXES: readonly string[] = ["AWS_", "SOUS_"];

/**
 * The first sous that drops a recipe manifest key it does not know, with a warning; an older one
 * refuses the whole manifest.
 */
export const MANIFEST_UNKNOWN_KEYS_DROPPED_SINCE = "1.2.0";

/** A recipe manifest feature an older sous cannot read, and what a release warns about it. */
export interface ManifestFeature {
    /** What the recipe does, after its key: "uses 'recommends'". */
    readonly uses: string;
    /** The first sous that reads it. */
    readonly since: string;
    /**
     * What a sous that drops the feature (from `MANIFEST_UNKNOWN_KEYS_DROPPED_SINCE` up to `since`)
     * does instead, ending a sentence that starts with that sous. Unset when `since` is
     * `MANIFEST_UNKNOWN_KEYS_DROPPED_SINCE`, since no sous drops it.
     */
    readonly whenDropped?: string;
    /** Where the recipe uses it, relative to its manifest; `undefined` when it does not. */
    where(manifest: PublishableRecipeManifest): string | undefined;
}

/** The first sous that reads a recipe manifest's `copies`. */
export const COPIES_SINCE = "1.8.0";

/** Every recipe manifest feature a release warns about, with the first sous that reads it. */
export const MANIFEST_FEATURES: readonly ManifestFeature[] = [
    {
        uses: "uses 'recommends'",
        since: "1.2.0",
        where: (manifest) => (manifest.recommends === undefined ? undefined : "recommends"),
    },
    {
        uses: "gives a variable a 'priority'",
        since: "1.4.0",
        whenDropped: "ignores 'priority' and asks this recipe's variables as that sous always has",
        where: (manifest) => {
            const index = (manifest.variables ?? []).findIndex((definition) => definition.priority !== undefined);

            return index === -1 ? undefined : `variables[${index}] ('${manifest.variables![index]!.name}') priority`;
        },
    },
    {
        uses: "gives a variable 'allowEmpty'",
        since: "1.5.0",
        whenDropped: "ignores 'allowEmpty' and accepts an empty answer for an optional variable, and never for a required one, as that sous always has",
        where: (manifest) => {
            const index = (manifest.variables ?? []).findIndex((definition) => definition.allowEmpty !== undefined);

            return index === -1 ? undefined : `variables[${index}] ('${manifest.variables![index]!.name}') allowEmpty`;
        },
    },
    {
        uses: "uses 'copies'",
        since: COPIES_SINCE,
        whenDropped: "drops 'copies' and builds this recipe without the files they bring in",
        where: (manifest) => ((manifest.copies ?? []).length === 0 ? undefined : "copies"),
    },
];

/**
 * The warning for a recipe that uses a manifest feature: which sous reads it, and what an older one
 * does with the recipe.
 *
 * ```ts
 * manifestFeatureWarning("core/user", recommends);
 * // -> "'core/user' uses 'recommends', which only sous 1.2.0 or later can read. A subscriber on an older sous cannot
 * //     read this recipe's manifest at all, so every subscriber needs sous 1.2.0 or later."
 * ```
 */
export function manifestFeatureWarning(key: string, feature: ManifestFeature): string {
    const unreadable = MANIFEST_UNKNOWN_KEYS_DROPPED_SINCE;

    if (feature.whenDropped === undefined) {
        return (
            `'${key}' ${feature.uses}, which only sous ${feature.since} or later can read. A subscriber on an ` +
            `older sous cannot read this recipe's manifest at all, so every subscriber needs sous ${feature.since} or later.`
        );
    }

    return (
        `'${key}' ${feature.uses}, which only sous ${feature.since} or later reads. A subscriber on a sous older than ${unreadable} ` +
        `cannot read this recipe's manifest at all, and one on sous ${unreadable} or later but older than ${feature.since} ${feature.whenDropped}.`
    );
}

/** One warning per recipe and manifest feature it uses that an older sous cannot read. */
export function checkManifestFeatures(rootDir: string, recipes: readonly ValidatedRecipe[]): ReleaseProblem[] {
    return recipes.flatMap((recipe) =>
        MANIFEST_FEATURES.flatMap((feature): ReleaseProblem[] => {
            const where = feature.where(recipe.manifest);

            return where === undefined
                ? []
                : [{ level: "warning", recipe: recipe.key, where: `${relative(rootDir, recipe.manifestPath)} ${where}`, message: manifestFeatureWarning(recipe.key, feature) }];
        }),
    );
}

/**
 * A warning for each recipe whose `requires.sous` is one exact version (`"1.9.0"`, `"=1.9.0"`): it
 * means that version alone, so every later Sous refuses the recipe. It is the author's choice, so
 * it never stops a release.
 *
 * ```ts
 * checkExactSousRequirement("/work/recipes", [lint]); // lint's manifest has `requires: { sous: "1.9.0" }`
 * // -> [{ level: "warning", recipe: "tooling/lint", where: "recipes/lint/sous.recipe.yaml requires.sous",
 * //       message: 'tooling/lint sets requires.sous to "1.9.0", which means exactly Sous 1.9.0, so every later version of Sous refuses it. ...' }]
 * ```
 */
export function checkExactSousRequirement(rootDir: string, recipes: readonly ValidatedRecipe[]): ReleaseProblem[] {
    return recipes.flatMap((recipe): ReleaseProblem[] => {
        // Read as written: the stored range may already be normalized.
        const requires = (recipe.raw as { requires?: { sous?: unknown } } | undefined)?.requires;
        const written = typeof requires === "object" && requires !== null ? requires.sous : undefined;
        const exact = typeof written === "string" ? semver.clean(written) : null;

        if (typeof written !== "string" || exact === null) {
            return [];
        }

        return [
            {
                level: "warning",
                recipe: recipe.key,
                where: `${relative(rootDir, recipe.manifestPath)} requires.sous`,
                message:
                    `${recipe.key} sets requires.sous to "${written}", which means exactly Sous ${exact}, so every later version of Sous refuses it. ` +
                    `Write ">=${exact}" instead to accept Sous ${exact} and every version after it.`,
            },
        ];
    });
}

/** The first sous that reads the `contents` a release records for each version (ADR 0052). */
export const INDEX_CONTENTS_SINCE = "1.6.0";

/**
 * The warning a release gives the first time it records `contents` in a repository's published
 * data: which sous reads it, and what an older one does instead. An older sous keeps the field and
 * ignores it, so nothing breaks for its subscribers.
 */
export function indexContentsWarning(label: string): string {
    return (
        `This release records in ${label} what each new version installs (its skills, memories and other files), which ` +
        `only sous ${INDEX_CONTENTS_SINCE} or later reads, to say which of them an update adds, changes or removes. A ` +
        `subscriber on an older sous ignores it and reads the rest of the published data as before.`
    );
}

/**
 * A character a terminal acts on rather than shows: the C0 controls except tab and line feed, DEL,
 * and the C1 controls. An ANSI escape sequence starts with one (ESC, or CSI).
 */
const CONTROL_CHARACTER = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/;

/** The extension key that silences the well-known name warning. */
export const INTENTIONAL_EXTENSION_KEY = "x-intentional";

/**
 * The repository root around a directory: the first directory at or above it holding a repository
 * manifest.
 *
 * @throws ConfigError when no directory above holds one.
 */
export function findRepoRoot(tools: AuthoringTools, startDir: string): string {
    const found = repoRootAround(tools, startDir);

    if (found !== undefined) {
        return found;
    }

    throw new ConfigError(
        `${path.resolve(startDir)} is not inside a sous recipe repository.\n` +
            `  A recipe repository has a '${REPO_MANIFEST_FILE}' file at its root, and sous looked in that ` +
            `directory and in every directory above it.\n` +
            `  Run the command from inside a repository, or create one with 'sous repo init'.`,
    );
}

/** The repository root around a directory, or `undefined`. */
export function repoRootAround(tools: AuthoringTools, startDir: string): string | undefined {
    let current = path.resolve(startDir);

    for (;;) {
        if (tools.manifests.find(current, "repo") !== undefined) {
            return current;
        }

        const parent = path.dirname(current);

        if (parent === current) {
            return undefined;
        }

        current = parent;
    }
}

/**
 * Reads and checks a whole recipe repository. The repository manifest itself must parse, since
 * there is nothing to report against without it; everything below it is collected into `problems`.
 * Reading is `recipes.published`'s (`readSnapshot`); the checks a release adds are here.
 */
export async function validateRepo(tools: AuthoringTools, rootDir: string): Promise<RepoValidation> {
    const configName = tools.configName();
    const snapshot = await tools.published.readSnapshot(tools.published.workingTree(rootDir), configName === undefined ? {} : { configName });
    const manifestPath = snapshot.manifestPath;
    const manifest = snapshot.manifest;
    const problems: ReleaseProblem[] = [...snapshot.problems];
    const recipes: ValidatedRecipe[] = [];

    for (const read of snapshot.recipes) {
        const versionMissing = read.manifest.version === undefined;
        const found: ValidatedRecipe = {
            path: read.path,
            dir: read.dir,
            manifestPath: read.manifestPath,
            key: read.key,
            raw: read.raw,
            manifest: { ...read.manifest, version: read.manifest.version ?? FIRST_VERSION },
            versionMissing,
            namespaceFrom: read.namespaceFrom,
        };

        problems.push(...checkSymlinks(found.path, found.dir));
        problems.push(...checkCopies(tools, snapshot.rootDir, found));
        recipes.push(found);
    }

    const described = describedNamespaces(rootDir, manifestPath, manifest, snapshot.namespaceFiles);

    problems.push(...described.problems);
    problems.push(...checkVariableEnvNames(tools, rootDir, recipes));
    problems.push(...checkContentKinds(tools, rootDir, recipes));
    problems.push(...checkManifestFeatures(rootDir, recipes));
    problems.push(...checkRecommendations(rootDir, recipes));
    problems.push(...checkExactSousRequirement(rootDir, recipes));

    return {
        rootDir: snapshot.rootDir,
        manifestPath,
        location: snapshot.location,
        manifest,
        name: manifest.name ?? repositoryNameOf(snapshot.rootDir),
        published: tools.repoLocation.publishedData(manifest, snapshot.location),
        recipes,
        namespaceFiles: snapshot.namespaceFiles,
        namespaceDescriptions: described.descriptions,
        problems,
    };
}

/**
 * The name a repository's published data gives it when its manifest names none: its root folder's
 * name, lowercase, with every run of other characters made one hyphen.
 *
 * ```ts
 * repositoryNameOf("/work/Team Recipes"); // "team-recipes"
 * ```
 */
export function repositoryNameOf(rootDir: string): string {
    const name = path
        .basename(path.resolve(rootDir))
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, "-")
        .replace(/^[^a-z0-9]+|-+$/g, "");

    return name === "" ? "recipes" : name;
}

/**
 * Every namespace description, from the repository manifest's `namespaces` and from each
 * `sous.namespace.yaml` that gives one. A namespace file describes the namespace its `name` gives,
 * or its folder's name. The same namespace described in two places is an error naming both, since
 * neither could be said to win.
 */
export function describedNamespaces(
    rootDir: string,
    manifestPath: string,
    manifest: RepoManifest,
    namespaceFiles: readonly FoundNamespaceFile[],
): { descriptions: Map<string, string>; problems: ReleaseProblem[] } {
    const descriptions = new Map<string, string>();
    const describedIn = new Map<string, string>();
    const problems: ReleaseProblem[] = [];
    const describe = (namespace: string, description: string | undefined, where: string) => {
        if (description === undefined) {
            return;
        }

        const earlier = describedIn.get(namespace);

        if (earlier !== undefined) {
            problems.push({
                level: "error",
                where,
                message:
                    `this describes the namespace '${namespace}', which ${earlier} describes too. Keep one description, ` +
                    `and remove the other.`,
            });

            return;
        }

        describedIn.set(namespace, where);
        descriptions.set(namespace, description);
    };

    for (const [name, declaration] of Object.entries(manifest.namespaces ?? {})) {
        describe(name, declaration.description, `${relative(rootDir, manifestPath)} namespaces.${name}`);
    }

    for (const file of namespaceFiles) {
        if (file.namespace !== undefined) {
            describe(file.namespace, file.manifest.description, relative(rootDir, file.file));
        }
    }

    return { descriptions, problems };
}

/**
 * Every content kind a manifest could publish (literal, or in any branch of an expression) that no
 * `content-kind` entity registers here. Only plugins built into sous are sure to be loaded in a
 * recipe repository, so the rule depends on whether anything could still provide the kind:
 *
 * - a recipe with no `requires.plugins`, no `subscribes` and no plugin of its own: an ERROR, since
 *   nothing could ever register the kind (a typo such as `claude-code-plugn`);
 * - otherwise a WARNING: a subscriber's build fails unless one of them provides it.
 */
export function checkContentKinds(tools: Pick<AuthoringTools, "entities">, rootDir: string, recipes: readonly ValidatedRecipe[]): ReleaseProblem[] {
    let known: Set<string>;

    try {
        known = new Set(tools.entities.list("content-kind").map((kind) => kind.id));
    } catch {
        // No plugin defines content kinds here (sous-plugin-recipes is not loaded): nothing to judge against.
        return [];
    }

    if (known.size === 0) {
        return [];
    }

    const problems: ReleaseProblem[] = [];

    for (const recipe of recipes) {
        const unknown = possibleContentKinds(recipe.manifest.contents ?? []).filter((kind) => !known.has(kind));

        if (unknown.length === 0) {
            continue;
        }

        const manifest = recipe.manifest;
        const providers = [
            ...Object.keys(manifest.requires?.plugins ?? {}).map((name) => `the plugin ${name} (requires.plugins)`),
            ...(manifest.subscribes ?? []).map((ref) => `a plugin shipped by ${ref} (subscribes)`),
            ...(manifest.plugin === undefined ? [] : ["the recipe's own plugin"]),
        ];

        for (const kind of unknown) {
            problems.push(
                providers.length === 0
                    ? {
                          level: "error",
                          recipe: recipe.key,
                          where: `${relative(rootDir, recipe.manifestPath)} contents`,
                          message:
                              `publishes content of the kind '${kind}', which no plugin registers, and nothing this recipe names could ` +
                              `register it: it has no requires.plugins, no subscribes and no plugin of its own. Check the spelling; ` +
                              `kinds registered here: ${[...known].sort().join(", ")}.`,
                      }
                    : {
                          level: "warning",
                          recipe: recipe.key,
                          where: `${relative(rootDir, recipe.manifestPath)} contents`,
                          message:
                              `publishes content of the kind '${kind}', which no plugin loaded here registers. A subscriber's build ` +
                              `fails unless one of these provides it: ${providers.join(", ")}.`,
                      },
            );
        }
    }

    return problems;
}

/** Why an environment variable name deserves a warning, or `undefined` for an ordinary one. */
export function wellKnownEnvReason(envName: string): string | undefined {
    if (WELL_KNOWN_ENV_NAMES.includes(envName)) {
        return `'${envName}' is a well-known name that the system or another tool already uses`;
    }

    if (envName.startsWith("SOUS_VAR_")) {
        return undefined;
    }

    for (const prefix of WELL_KNOWN_ENV_PREFIXES) {
        if (envName.startsWith(prefix)) {
            return `'${envName}' starts with '${prefix}', a prefix reserved by the system or by another tool`;
        }
    }

    return undefined;
}

/** A path relative to the repository root, with forward slashes. */
export function relative(rootDir: string, target: string): string {
    return path.relative(rootDir, target).split(path.sep).join("/");
}

/** A path with forward slashes, which is what git speaks. */
export function toPosix(value: string): string {
    return value.split(path.sep).join("/");
}

/**
 * The reasons in a recipe's `recommends` list, which a terminal shows as written: one too long or
 * holding control characters is warned about, and published as it is. The sous a subscriber needs
 * to read the list is `checkManifestFeatures`' warning.
 */
export function checkRecommendations(rootDir: string, recipes: readonly ValidatedRecipe[]): ReleaseProblem[] {
    const problems: ReleaseProblem[] = [];

    for (const recipe of recipes) {
        if (recipe.manifest.recommends === undefined) {
            continue;
        }

        const where = `${relative(rootDir, recipe.manifestPath)} recommends`;

        recommendationsOf(recipe.manifest).forEach((entry, index) => {
            if (entry.reason === undefined) {
                return;
            }

            const at = `${where}[${index}] ('${entry.ref}')`;
            const length = [...entry.reason].length;

            if (length > RECOMMENDATION_REASON_MAX_LENGTH) {
                problems.push({
                    level: "warning",
                    recipe: recipe.key,
                    where: at,
                    message:
                        `the reason is ${length} characters long, and sous shows only the first ${RECOMMENDATION_REASON_MAX_LENGTH}. ` +
                        `It is published as written; put the point in its first sentence, or shorten it.`,
                });
            }

            if (CONTROL_CHARACTER.test(entry.reason)) {
                problems.push({
                    level: "warning",
                    recipe: recipe.key,
                    where: at,
                    message:
                        `the reason holds control characters or terminal escape sequences, which sous removes before showing it. ` +
                        `It is published as written; remove them so subscribers see what you wrote.`,
                });
            }
        });
    }

    return problems;
}

interface EnvClaim {
    envName: string;
    variableName: string;
    where: string;
}

/**
 * Two definitions of the same variable may share an environment variable: that is how one answer
 * serves every recipe asking the same question. Two different variables sharing one is a collision.
 */
function checkVariableEnvNames(tools: AuthoringTools, rootDir: string, recipes: readonly ValidatedRecipe[]): ReleaseProblem[] {
    const problems: ReleaseProblem[] = [];
    const byEnvName = new Map<string, EnvClaim>();
    const byVariableName = new Map<string, EnvClaim>();

    for (const recipe of recipes) {
        (recipe.manifest.variables ?? []).forEach((definition, index) => {
            const envName = tools.names.bareName(definition);
            const where = `${relative(rootDir, recipe.manifestPath)} variables[${index}] ('${definition.name}')`;
            const claim: EnvClaim = { envName, variableName: definition.name, where };
            const byEnv = byEnvName.get(envName);

            if (byEnv !== undefined && byEnv.variableName !== definition.name) {
                problems.push({
                    level: "error",
                    recipe: recipe.key,
                    where,
                    message:
                        `claims the environment variable '${envName}', which ${byEnv.where} already claims for the ` +
                        `different variable '${byEnv.variableName}'. Two definitions cannot share one environment ` +
                        `variable; set 'env' explicitly on one of them.`,
                });
            } else if (byEnv === undefined) {
                byEnvName.set(envName, claim);
            }

            const byName = byVariableName.get(definition.name);

            if (byName !== undefined && byName.envName !== envName) {
                problems.push({
                    level: "warning",
                    recipe: recipe.key,
                    where,
                    message:
                        `binds to '${envName}', while ${byName.where} binds the same variable name to ` +
                        `'${byName.envName}'. One answer will not serve both; give them one 'env' value if they are ` +
                        `meant to be the same question.`,
                });
            } else if (byName === undefined) {
                byVariableName.set(definition.name, claim);
            }

            const reason = wellKnownEnvReason(envName);

            if (reason !== undefined && !isIntentional(recipe.raw, index)) {
                problems.push({
                    level: "warning",
                    recipe: recipe.key,
                    where,
                    message:
                        `${reason}. An answer written there is visible to every process this project starts. If that ` +
                        `is what you meant, set '${INTENTIONAL_EXTENSION_KEY}: true' on the definition to say so.`,
                });
            }
        });
    }

    return problems;
}

/** Whether the raw manifest marks the definition at `index` as an intentional claim. */
function isIntentional(raw: unknown, index: number): boolean {
    if (typeof raw !== "object" || raw === null) {
        return false;
    }

    const variables = (raw as Record<string, unknown>).variables;

    if (!Array.isArray(variables)) {
        return false;
    }

    const entry: unknown = variables[index];

    return typeof entry === "object" && entry !== null && (entry as Record<string, unknown>)[INTENTIONAL_EXTENSION_KEY] === true;
}

/**
 * Every reason a recipe's copies cannot be released, as an error naming the recipe and the path: a
 * copy its manifest format refuses (a `destination` that is not a plain folder inside the recipe,
 * for one), a pattern that climbs above the repository, and anything `recipes.copies` refuses when
 * it lists the files (a symbolic link among them, a real path that leaves the repository, a file
 * reached through a linked folder, a path `modifyPath` makes that is refused). The checks are the
 * owners'; each error they throw becomes a problem. A recipe without copies is not asked about.
 */
export function checkCopies(tools: Pick<AuthoringTools, "copies">, rootDir: string, recipe: ValidatedRecipe): ReleaseProblem[] {
    const copies = recipe.manifest.copies ?? [];

    if (copies.length === 0) {
        return [];
    }

    const where = `${relative(rootDir, recipe.manifestPath)} copies`;
    const recipePath = toPosix(recipe.path);
    const problem = (error: unknown, at: string): ReleaseProblem => ({ level: "error", recipe: recipe.key, where: at, message: describeCopyError(error) });
    const problems: ReleaseProblem[] = [];

    copies.forEach((copy, index) => {
        const label = `${recipe.key} copies[${index}]`;

        try {
            copySourceOf(parseRecipeCopy(copy, label), recipePath, label);
        } catch (error) {
            problems.push(problem(error, `${where}[${index}]`));
        }
    });

    if (problems.length > 0) {
        return problems;
    }

    try {
        tools.copies.list({ root: rootDir, recipePath, copies, recipe: recipe.key, tracked: true });
    } catch (error) {
        problems.push(problem(error, where));
    }

    return problems;
}

/** A thrown error's message with its details, as one problem message. */
function describeCopyError(error: unknown): string {
    if (!(error instanceof Error)) {
        return String(error);
    }

    return [error.message.trim(), ...(error instanceof ConfigError ? error.details : [])].join(" ");
}

/**
 * Every symbolic link inside a recipe folder, as an error. A version's hash covers the folder
 * itself, and sous neither hashes nor installs what a link points at, so the file would be missing
 * for everyone who installs the recipe.
 */
function checkSymlinks(recipePath: string, dir: string): ReleaseProblem[] {
    const problems: ReleaseProblem[] = [];

    const walk = (current: string, prefix: string): void => {
        let entries: fs.Dirent[];

        try {
            entries = fs.readdirSync(current, { withFileTypes: true });
        } catch {
            return;
        }

        for (const entry of entries) {
            if (entry.name === ".git") {
                continue;
            }

            const relativePath = prefix.length > 0 ? `${prefix}/${entry.name}` : entry.name;

            if (entry.isSymbolicLink()) {
                problems.push({
                    level: "error",
                    where: `${recipePath}/${relativePath}`,
                    message:
                        "this is a symbolic link, and a recipe may not publish one. A published version's content hash " +
                        "covers the recipe folder itself, so sous neither hashes nor installs what a link points at; the " +
                        "file would simply be missing for everyone who installs the recipe. Replace the link with the " +
                        "file itself.",
                });
                continue;
            }

            if (entry.isDirectory()) {
                walk(path.join(current, entry.name), relativePath);
            }
        }
    };

    walk(dir, "");

    return problems;
}
