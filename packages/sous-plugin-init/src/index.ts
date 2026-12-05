/**
 * sous-plugin-init: Scaffolding a project's .sous/ (sous init).
 *
 * The contract other plugins code against is `./types.ts`.
 */

import { definePlugin, jsonSchema, type PluginDefinition } from "@sous-io/sous-plugin-api";
import type {} from "@sous-io/sous-plugin-build/types";
import type {} from "@sous-io/sous-plugin-config-files/types";
import type {} from "@sous-io/sous-plugin-formats/types";
import type {} from "@sous-io/sous-plugin-host/types";
import { gitHooksCheck } from "./doctor-check.js";
import type { InitHooksInput, InitInput } from "./types.js";
import "./types.js";
import packageJson from "../package.json" with { type: "json" };

/** The plugin's name. */
export const PLUGIN_NAME = "@sous-io/sous-plugin-init";

const initInput = jsonSchema<InitInput>({
    type: "object",
    properties: {
        directory: { type: "string", description: "Project directory to set up (defaults to the current one)." },
        name: { type: "string", description: "Display name for the project (defaults to the directory's own name)." },
        yes: { type: "boolean", default: false, description: "Accept the default answer to every question init asks: set the project up even inside another one, move the included files, install the git hooks, and with --overwrite replace every existing file." },
        moveIncludes: { type: "boolean", default: false, description: "Move the files the existing CLAUDE.md or AGENTS.md include into .sous/includes/ (the default)." },
        copyIncludes: { type: "boolean", default: false, description: "Copy the files the existing CLAUDE.md or AGENTS.md include into .sous/includes/, keeping the originals." },
        leaveIncludes: { type: "boolean", default: false, description: "Leave the files the existing CLAUDE.md or AGENTS.md include where they are." },
        dryRun: { type: "boolean", default: false, description: "Show the files that would be written without writing them." },
        noBuild: { type: "boolean", default: false, description: "Write the setup without running the first build." },
        hooks: { type: "boolean", description: "Install the git hooks, the worktree script and the Claude Code settings that set up each new checkout (--no-hooks: do not)." },
        worktreeScript: { type: "boolean", default: false, description: "Write only scripts/init-new-worktree.mjs, the script that sets up a new checkout." },
        pullHooks: { type: "boolean", description: "Install the git hooks that run after a pull and a rebase, as well as after a checkout (the default; --no-pull-hooks: do not)." },
        overwrite: { type: "boolean", default: false, description: "Replace the hook and script files that already exist, asking before each one unless --yes." },
        install: { type: "boolean", description: "No longer does anything; the git hooks need no install to turn on." },
    },
    additionalProperties: false,
});

const initHooksInput = jsonSchema<InitHooksInput>({
    type: "object",
    properties: {
        directory: { type: "string", description: "Project directory, holding .sous/ (defaults to the project sous finds)." },
        pullHooks: { type: "boolean", description: "Install the hooks that run after a pull and a rebase, as well as after a checkout (the default; --no-pull-hooks: do not)." },
        overwrite: { type: "boolean", default: false, description: "Replace the files that already exist, asking before each one unless --yes." },
        yes: { type: "boolean", default: false, description: "Answer yes to every question: with --overwrite, replace every existing file without asking." },
        dryRun: { type: "boolean", default: false, description: "Show the files that would be written without writing them." },
        install: { type: "boolean", description: "No longer does anything; the git hooks need no install to turn on." },
    },
    additionalProperties: false,
});

/** The plugin. */
export const initPlugin: PluginDefinition = definePlugin({
    name: PLUGIN_NAME,
    version: packageJson.version,
    description: "Scaffolding a project's .sous/ (sous init).",
    dependsOn: {
        "@sous-io/sous-plugin-build": `^${packageJson.version}`,
        "@sous-io/sous-plugin-config-files": `^${packageJson.version}`,
        "@sous-io/sous-plugin-host": `^${packageJson.version}`,
        "@sous-io/sous-plugin-update": `^${packageJson.version}`,
        "@sous-io/sous-plugin-doctor": `^${packageJson.version}`,
        "@sous-io/sous-plugin-formats": `^${packageJson.version}`,
    },

    register(sous) {
        sous.entities.add("doctor-check", gitHooksCheck);

        sous.intents.add({
            intent: "init",
            summary: "Set a project up for sous: import its agent files into a new .sous/ directory, install the git hooks, then run the first build",
            input: initInput,
            changesConfig: true,
            cli: {
                positional: ["directory"],
                examples: ["sous init", "sous init ./my-project", "sous init --name 'My Project' --no-build", "sous init --leave-includes", "sous init --hooks", "sous init --worktree-script --overwrite", "sous init --dry-run"],
                flags: { yes: { short: "y", aliases: ["force"] }, install: { hidden: true } },
            },
            agent: {
                usage: "Set up a new project. Pass yes so no question is asked (or moveIncludes, copyIncludes or leaveIncludes to choose what happens to the files the existing instructions include, and hooks for the git hooks), and dryRun first to see the files. On a project already set up, hooks or worktreeScript adds the worktree setup and leaves .sous/ alone; overwrite with yes replaces files already there.",
            },
            load: () => import("./init.js"),
        });

        sous.intents.add({
            intent: "init.hooks",
            summary: "Install the git hooks, the worktree script and the Claude Code settings that set up each new checkout",
            input: initHooksInput,
            cli: {
                command: ["init", "hooks"],
                positional: ["directory"],
                examples: ["sous init hooks", "sous init hooks --no-pull-hooks", "sous init hooks --overwrite", "sous init hooks --overwrite --yes", "sous init hooks --dry-run"],
                flags: { yes: { short: "y", aliases: ["force"] }, install: { hidden: true } },
            },
            agent: {
                usage: "Install the worktree setup once, in a project whose .sous/ is at the top of its git repository. Files that exist are kept; overwrite with yes replaces them without asking. Pass dryRun first to see the files.",
            },
            load: () => import("./init-hooks.js"),
        });
    },
});

export default initPlugin;

export {
    buildConfigJsonc,
    buildEnvDefaults,
    buildEnvLocalExample,
    buildMemoriesSource,
    buildRepoStarterMemory,
    buildStarterMemory,
    CONFIG_FILE_NAME,
    configSchemaUrl,
    MEMORIES_DEFAULT_LINES,
    MEMORIES_SOURCE_RELATIVE_PATH,
    ROOT_IGNORE_LINES,
    STARTER_MEMORY_RELATIVE_PATH,
} from "./templates.js";
export { applyImport, findReferences, rewriteReferences, scanImport, settleFates } from "./import.js";
export { AFTER_INSTALL_COMMAND, composeAfterInstall, DEFAULT_HOOKS, HOOKS_FOLDER, hookFile, PULL_HOOKS, SESSION_START_HOOK, SETTINGS_LAYER, settingsLayer, WORKTREE_SCRIPT } from "./hooks.js";
export { buildCommand, worktreeScript } from "./worktree-script.js";
export { planHooksPackageJson, planPackageJson } from "./package-json.js";
export { IGNORE_BLOCK_LINES, isRecipeRepository, scaffoldProject, sousDirFor } from "./scaffold.js";
export type * from "./types.js";
