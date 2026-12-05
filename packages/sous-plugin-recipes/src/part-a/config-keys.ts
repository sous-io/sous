/**
 * The config keys part A owns (`repos`, `subscriptions`, `versions`, `declinedRecommendations`, `store`), as
 * `config-key` entities with their schemas and defaults.
 */

import { jsonSchema, type ConfigKeyEntity, type JsonSchema, type SousSchema } from "@sous-io/sous-plugin-api";
import semver from "semver";
import { compilePatternList } from "@sous-io/sous-plugin-host";
import { DEFAULT_PROJECT_RECIPE_PATHS, DEFAULT_STRATEGY_MEMORY_SECONDS, PROJECT_NAMESPACES_KEY, PROJECT_RECIPES_REPO, PROJECT_REPOSITORY_KEY, SOUS_REPO_NAME } from "../part-b/constants.js";
import { REPO_NAME_PATTERN } from "./util.js";

/** Default size cap of the store: one gibibyte. */
export const DEFAULT_STORE_MAX_BYTES = 1024 * 1024 * 1024;

/** Default freshness window of a fetched index, in seconds. */
export const DEFAULT_FRESHNESS_SECONDS = 300;

/** Default watch-mode poll interval, in seconds. */
export const DEFAULT_WATCH_POLL_SECONDS = 300;

const repoEntry: JsonSchema = {
    type: "object",
    description: "One trusted repository. Adding it trusts it.",
    properties: {
        url: { type: "string", description: "Where the repository lives." },
        enabled: { type: "boolean", description: "False switches the repository off. An entry that only switches one off needs no URL." },
        provider: { type: "string", description: "The repository host, when the URL does not give it away." },
        alwaysPull: {
            type: "boolean",
            description: "Install the newest version in range of every recipe taken from this repository, unless a more specific setting says otherwise.",
        },
        range: {
            type: "string",
            description: "The version range of every recipe taken from this repository, unless a subscription or a 'versions' entry for the recipe or its namespace sets one.",
        },
        addedAt: { type: "string" },
        addedBy: { type: "string" },
    },
    additionalProperties: false,
};

const versionsEntry: JsonSchema = {
    type: "object",
    description: "Version settings for one namespace or recipe the project does not subscribe to directly.",
    properties: {
        alwaysPull: {
            type: "boolean",
            description: "True installs the newest version in range whenever one is published; false keeps the locked version, even when a recipe that brings it in or its repository always pulls.",
        },
        range: { type: "string", description: "The version range sous may lock it at; '*' allows any version." },
        prerelease: { type: "boolean", description: "True lets prerelease versions take part in range matching." },
    },
    additionalProperties: false,
};

const subscriptionEntry: JsonSchema = {
    type: "object",
    description: "One subscription, to a namespace or to one recipe.",
    properties: {
        enabled: {
            type: "boolean",
            description: "False switches it off, keeping its pins, wherever the file that sets it applies: for everyone in a committed file, for one machine in a conf.d file kept out of git.",
        },
        range: { type: "string", description: "The version range. Default `*`." },
        prerelease: { type: "boolean" },
        alwaysPull: {
            type: "boolean",
            description: "True installs the newest version in range whenever one is published, for this subscription and every recipe it brings in; false keeps the locked versions.",
        },
        addedAt: { type: "string" },
        addedBy: { type: "string" },
    },
    additionalProperties: false,
};

const store: JsonSchema = {
    type: "object",
    description: "The machine-wide recipe store.",
    default: {},
    properties: {
        maxBytes: { type: "integer", default: DEFAULT_STORE_MAX_BYTES, description: "Size cap past which old entries are collected." },
        freshnessSeconds: { type: "integer", default: DEFAULT_FRESHNESS_SECONDS, description: "How long a fetched index stays fresh." },
        watchPollSeconds: { type: "integer", default: DEFAULT_WATCH_POLL_SECONDS, description: "How often watch mode checks upstream." },
        strategyMemorySeconds: {
            type: "integer",
            default: DEFAULT_STRATEGY_MEMORY_SECONDS,
            description:
                "How long, in seconds, a way of reading a repository's index or downloading its recipes that worked stays the one tried first, counted from when it became first. The default, 604800 (seven days), means a repository read through git because its token failed goes back to trying the token first a week later. 0 always tries the host's usual order first; any whole number of seconds is accepted.",
        },
    },
    additionalProperties: false,
};

const projectRecipes: JsonSchema = {
    type: "object",
    description: "The project's own recipes, used live from its working tree.",
    default: {},
    properties: {
        paths: {
            type: "array",
            items: { type: "string" },
            default: [...DEFAULT_PROJECT_RECIPE_PATHS],
            description:
                "Folders holding the project's own recipes, relative to the project root; glob patterns are allowed. A matched folder that is not a recipe is searched for recipe folders beneath it. An empty list turns the project's own recipes off.",
        },
        exclude: {
            type: "array",
            items: { type: "string" },
            default: [],
            description: "Project recipes not to use: a namespace (every recipe in it), a namespace/recipe key, a glob, or a /regular expression/ matched against keys.",
        },
    },
    additionalProperties: false,
};

/** A subscription key: a namespace, or a namespace and a recipe, with no repository and no range. */
const SUBSCRIPTION_KEY_PATTERN = /^[a-z][a-z0-9-]*(\/[a-z][a-z0-9-]*)?$/;

/** One problem a check found, at a path under the key. */
interface Issue {
    readonly path: Array<string | number>;
    readonly message: string;
}

/** A plain object, or nothing. */
function objectOf(value: unknown): Record<string, unknown> | undefined {
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/** Whether a repository URL is one sous can read: a URL, an SSH address, or an absolute path. */
export function isRepoUrl(url: string): boolean {
    return /^[a-z][a-z0-9+.-]*:\/\/\S+$/i.test(url) || /^[\w.-]+@[\w.-]+:\S+$/.test(url) || url.startsWith("/") || /^[A-Za-z]:[\\/]/.test(url);
}

/**
 * A JSON Schema with checks it cannot express itself (key patterns, URL forms, ranges, bounds), run
 * after it. The JSON Schema still describes the key for `config schema` and the docs.
 */
function checked<T>(schema: JsonSchema, more: (value: Record<string, unknown>) => Issue[]): SousSchema<T, T> {
    const base = jsonSchema<T>(schema);
    const standard = base["~standard"];

    return {
        "~standard": {
            ...standard,
            validate(value: unknown) {
                const result = standard.validate(value) as { value?: T; issues?: ReadonlyArray<Issue> };
                const object = objectOf(value);
                const extra = object === undefined ? [] : more(object);

                if (extra.length === 0) {
                    return result;
                }

                return { issues: [...(result.issues ?? []), ...extra] };
            },
        },
    } as SousSchema<T, T>;
}

/** What is wrong with the `repos` key's names and URLs. */
function repoIssues(repos: Record<string, unknown>): Issue[] {
    const issues: Issue[] = [];

    for (const [name, entry] of Object.entries(repos)) {
        if (name === PROJECT_RECIPES_REPO) {
            issues.push({
                path: [name],
                message:
                    "the repository name 'project' is reserved for this project's own recipes, so it cannot be added, switched off or changed under 'repos'; to stop using them, set 'projectRecipes.paths' to [], or leave some out with 'projectRecipes.exclude'",
            });
            continue;
        }

        if (!REPO_NAME_PATTERN.test(name)) {
            issues.push({ path: [name], message: "invalid key; a repo name must be lowercase kebab-case: a letter, then letters, digits or hyphens (for example 'the-pantry')" });
        }

        if (name === SOUS_REPO_NAME && objectOf(entry)?.enabled === false) {
            issues.push({
                path: [name, "enabled"],
                message:
                    "the repository 'sous' publishes the core recipe and cannot be switched off; to stop using the core recipe, write { \"subscriptions\": { \"core\": { \"enabled\": false } } } instead",
            });
        }

        const url = objectOf(entry)?.url;

        // A switched-off entry needs no URL: `repos: { "sous-recipes": { "enabled": false } }` stays
        // valid after the repository it named stopped being built in.
        if (url === undefined && objectOf(entry) !== undefined && objectOf(entry)?.enabled !== false) {
            issues.push({ path: [name, "url"], message: "is required; a repository is added by its URL (an entry with 'enabled: false' alone needs none)" });
        }

        if (typeof url === "string" && !isRepoUrl(url)) {
            issues.push({ path: [name, "url"], message: "must be a repository URL, or an absolute path to one on this machine" });
        }

        issues.push(...rangeIssue(objectOf(entry)?.range, [name, "range"]));
    }

    return issues;
}

/** What is wrong with the `subscriptions` key's names and ranges. */
function subscriptionIssues(subscriptions: Record<string, unknown>): Issue[] {
    const issues: Issue[] = [];

    for (const [key, entry] of Object.entries(subscriptions)) {
        if (!SUBSCRIPTION_KEY_PATTERN.test(key)) {
            issues.push({
                path: [key],
                message:
                    "invalid key; a subscription key must be a namespace ('workflow') or a namespace and recipe ('workflow/task-files'), with no repository qualifier and no version range (the range goes in the entry)",
            });
        }

        issues.push(...rangeIssue(objectOf(entry)?.range, [key, "range"]));
    }

    return issues;
}

/** What is wrong with a range, at a path: one that is not a semantic version range. */
function rangeIssue(range: unknown, path: Array<string | number>): Issue[] {
    return typeof range === "string" && semver.validRange(range) === null
        ? [{ path, message: "must be a semantic version range, such as '^1.2.0', '~2.1', '>=1.0.0 <2.0.0' or '*'" }]
        : [];
}

/** What is wrong with the `versions` key's names and ranges. */
function versionsIssues(versions: Record<string, unknown>): Issue[] {
    const issues: Issue[] = [];

    for (const [key, entry] of Object.entries(versions)) {
        if (!SUBSCRIPTION_KEY_PATTERN.test(key)) {
            issues.push({
                path: [key],
                message:
                    "invalid key; a 'versions' key must be a namespace ('workflow') or a namespace and recipe ('workflow/task-files'), with no repository qualifier and no version range (the range goes in the entry)",
            });
        }

        issues.push(...rangeIssue(objectOf(entry)?.range, [key, "range"]));
    }

    return issues;
}

/** What is wrong with the entries of `declinedRecommendations`. */
function declinedIssues(declined: readonly unknown[]): Issue[] {
    return declined.flatMap((entry, index) =>
        typeof entry === "string" && !SUBSCRIPTION_KEY_PATTERN.test(entry)
            ? [{ path: [index], message: "must be a recipe ('workflow/task-files') or a namespace ('workflow'), lowercase, with no repository qualifier and no version range" }]
            : [],
    );
}

/** A list schema with the entry checks it cannot express itself, run after it. */
function checkedList<T>(schema: JsonSchema, more: (value: readonly unknown[]) => Issue[]): SousSchema<T, T> {
    const base = jsonSchema<T>(schema);
    const standard = base["~standard"];

    return {
        "~standard": {
            ...standard,
            validate(value: unknown) {
                const result = standard.validate(value) as { value?: T; issues?: ReadonlyArray<Issue> };
                const extra = Array.isArray(value) ? more(value) : [];

                return extra.length === 0 ? result : { issues: [...(result.issues ?? []), ...extra] };
            },
        },
    } as SousSchema<T, T>;
}

/** What is wrong with the store's numbers: whole, and above zero (a zero-byte cap is not a cap). */
function storeIssues(store: Record<string, unknown>): Issue[] {
    const issues: Issue[] = [];

    for (const name of ["maxBytes", "freshnessSeconds", "watchPollSeconds", "strategyMemorySeconds"]) {
        const value = store[name];

        if (typeof value === "number" && (!Number.isInteger(value) || (name === "maxBytes" ? value <= 0 : value < 0))) {
            issues.push({ path: [name], message: name === "maxBytes" ? "must be a whole number of bytes, above zero" : "must be a whole number of seconds, zero or more" });
        }
    }

    return issues;
}

/** What is wrong with `projectRecipes.exclude`: an entry that is not a valid regular expression. */
function projectRecipesIssues(settings: Record<string, unknown>): Issue[] {
    const exclude = settings.exclude;

    if (!Array.isArray(exclude)) {
        return [];
    }

    return exclude.flatMap((entry, index) => {
        if (typeof entry !== "string") {
            return [];
        }

        try {
            compilePatternList([entry], `projectRecipes.exclude[${index}]`, () => false);

            return [];
        } catch (error) {
            return [{ path: ["exclude", index], message: error instanceof Error ? error.message : String(error) }];
        }
    });
}

/** The `config-key` entities. */
export function configKeys(): ConfigKeyEntity[] {
    return [
        {
            id: "repos",
            description: "The repositories this project trusts, by short name.",
            schema: checked({ type: "object", default: {}, additionalProperties: repoEntry }, repoIssues),
        },
        {
            id: "subscriptions",
            description: "What this project subscribes to, keyed by namespace or namespace/recipe.",
            schema: checked({ type: "object", default: {}, additionalProperties: subscriptionEntry }, subscriptionIssues),
        },
        {
            id: "versions",
            description:
                "Version settings (always pull, range, prerelease) for namespaces and recipes this project does not subscribe to directly, keyed by namespace or namespace/recipe. A subscription entry for the same key wins.",
            schema: checked({ type: "object", default: {}, additionalProperties: versionsEntry }, versionsIssues),
        },
        {
            id: "declinedRecommendations",
            description:
                "The recommended recipes and namespaces this project declined, so sous does not offer them again. Sous adds one when you decline a recommendation, and removes one when you subscribe to it.",
            schema: checkedList(
                { type: "array", default: [], items: { type: "string", description: "A recipe ('namespace/recipe') or a namespace ('namespace')." } },
                declinedIssues,
            ),
        },
        {
            id: "store",
            description: "The machine-wide recipe store's settings.",
            schema: checked(store, storeIssues),
        },
        {
            id: "projectRecipes",
            description: "Where this project's own recipes are, and which of them it does not use.",
            schema: checked(projectRecipes, projectRecipesIssues),
        },
        {
            id: PROJECT_REPOSITORY_KEY,
            description: "This project's own sous.repo.yaml, when it has one, added by sous-plugin-recipes (read-only in practice).",
            schema: jsonSchema({ type: "object", required: ["file", "manifest"], properties: { file: { type: "string" }, manifest: { type: "object" } } }),
        },
        {
            id: PROJECT_NAMESPACES_KEY,
            description: "The sous.namespace.yaml files among this project's own recipes, added by sous-plugin-recipes (read-only in practice).",
            schema: jsonSchema({
                type: "array",
                default: [],
                items: {
                    type: "object",
                    required: ["file", "dir"],
                    properties: { file: { type: "string" }, dir: { type: "string" }, name: { type: "string" }, description: { type: "string" } },
                },
            }),
        },
    ];
}
