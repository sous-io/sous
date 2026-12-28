/**
 * The npm plugins a recipe, or the project, requires. `sous build` and `sous update` stop before
 * writing anything when one is missing or outside its range (`checkRequiredPlugins`), reading the
 * requirements from the finished config: `recipes.requirements`, which the `recipes.manifests`
 * contributor adds, and the project config's own `requires.plugins`. `subscription add` refuses a
 * recipe whose required plugin is missing or outside its range. Run interactively, it offers to
 * install the plugin; `--install-plugins` installs it without asking, so an agent can too.
 * Installing is sous-plugin-update's `plugins.install` intent, run through `ctx.run`, which is what
 * `sous plugin install` runs. `--skip-plugin-checks` gets past every one of these checks.
 *
 * ```yaml
 * # sous.recipe.yaml
 * requires:
 *     plugins:
 *         sous-plugin-claude-code: "^1.0.0"
 * ```
 *
 * For `subscription add`, a newly resolved recipe is not in the config yet, so it is put in the
 * store first (the same download a build would make) and its manifest read from there.
 */

import { skipsPluginChecks, SousError, type Context } from "@sous-io/sous-plugin-api";
import { unmetRequirements } from "@sous-io/sous-plugin-formats";
import type {} from "@sous-io/sous-plugin-update/types";
import type { ResolvedRecipe } from "../types.js";
import { RECIPES_REQUIREMENTS_KEY, type RecipeRequirementsEntry } from "./manifests.js";
import type { RanFollowUp } from "./outputs.js";
import { trustedRepos } from "./project.js";
import { describeError, hasIntent, resolvedAtPin } from "./util.js";

/**
 * The line added when installing a plugin named under `requires.plugins` fails: a plugin that
 * ships inside a recipe has no npm name to match, so this is the most sous can say.
 */
export const REQUIRED_PLUGIN_HINT = "Perhaps the required plugin ships as part of a recipe?";

/** The intent that installs plugins. */
export const INSTALL_INTENT = "plugins.install";

/** The project config's key that names the plugins the project itself requires. */
export const PROJECT_REQUIRED_PLUGINS_KEY = "requires.plugins";

/** One requirement the loaded plugins do not meet. */
export interface UnmetRequirement {
    /** The recipe that requires it, or `"project"` for the project config's own `requires.plugins`. */
    readonly recipe: string;
    /** The recipe's version, when it has one. */
    readonly version?: string;
    readonly plugin: string;
    readonly range: string;
    /** The version loaded now, when one is, outside the range. */
    readonly installed?: string;
}

/** What the flags of `subscription add` say about installing. */
export interface RequirementFlags {
    readonly installPlugins?: boolean;
    readonly dryRun?: boolean;
}

/** The `name@range` specs to install. */
function specsOf(unmet: readonly UnmetRequirement[]): string[] {
    return [...new Set(unmet.map((entry) => `${entry.plugin}@${entry.range}`))];
}

/** What states some plugin requirements: a recipe (with its version), or the project. */
export interface PluginRequirementHolder {
    /** The recipe key, or `"project"` for the project config's own `requires.plugins`. */
    readonly recipe: string;
    readonly version?: string;
    readonly plugins: Readonly<Record<string, string>>;
}

/**
 * The plugin requirements of some holders the loaded plugins do not meet, each with the holder
 * that states it. Whether one is met is decided by `unmetRequirements` (sous-plugin-formats).
 */
export function unmetPluginRequirements(
    required: readonly PluginRequirementHolder[],
    loaded: ReadonlyArray<{ readonly name: string; readonly version: string | undefined }>,
    sousVersion: string,
): UnmetRequirement[] {
    return required.flatMap(({ recipe, version, plugins }) =>
        unmetRequirements({ plugins: { ...plugins } }, { sous: sousVersion, plugins: loaded }).flatMap((unmet) =>
            unmet.kind === "plugin"
                ? [{ recipe, ...(version === undefined ? {} : { version }), plugin: unmet.plugin, range: unmet.range, ...(unmet.installed === undefined ? {} : { installed: unmet.installed }) }]
                : [],
        ),
    );
}

/**
 * Every holder of plugin requirements the finished config states: each `recipes.requirements`
 * entry with plugins, then the project config's own `requires.plugins` as `"project"`.
 */
export function configuredPluginRequirements(config: Pick<Context["config"], "get">): PluginRequirementHolder[] {
    const recipes = (config.get(RECIPES_REQUIREMENTS_KEY) ?? []) as readonly RecipeRequirementsEntry[];
    const project = config.get(PROJECT_REQUIRED_PLUGINS_KEY) as Record<string, string> | undefined;
    const holders: PluginRequirementHolder[] = recipes.flatMap((entry) =>
        entry.plugins === undefined ? [] : [{ recipe: entry.recipe, ...(entry.version === undefined ? {} : { version: entry.version }), plugins: entry.plugins }],
    );

    return project !== undefined && Object.keys(project).length > 0 ? [...holders, { recipe: "project", plugins: project }] : holders;
}

/**
 * What one unmet plugin requirement says, in a sentence; the messages about unmet plugin
 * requirements open with one per requirement. `projectFile` names the file that set the project's
 * own `requires.plugins`.
 *
 * ```text
 * tooling/lint 1.4.0 requires the Sous plugin @acme/sous-plugin-lint ^2.0.0, which is not installed in this project.
 * This project requires the Sous plugin @acme/sous-plugin-x ^1.0.0, via .sous/sous.config.yaml, and version 0.9.0 is installed.
 * ```
 */
export function describeUnmetPlugin(unmet: UnmetRequirement, projectFile = "the project config"): string {
    const holder = unmet.recipe === "project" ? "This project" : unmet.version === undefined ? unmet.recipe : `${unmet.recipe} ${unmet.version}`;
    const via = unmet.recipe === "project" ? `, via ${projectFile}` : "";
    const outcome = unmet.installed === undefined ? "which is not installed in this project." : `and version ${unmet.installed} is installed.`;

    return `${holder} requires the Sous plugin ${unmet.plugin} ${unmet.range}${via}, ${outcome}`;
}

/**
 * Stops a command before it writes anything when a plugin the finished config requires (an active
 * recipe's `requires.plugins`, or the project's own) is missing or outside its range, unless
 * `--skip-plugin-checks` is on. `sous build` and `sous update` call it.
 *
 * ```text
 * tooling/lint 1.4.0 requires the Sous plugin @acme/sous-plugin-lint ^2.0.0, which is not installed in this project.
 *   Before Sous can build configs for this project, you must do one of the following:
 *
 *     1. Install it with `sous plugin install @acme/sous-plugin-lint@^2.0.0` (recommended)
 *     2. Disable plugin requirement checks by adding `--skip-plugin-checks`
 *     3. Remove the recipe from the project or via an override config.
 * ```
 */
export function checkRequiredPlugins(ctx: Pick<Context, "config" | "engine" | "env" | "globals">): void {
    if (skipsPluginChecks(ctx)) {
        return;
    }

    const unmet = unmetPluginRequirements(configuredPluginRequirements(ctx.config), ctx.engine.plugins(), ctx.engine.app.version);

    if (unmet.length === 0) {
        return;
    }

    const projectFile = ctx.config.setBy(PROJECT_REQUIRED_PLUGINS_KEY) ?? "the project config";
    const specs = specsOf(unmet);
    const fromRecipes = unmet.some((entry) => entry.recipe !== "project");
    const fromProject = unmet.some((entry) => entry.recipe === "project");
    const choices = [
        `Install ${specs.length === 1 ? "it" : "them"} with \`sous plugin install ${specs.join(" ")}\` (recommended)`,
        "Disable plugin requirement checks by adding `--skip-plugin-checks`",
        ...(fromRecipes ? [`Remove the ${new Set(unmet.filter((entry) => entry.recipe !== "project").map((entry) => entry.recipe)).size === 1 ? "recipe" : "recipes"} from the project or via an override config.`] : []),
        ...(fromProject ? [`Change or remove \`requires.plugins\` in ${projectFile}`] : []),
    ];

    throw new SousError(unmet.map((entry) => describeUnmetPlugin(entry, projectFile)).join("\n"), {
        details: ["Before Sous can build configs for this project, you must do one of the following:", "", ...choices.map((choice, index) => `  ${index + 1}. ${choice}`)],
    });
}

/**
 * The directory a resolved recipe's files are in, downloading it into the store when it is not
 * there yet. `undefined` when it cannot be had; the build that follows reports that.
 */
export async function recipeDirectory(ctx: Context, recipe: ResolvedRecipe, download: boolean): Promise<string | undefined> {
    const entry = trustedRepos(ctx.config)[recipe.repo];

    if (entry === undefined || !ctx.services.has("recipes.store") || !ctx.services.has("recipes.index-cache")) {
        return undefined;
    }

    if (!download) {
        try {
            const hit = await ctx.services.get("recipes.store").get({ identity: recipe.identity, namespace: recipe.namespace, name: recipe.name, version: recipe.version });

            return hit?.dir;
        } catch {
            return undefined;
        }
    }

    try {
        return await ensureRecipeFiles(ctx, recipe, entry);
    } catch {
        return undefined;
    }
}

/** Downloads one resolved recipe into the store when it is not there yet; returns its directory, or throws why it cannot be had. */
async function ensureRecipeFiles(ctx: Context, recipe: ResolvedRecipe, entry: { url: string; provider?: string }): Promise<string> {
    const outcome = await ctx.services.get("recipes.index-cache").ensureInStore(
        {
            key: recipe.key,
            entry: { repo: recipe.repo, version: recipe.version, hash: recipe.hash, requestedBy: recipe.requestedBy, kind: recipe.kind },
            repo: recipe.repo,
            url: entry.url,
            identity: recipe.identity,
            ...(entry.provider === undefined ? {} : { provider: entry.provider }),
        },
        {
            store: ctx.services.get("recipes.store"),
            hosts: ctx.entities.list("repository-host"),
            context: { plugin: ctx.plugin, config: ctx.config, services: ctx.services, entities: ctx.entities, project: ctx.project, env: ctx.env, cwd: ctx.cwd, reporter: ctx.reporter },
        },
    );

    return outcome.dir;
}

/**
 * Downloads every version of the resolved recipes that the store lacks (the shared version, then
 * each version pinned for one holder alone), so a command can find out before writing anything that
 * its recipes can be had. Returns each version that could not be downloaded, and why; empty when
 * every one is here now. Without the store, nothing is checked.
 */
export async function downloadRecipes(ctx: Context, resolved: readonly ResolvedRecipe[]): Promise<Array<{ key: string; version: string; reason: string }>> {
    if (!ctx.services.has("recipes.store") || !ctx.services.has("recipes.index-cache")) {
        return [];
    }

    const trusted = trustedRepos(ctx.config);
    const failed: Array<{ key: string; version: string; reason: string }> = [];

    for (const recipe of resolved) {
        const entry = trusted[recipe.repo];

        for (const version of [recipe, ...(recipe.pins ?? []).map((pin) => resolvedAtPin(recipe, pin))]) {
            if (entry === undefined) {
                failed.push({ key: recipe.key, version: version.version, reason: `the repository '${recipe.repo}' is not trusted in this project` });
                continue;
            }

            try {
                await ensureRecipeFiles(ctx, version, entry);
            } catch (error) {
                failed.push({ key: recipe.key, version: version.version, reason: describeError(error) });
            }
        }
    }

    return failed;
}

/** What each resolved recipe requires, read from its manifest; `download: false` reads only what the store holds already. */
export async function requiredPlugins(ctx: Context, resolved: readonly ResolvedRecipe[], download = true): Promise<PluginRequirementHolder[]> {
    if (!ctx.services.has("formats.manifests")) {
        return [];
    }

    const manifests = ctx.services.get("formats.manifests");
    const required: PluginRequirementHolder[] = [];

    for (const recipe of resolved) {
        const dir = await recipeDirectory(ctx, recipe, download);

        if (dir === undefined) {
            continue;
        }

        let plugins: Record<string, string> | undefined;

        try {
            plugins = (await manifests.readRecipe(dir))?.manifest.requires?.plugins;
        } catch {
            plugins = undefined;
        }

        if (plugins !== undefined && Object.keys(plugins).length > 0) {
            required.push({ recipe: recipe.key, version: recipe.version, plugins });
        }
    }

    return required;
}

/**
 * Checks what the resolved recipes require before anything is written. Unmet requirements are
 * installed through `plugins.install` when `--install-plugins` is given or the person agrees;
 * otherwise subscribing is refused. Returns the install follow-up, or `undefined` when nothing
 * was needed.
 */
export async function ensureRequiredPlugins(ctx: Context, resolved: readonly ResolvedRecipe[], flags: RequirementFlags, ref: string): Promise<RanFollowUp | undefined> {
    if (skipsPluginChecks(ctx)) {
        return undefined;
    }

    // A dry run downloads what it has to read too, into its temporary directory (`recipes.index-cache`).
    const required = await requiredPlugins(ctx, resolved, true);
    const unmet = required.length === 0 ? [] : unmetPluginRequirements(required, ctx.engine.plugins(), ctx.engine.app.version);

    if (unmet.length === 0) {
        return undefined;
    }

    const specs = specsOf(unmet);

    for (const entry of unmet) {
        ctx.reporter.note(describeUnmetPlugin(entry));
    }

    if (flags.dryRun === true) {
        return { intent: INSTALL_INTENT, skipped: "--dry-run" };
    }

    let install = flags.installPlugins === true;

    if (!install && ctx.prompter.interactive) {
        install = await ctx.prompter.confirm({ message: `Install ${specs.join(", ")} now?`, answeredBy: "--install-plugins", default: true });
    }

    if (!install) {
        throw new SousError(unmet.length === 1 ? describeUnmetPlugin(unmet[0]!) : `'${ref}' requires plugins that are not installed: ${specs.join(", ")}.`, {
            details: [
                "Nothing was written.",
                `Run 'sous subscription add ${ref} --install-plugins' to install ${unmet.length === 1 ? "it" : "them"} through this project's package manager, or install ${unmet.length === 1 ? "it" : "them"} first with 'sous plugin install ${specs.join(" ")}'.`,
            ],
        });
    }

    if (!hasIntent(ctx, INSTALL_INTENT)) {
        throw new SousError(`'${ref}' requires ${specs.join(", ")}, and no plugin provides '${INSTALL_INTENT}' to install ${unmet.length === 1 ? "it" : "them"}.`, {
            details: ["Nothing was written. Switch on @sous-io/sous-plugin-update, or install the plugins yourself."],
        });
    }

    const outputs = await ctx.run(INSTALL_INTENT, { plugins: specs, yes: true });
    const result = outputs.toPlain();

    if (result.declined || (result.exitCode !== undefined && result.exitCode !== 0)) {
        throw new SousError(`Sous could not install ${specs.join(", ")}, so nothing was subscribed.`, {
            details: result.declined
                ? ["The install was declined."]
                : [`${[result.command.command, ...result.command.args].join(" ")} exited with code ${result.exitCode}.`, REQUIRED_PLUGIN_HINT],
        });
    }

    return { intent: INSTALL_INTENT, result, outputs };
}
