/**
 * The input fields part A's intents share, as JSON Schema properties, and their CLI options. Every
 * input is a flag; names and spellings keep today's CLI (`--yes`, `-y`, `--force`, `--trust`,
 * `--latest`, `--remote`).
 */

import { jsonSchema, type CliFlagOptions, type JsonSchema, type SousSchema } from "@sous-io/sous-plugin-api";

/** An object schema of the given properties, the `required` ones listed. */
export function inputSchema<T>(properties: Record<string, JsonSchema>, required: readonly string[] = []): SousSchema<T, T> {
    return jsonSchema<T>({ type: "object", properties, required, additionalProperties: false });
}

export const dryRun: JsonSchema = { type: "boolean", description: "Show what would change, reading upstream as the real run would and writing nothing" };

export const noBuild: JsonSchema = { type: "boolean", description: "Change it without rebuilding the project afterwards" };

export const yes: JsonSchema = { type: "boolean", description: "Answer yes to every confirmation, trusting new repositories without asking" };

/** `--yes` on the commands that offer recommendations, which it does not accept. */
export const yesNotRecommendations: JsonSchema = {
    type: "boolean",
    description: "Answer yes to every confirmation, trusting new repositories without asking, but leave recommendations pending",
};

export const acceptRecommendations: JsonSchema = { type: "boolean", description: "Subscribe to every recipe a subscribed recipe recommends, without asking" };

export const declineRecommendations: JsonSchema = { type: "boolean", description: "Decline every recipe a subscribed recipe recommends, without asking, and remember each one" };

export const recommendedBy: JsonSchema = { type: "string", description: "The recipe whose recommendation this subscription accepts; set by sous itself" };

export const acceptFirst: JsonSchema = { type: "boolean", description: "When a ref matches several things, take the first one listed" };

export const answer: JsonSchema = {
    type: "array",
    items: { type: "string" },
    description: "Answer a recipe question ahead of time, as <name>=<value>",
};

export const answersFile: JsonSchema = { type: "string", description: "A file of answers to recipe questions (YAML, JSON, JSONC or .env)" };

export const latest: JsonSchema = { type: "boolean", description: "Read every index upstream now and cache it, even one read moments ago" };

export const installed: JsonSchema = { type: "boolean", description: "Show only what this project has installed, never going upstream" };

/** The browsing flags. */
export const browsing: Record<string, JsonSchema> = { latest, installed };

/** CLI options of `--yes`. */
export const yesFlag: CliFlagOptions = { short: "y", aliases: ["force", "trust"] };

/** CLI options of `--yes` where today's CLI has no `--trust`. */
export const yesFlagNoTrust: CliFlagOptions = { short: "y", aliases: ["force"] };

/**
 * The flags of `update` that answer its questions ahead of time, which a command running `update`
 * passes on (`sous build --update`). Each has the same name and meaning there.
 */
export const updateAnswerFlags: Record<string, JsonSchema> = {
    yes: yesNotRecommendations,
    acceptRecommendations,
    declineRecommendations,
    acceptFirst,
    answer,
    answersFile,
};

/** CLI options of `--latest`. */
export const latestFlag: CliFlagOptions = { aliases: ["remote"] };
