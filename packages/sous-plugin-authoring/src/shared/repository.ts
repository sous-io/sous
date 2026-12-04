/**
 * Reading and checking a recipe repository before a release or a submission does anything: every
 * folder the repository manifest lists exists and holds a recipe manifest, every recipe belongs to a
 * declared namespace, no two recipes share a key, no recipe publishes a symbolic link, and no two
 * variable definitions quietly claim the same environment variable.
 *
 * The files are read by `recipes.published` (`readSnapshot`), which a client reading a repository at a
 * tag shares; the checks a release adds are here. Nothing here runs git or touches the network.
 */

import fs from "node:fs";
import path from "node:path";
import { ConfigError } from "@sous-io/sous-plugin-api";
import { possibleContentKinds, RECOMMENDATION_REASON_MAX_LENGTH, recommendationsOf } from "@sous-io/sous-plugin-formats";
import type { PublishableRecipeManifest } from "@sous-io/sous-plugin-recipes/types";
import type { RepoManifest } from "@sous-io/sous-plugin-formats/types";
import type { ReleaseProblem } from "../types.js";
import type { AuthoringTools } from "../tools.js";

/** The file name of a repository manifest, as messages name it. */
export const REPO_MANIFEST_FILE = "sous.repo.yaml";

/** The file name of a recipe manifest, as messages name it. */
export const RECIPE_MANIFEST_FILE = "sous.recipe.yaml";

/** The index file at a repository's root. */
export const INDEX_FILE = "sous.index.json";

/** Every name a manifest may have, in the order they are looked for. */
export const MANIFEST_EXTENSIONS = [".yaml", ".yml", ".json", ".jsonc"] as const;

/**
 * A recipe manifest a release can publish: it names its namespace and its version. The manifest
 * format leaves both optional; a release requires them. Owned by sous-plugin-recipes.
 */
export type { PublishableRecipeManifest };

/** A repository manifest a release can work from: it names the repository. */
export type ReleasableRepoManifest = RepoManifest & { name: string };

/** One recipe folder that was found, read and checked. */
export interface ValidatedRecipe {
    /** The folder, relative to the repository root, as the repository manifest lists it. */
    readonly path: string;
    /** The folder, absolute. */
    readonly dir: string;
    /** The recipe manifest inside it, absolute. */
    readonly manifestPath: string;
    readonly manifest: PublishableRecipeManifest;
    /** `namespace/name`. */
    readonly key: string;
    /** The manifest exactly as it was parsed, `x-` keys included. */
    readonly raw: unknown;
}

/** Everything one pass over a repository found. */
export interface RepoValidation {
    readonly rootDir: string;
    readonly manifestPath: string;
    readonly manifest: ReleasableRepoManifest;
    /** Every recipe that could be read, in the order the repository manifest lists them. */
    readonly recipes: ValidatedRecipe[];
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

/** The first sous that reads a recipe manifest holding `recommends`; an older one refuses it. */
export const RECOMMENDS_SINCE = "1.2.0";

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
    const snapshot = await tools.published.readSnapshot(tools.published.workingTree(rootDir));
    const manifestPath = snapshot.manifestPath;

    if (snapshot.manifest.name === undefined) {
        throw new ConfigError(
            `The repository manifest at ${manifestPath} names no 'name'.\n` +
                `  A repository this version of sous releases names itself; add a 'name', such as 'team-recipes'.`,
        );
    }

    const manifest = snapshot.manifest as ReleasableRepoManifest;
    const problems: ReleaseProblem[] = [...snapshot.problems];
    const recipes: ValidatedRecipe[] = [];
    const seenKeys = new Map<string, string>();
    const manifestName = path.basename(manifestPath);

    for (const read of snapshot.recipes) {
        if (read.manifest.version === undefined) {
            problems.push({
                level: "error",
                where: relative(rootDir, read.manifestPath),
                message: `the recipe manifest names no 'version'. A recipe this repository publishes has a version; add one, such as '1.0.0'.`,
            });
            continue;
        }

        const found: ValidatedRecipe = { ...read, manifest: read.manifest as PublishableRecipeManifest };

        if (!Object.hasOwn(manifest.namespaces ?? {}, found.manifest.namespace)) {
            problems.push({
                level: "error",
                recipe: found.key,
                where: `${relative(rootDir, found.manifestPath)} namespace`,
                message:
                    `the recipe is in the namespace '${found.manifest.namespace}', which ${manifestName} does not ` +
                    `declare under 'namespaces'. Declare the namespace, or move the recipe into one that exists.`,
            });
        }

        const firstPath = seenKeys.get(found.key);

        if (firstPath !== undefined) {
            problems.push({
                level: "error",
                recipe: found.key,
                where: relative(rootDir, found.manifestPath),
                message:
                    `the recipe '${found.key}' is also published by ${firstPath}. A namespace and a name together ` +
                    `name exactly one recipe, so rename one of the two.`,
            });
        } else {
            seenKeys.set(found.key, relative(rootDir, found.manifestPath));
        }

        problems.push(...checkSymlinks(found.path, found.dir));
        recipes.push(found);
    }

    problems.push(...checkVariableEnvNames(tools, rootDir, recipes));
    problems.push(...checkContentKinds(tools, rootDir, recipes));
    problems.push(...checkRecommendations(rootDir, recipes));

    return { rootDir: snapshot.rootDir, manifestPath, manifest, recipes, problems };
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
 * What a recipe's `recommends` list asks of its subscribers: a sous that can read it, and reasons a
 * terminal shows as written. Both are warnings; the release publishes the list as it is.
 */
export function checkRecommendations(rootDir: string, recipes: readonly ValidatedRecipe[]): ReleaseProblem[] {
    const problems: ReleaseProblem[] = [];

    for (const recipe of recipes) {
        if (recipe.manifest.recommends === undefined) {
            continue;
        }

        const where = `${relative(rootDir, recipe.manifestPath)} recommends`;

        problems.push({
            level: "warning",
            recipe: recipe.key,
            where,
            message:
                `'${recipe.key}' uses 'recommends', which only sous ${RECOMMENDS_SINCE} or later can read. A subscriber on an ` +
                `older sous cannot read this recipe's manifest at all, so every subscriber needs sous ${RECOMMENDS_SINCE} or later.`,
        });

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
