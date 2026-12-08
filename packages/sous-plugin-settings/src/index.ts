/**
 * sous-plugin-settings: Changing and showing the settings plugins register: `sous set`, `sous get`
 * and `sous unset`, and the `setting` entity.
 *
 * The contract other plugins code against is `./types.ts`.
 */

import { definePlugin, jsonSchema, type JsonSchema, type PluginDefinition } from "@sous-io/sous-plugin-api";
import { overrideScopeFlags } from "@sous-io/sous-plugin-overrides/types";
import { runGet, runSet, runUnset } from "./settings.js";
import type { GetInput, SetInput, SettingEntity, UnsetInput } from "./types.js";
import "./types.js";
import packageJson from "../package.json" with { type: "json" };

/** The plugin's name. */
export const PLUGIN_NAME = "@sous-io/sous-plugin-settings";

/** The `setting` kind's schema. The methods are functions, which JSON Schema cannot describe. */
const settingSchema = jsonSchema<SettingEntity>({
    type: "object",
    required: ["id", "description", "accepts"],
    properties: {
        id: { type: "string", description: "The name typed on the command line: `always-pull`." },
        aliases: { type: "array", items: { type: "string" } },
        description: { type: "string" },
        accepts: { type: "string" },
    },
});

const setting: JsonSchema = { type: "string", description: "The setting, by name or alias" };
const all: JsonSchema = { type: "boolean", description: "Change it on every target the setting covers" };
const dryRun: JsonSchema = { type: "boolean", description: "Show what would change, writing nothing" };
const yes: JsonSchema = { type: "boolean", description: "Answer yes to every confirmation" };
const noBuild: JsonSchema = { type: "boolean", description: "Change it without rebuilding the project afterwards" };
const acceptFirst: JsonSchema = { type: "boolean", description: "When a ref matches several things, take the first one listed" };
/** Where `set` and `unset` write: the project's committed config, unless another flag says otherwise. */
const scopes = overrideScopeFlags("everyone");

function inputSchema<T>(properties: Record<string, JsonSchema>, required: readonly string[]) {
    return jsonSchema<T>({ type: "object", properties, required, additionalProperties: false });
}

/** The plugin. */
export const settingsPlugin: PluginDefinition = definePlugin({
    name: PLUGIN_NAME,
    version: packageJson.version,
    description: "Changing and showing the settings plugins register: sous set, sous get and sous unset, and the setting entity.",
    dependsOn: {},

    register(sous) {
        sous.entities.define("setting", settingSchema, {
            description: "A setting sous set, sous get and sous unset can change and show, such as always-pull or range.",
        });

        sous.intents.add({
            intent: "set",
            needsRecipeFiles: true,
            requiresProject: true,
            summary: "Change a setting for one or more repositories, namespaces or recipes",
            description:
                "Names the setting, then the refs, then the value: 'sous set always-pull workflow on'. The words default, inherit, null and unset clear it, so the next less specific setting applies.",
            input: inputSchema<SetInput>(
                {
                    setting,
                    refs: { type: "array", items: { type: "string" }, description: "The refs to change, then the value; or words that each hold a ref and its value, as <ref>@<value>" },
                    all,
                    dryRun,
                    yes,
                    noBuild,
                    acceptFirst,
                    ...scopes,
                },
                ["setting", "refs"],
            ),
            changesConfig: true,
            cli: {
                positional: ["setting", "refs"],
                flags: { yes: { short: "y", aliases: ["force"] } },
                examples: [
                    "sous set always-pull workflow on",
                    "sous set always-pull workflow/task-files off",
                    "sous set always-pull workflow lint/rules yes",
                    "sous set range communication/agent-conduct ^1.2.0",
                    "sous set range communication/agent-conduct@^1.2.0",
                    'sous set max-version the-pantry "<2.0.0"',
                    "sous set always-pull workflow default",
                    "sous set always-pull --all on",
                    "sous set range workflow ^2.0.0 --dry-run",
                    "sous set always-pull workflow on --for-me",
                ],
            },
            agent: {
                usage: "Run with dryRun first to see what would change in the config and the lockfile; pass yes to answer a confirmation, and noBuild to skip the build that follows.",
            },
            handle: runSet,
        });

        sous.intents.add({
            intent: "unset",
            needsRecipeFiles: true,
            requiresProject: true,
            summary: "Clear a setting for one or more repositories, namespaces or recipes, so the next less specific setting applies",
            input: inputSchema<UnsetInput>(
                {
                    setting,
                    refs: { type: "array", items: { type: "string" }, description: "The refs to clear it for" },
                    all,
                    dryRun,
                    yes,
                    noBuild,
                    acceptFirst,
                    ...scopes,
                },
                ["setting"],
            ),
            changesConfig: true,
            cli: {
                positional: ["setting", "refs"],
                flags: { yes: { short: "y", aliases: ["force"] } },
                examples: ["sous unset range communication/agent-conduct", "sous unset always-pull workflow lint/rules", "sous unset always-pull --all"],
            },
            handle: runUnset,
        });

        sous.intents.add({
            intent: "get",
            requiresProject: true,
            summary: "Show a setting in effect, and where its value comes from",
            description:
                "'sous get <setting> <ref...>' shows one setting for the refs named, 'sous get <ref>' every setting for one ref, and 'sous get <setting>' one setting for everything the project holds.",
            input: inputSchema<GetInput>(
                {
                    words: { type: "array", items: { type: "string" }, description: "A setting, then refs; a ref alone; or a setting alone" },
                    acceptFirst,
                },
                ["words"],
            ),
            parallel: true,
            cli: {
                positional: ["words"],
                examples: ["sous get always-pull workflow/task-files", "sous get workflow/task-files", "sous get range", "sous get always-pull --json"],
            },
            handle: runGet,
        });
    },
});

export default settingsPlugin;

export type * from "./types.js";
export { CLEARING_WORDS, isClearingWord } from "./settings.js";
