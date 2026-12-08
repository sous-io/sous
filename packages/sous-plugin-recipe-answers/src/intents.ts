/**
 * The `vars` intents: `vars.ask`, `vars.list` (also bare `sous vars`), `vars.show` and `vars.map`.
 * Each is written once here; the CLI and MCP generate their commands and tools from it.
 */

import {
    type Context,
    commandVariables,
    ConfigError,
    InputError,
    type IntentDefinition,
    IntentOutput,
    IntentOutputs,
    jsonSchema,
    ReportEntryStyle,
    TextBlock,
} from "@sous-io/sous-plugin-api";
import { chosenOverrideScope, overrideScopeFlagsWithNotes, type OverrideWriteScope, writeTargetFor } from "@sous-io/sous-lib-override-flags";
import type { OverrideWriteTarget } from "@sous-io/sous-plugin-overrides/types";
import { askForMissing, type AnswerStore, storeGivenAnswers } from "./ask.js";
import { namesVariable, recipeKey } from "./definitions.js";
import type { Ladder } from "./ladder.js";
import { VAR_MAPPINGS_FILE } from "./mappings.js";
import { askReportOutputs, variableDetailOutputs, variableListOutput } from "./outputs.js";
import { resolveUserPath } from "./paths.js";
import { unknownAnswerError } from "./preanswers.js";
import { describeSelection, resolveSelection, SEE_ALL } from "./selection.js";
import { answerFileFor, buildLadder, displayValue, hiddenValue } from "./sources.js";
import type {
    AnswerFile,
    DefinedVariable,
    RecipeAnswersAsking,
    VariableDetail,
    VariableListing,
    VarsAskInput,
    VarsAskResult,
    VarsListInput,
    VarsListResult,
    VarsMapInput,
    VarsMapResult,
    VarsShowInput,
} from "./types.js";
import { constraintBullets, validateAnswer } from "./validate.js";

/** The `--file` input every `vars` intent takes. */
const FILE_FIELD = {
    type: "string",
    description: "Read the variable definitions from a standalone definitions file instead of the project's recipes",
} as const;

/** The help line every listing names its definitions source with. */
function definitionsLabel(file: string | undefined): string {
    return file ?? "the project's subscribed recipes";
}

/** A ladder for this chain, over the env files as they are now. */
function ladderFor(ctx: Context): Ladder {
    return buildLadder({ services: ctx.services, env: ctx.env, config: ctx.config });
}

/** One variable as a listing shows it. */
export function listingOf(variable: DefinedVariable, ladder: Ladder, hidden: string): VariableListing {
    const { resolved, ignoredEmpty } = ladder.diagnose(variable);
    // A build takes the default when nothing answers, so the listing shows it in use (gh-229).
    const fallback = resolved === undefined && variable.unanswerable === undefined ? variable.definition.default : undefined;

    return {
        variable,
        answered: resolved !== undefined,
        ...(resolved === undefined ? {} : { value: displayValue(resolved.value, variable.definition.secret, hidden), source: resolved.source }),
        ...(fallback === undefined ? {} : { value: displayValue(String(fallback), variable.definition.secret, hidden), usesDefault: true }),
        ...(ignoredEmpty?.[0] === undefined ? {} : { ignoredEmpty: ignoredEmpty[0] }),
        storedAs: resolved?.source.envName ?? ladder.bareName(variable),
        storeIn: answerFileFor(variable.definition),
    };
}

/** One variable with everything about how it was answered. */
export function detailOf(variable: DefinedVariable, ladder: Ladder, hidden: string): VariableDetail {
    const diagnosis = ladder.diagnose(variable);
    const checked = diagnosis.resolved === undefined ? undefined : validateAnswer(variable.definition, diagnosis.resolved.value, { recipe: recipeKey(variable.recipe) });
    const mapping = diagnosis.resolved?.source.rung === "mapping" ? diagnosis.resolved.source.envName : undefined;
    const shownDiagnosis =
        diagnosis.resolved === undefined || !variable.definition.secret ? diagnosis : { ...diagnosis, resolved: { ...diagnosis.resolved, value: hidden } };

    return {
        ...listingOf(variable, ladder, hidden),
        diagnosis: shownDiagnosis,
        constraints: constraintBullets(variable.definition),
        ...(checked?.ok === false ? { problem: checked.message } : {}),
        ...(mapping === undefined ? {} : { mapping: { envName: mapping, target: ladder.mappings[mapping] ?? "" } }),
    };
}

/**
 * The variables a name names, or an error saying none does. A name no variable has may be an
 * environment name that answers some, as `vars list` shows under "Answered by" (gh-229 defect 7).
 */
function variablesNamed(variables: readonly DefinedVariable[], name: string, ladder: Ladder): DefinedVariable[] {
    const byName = variables.filter((entry) => namesVariable(entry, name));
    const matches = byName.length > 0 ? byName : variables.filter((entry) => ladder.candidates(entry).some((candidate) => candidate.envName === name));

    if (matches.length === 0) {
        throw new ConfigError(`No variable named '${name}' is in play.`, { details: ["Run 'sous vars list' to see every variable this project's recipes define."] });
    }

    return matches;
}

/**
 * Writes answers and mappings through their owners: `config-files.env` and `recipe-answers.mappings`.
 * An `override` answer goes to the `.env` of the override folder for `overrideScope`, which is
 * looked up the first time it is needed and listed in `global.config.jsonc` on the first write.
 */
function storeFor(ctx: Context, overrideScope: OverrideWriteScope = "me"): AnswerStore {
    const env = ctx.services.get("config-files.env");
    let target: OverrideWriteTarget | undefined;
    const override = (): OverrideWriteTarget => (target ??= writeTargetFor(ctx, overrideScope).target!);

    return {
        envPath: (file: AnswerFile) => (file === "override" ? override().envFile : (env.paths()?.[file] ?? (file === "local" ? ".sous/.env.local" : ".sous/.env"))),
        mappingPath: () => ctx.services.get("confd.managed").path(VAR_MAPPINGS_FILE),
        writeAnswer: async (file, envName, value, comment) => {
            if (file === "override") {
                await override().ensureEntry("env");
                await env.writeFile(override().envFile, { [envName]: value }, { comment });

                return;
            }

            await env.write(file, { [envName]: value }, { comment });
        },
        writeMapping: async (envName, target) => {
            const mappings = ctx.services.get("recipe-answers.mappings");

            return (await mappings.set(envName, mappings.parseTarget(target))).file;
        },
    };
}

/**
 * Where every answer of the run goes, as the override flags say: `--for-everyone` (or the hidden
 * `--save-shared`) picks `.sous/.env`, `--for-this-checkout` (or `--save-locally`) picks
 * `.sous/.env.local`, `--for-me` and `--for-me-everywhere` pick their override folder's `.env`, and
 * none leaves each answer to its own place (shared answers in `.sous/.env`, the rest `--for-me`).
 * Two flags at once are an error.
 */
export function chosenAnswerPlace(input: VarsAskInput): { readonly envFile?: AnswerFile; readonly overrideScope: OverrideWriteScope } {
    const scope = chosenOverrideScope(
        {
            ...input,
            ...(input.saveShared === true ? { forEveryone: true } : {}),
            ...(input.saveLocally === true ? { forThisCheckout: true } : {}),
        },
        undefined,
        "vars.ask",
    );

    switch (scope) {
        case undefined:
            return { overrideScope: "me" };
        case "everyone":
            return { envFile: "shared", overrideScope: "me" };
        case "this-checkout":
            return { envFile: "local", overrideScope: "me" };
        default:
            return { envFile: "override", overrideScope: scope };
    }
}

/** `vars.ask`. */
/**
 * An answer store that writes nothing yet: every answer and mapping record is held, in order, and
 * written through the real store by `write()`. The ladder still records each answer, so the rest of
 * the run plans as though it were stored.
 */
function holdingStore(real: AnswerStore): AnswerStore & { readonly held: number; write(): Promise<void> } {
    const writes: Array<() => Promise<unknown>> = [];

    return {
        envPath: (file) => real.envPath(file),
        mappingPath: () => real.mappingPath(),
        writeAnswer: async (file, envName, value, comment) => {
            writes.push(() => real.writeAnswer(file, envName, value, comment));
        },
        writeMapping: async (envName, target) => {
            writes.push(() => real.writeMapping(envName, target));

            return real.mappingPath();
        },
        get held() {
            return writes.length;
        },
        write: async () => {
            for (const one of writes.splice(0)) {
                await one();
            }
        },
    };
}

/** `vars.ask`. */
export async function handleAsk(input: VarsAskInput, ctx: Context): Promise<IntentOutputs<VarsAskResult>> {
    return (await askOnce(input, ctx, storeFor(ctx, chosenAnswerPlace(input).overrideScope))).outputs;
}

/** `recipe-answers.asking`: asks now, writes when told to. */
export const asking: RecipeAnswersAsking = {
    async hold(variables, input, ctx) {
        const store = holdingStore(storeFor(ctx));
        const asked = await askOnce({ within: [...input.within], ...(input.answer === undefined ? {} : { answer: [...input.answer] }), ...(input.answersFile === undefined ? {} : { answersFile: input.answersFile }), ...(input.yes === true ? { yes: true } : {}) }, ctx, store, variables);

        return { outputs: asked.outputs, empty: store.held === 0, write: () => store.write() };
    },
};

/**
 * One `vars.ask` run over `store`: the variables of the active recipes (or of `--file`), or the
 * `variables` given, which may belong to recipes that are not active yet.
 */
async function askOnce(input: VarsAskInput, ctx: Context, store: AnswerStore, defined?: readonly DefinedVariable[]): Promise<{ outputs: IntentOutputs<VarsAskResult> }> {
    const dryRun = input.dryRun === true;
    const hidden = hiddenValue(ctx.services);
    const envFile = chosenAnswerPlace(input).envFile;

    const reportSettings = (): void =>
        ctx.reporter.variables([
            { label: "Definitions", value: definitionsLabel(input.file) },
            { label: "Asking", value: describeSelection(input) },
            ...(envFile === undefined ? [] : [{ label: "Env file", value: store.envPath(envFile) }]),
        ]);
    // Run by a subscription (`within`), before its build: the settings are reported only when there
    // is something to ask, or they would stand alone ahead of the build's output (gh-229).
    const deferSettings = input.within !== undefined;

    if (!deferSettings) {
        reportSettings();
    }

    if (dryRun) {
        ctx.reporter.dryRun("No answers will be written.");
    }

    const preanswers = ctx.services.get("recipe-answers.preanswers");
    const provided = await preanswers.read(input.answersFile === undefined ? input : { ...input, answersFile: resolveUserPath(input.answersFile, ctx) });
    const variables = defined === undefined ? await ctx.services.get("recipe-answers.definitions").list(input.file === undefined ? {} : { file: resolveUserPath(input.file, ctx) }) : [...defined];

    if (variables.length === 0) {
        // A given answer naming a variable nothing defines is a typo until shown otherwise.
        if (provided[0] !== undefined) {
            throw unknownAnswerError(provided[0], variables);
        }

        const empty: VarsAskResult = { answered: [], inherited: [], skipped: [], dryRun };

        return { outputs: new IntentOutputs([
                new IntentOutput({ title: "Answering variables" }),
                new IntentOutput({
                    result: new TextBlock(
                        "No recipe in this project defines any variables yet, so there is nothing to ask. Subscribe to a recipe that publishes some, or read a definitions file with --file.",
                    ),
                    style: ReportEntryStyle.Note,
                }),
        ]).withData(empty) };
    }

    const ladder = ladderFor(ctx);
    const only = await resolveSelection(variables, ladder, input, ctx);
    const run = {
        prompter: ctx.prompter,
        reporter: ctx.reporter,
        store,
        hidden,
        dryRun,
        ...(envFile === undefined ? {} : { envFile }),
        yes: input.yes === true,
        ...(deferSettings ? { beforeReporting: reportSettings } : {}),
    };

    // Answers given up front are checked and stored before anything is asked, so what is left is
    // what nobody answered.
    const given = await storeGivenAnswers(preanswers.match(provided, variables), ladder, run);
    const report = await askForMissing(variables, ladder, {
        ...(only === undefined ? {} : { only }),
        ...(input.within === undefined ? {} : { within: new Set(input.within) }),
        skip: given.keys,
        reask: input.all === true,
    }, run);
    const result: VarsAskResult = {
        answered: [...given.stored, ...report.answered],
        inherited: report.inherited.map(({ variable, resolved }) => ({ variable, resolved: variable.definition.secret ? { ...resolved, value: hidden } : resolved })),
        skipped: report.skipped,
        ...(report.defaulted.length === 0
            ? {}
            : { defaulted: report.defaulted.map((variable) => ({ variable, value: displayValue(String(variable.definition.default), variable.definition.secret, hidden) })) }),
        ...(report.wouldAsk.length === 0 ? {} : { wouldAsk: report.wouldAsk }),
        dryRun,
    };

    if (!dryRun && result.answered.some((entry) => entry.outcome !== "not written")) {
        ctx.configChanged();
    }

    const entries =
        result.answered.length > 0 || result.inherited.length > 0 || result.skipped.length > 0 || report.defaulted.length > 0 || report.wouldAsk.length > 0
            ? askReportOutputs(result, hidden)
            : [];

    return { outputs: new IntentOutputs([new IntentOutput({ title: "Answering variables" }), ...entries]).withData(result) };
}

/** `vars.list`, and `sous vars <name>`. */
export async function handleList(input: VarsListInput, ctx: Context): Promise<IntentOutputs<VarsListResult>> {
    const variables = await ctx.services.get("recipe-answers.definitions").list(input.file === undefined ? {} : { file: resolveUserPath(input.file, ctx) });
    const ladder = ladderFor(ctx);
    const hidden = hiddenValue(ctx.services);

    const opening = commandVariables(ctx, { Definitions: definitionsLabel(input.file) });

    if (input.name !== undefined) {
        const details = variablesNamed(variables, input.name, ladder).map((variable) => detailOf(variable, ladder, hidden));
        const shown = details.flatMap((detail) => variableDetailOutputs(detail, hidden, ctx.project?.sousDir));

        return new IntentOutputs([opening, ...shown]).withData({ variables: details });
    }

    const listings = variables.map((variable) => listingOf(variable, ladder, hidden));

    return new IntentOutputs([opening, variableListOutput(listings, hidden)]).withData({ variables: listings });
}

/** `vars.show`. Several matches are settled by `refs.picker` (`--accept-first`). */
export async function handleShow(input: VarsShowInput, ctx: Context): Promise<IntentOutputs<VariableDetail>> {
    const variables = await ctx.services.get("recipe-answers.definitions").list(input.file === undefined ? {} : { file: resolveUserPath(input.file, ctx) });
    const ladder = ladderFor(ctx);
    const matches = variablesNamed(variables, input.name, ladder);
    const hidden = hiddenValue(ctx.services);

    const opening = commandVariables(ctx, { Definitions: definitionsLabel(input.file) });
    const outputsOf = (variable: DefinedVariable): IntentOutputs<VariableDetail> => {
        const detail = detailOf(variable, ladder, hidden);

        return new IntentOutputs([opening, ...variableDetailOutputs(detail, hidden, ctx.project?.sousDir)]).withData(detail);
    };

    if (matches.length === 1) {
        return outputsOf(matches[0]!);
    }

    const picked = await ctx.services.get("refs.picker").pick(
        matches.map((entry) => entry.ref),
        { search: input.name, acceptFirst: input.acceptFirst === true, announce: false, details: [SEE_ALL] },
        ctx,
    );
    const chosen = matches.find((entry) => entry.ref === picked) ?? matches.find((entry) => JSON.stringify(entry.ref) === JSON.stringify(picked)) ?? matches[0]!;

    return outputsOf(chosen);
}

/** `vars.map`. */
export async function handleMap(input: VarsMapInput, ctx: Context): Promise<IntentOutputs<VarsMapResult>> {
    const mappings = ctx.services.get("recipe-answers.mappings");
    const dryRun = input.dryRun === true;

    if (input.remove === true) {
        const { file, changed } = await mappings.remove(input.envName, { dryRun });

        if (changed && !dryRun) {
            ctx.configChanged();
        }

        const removal = changed ? `${dryRun ? "Would remove" : "Removed"} the mapping of ${input.envName} in ${file}.` : `${input.envName} has no mapping in ${file}.`;

        return IntentOutputs.of<VarsMapResult>({ envName: input.envName, file, changed, dryRun }, { summary: removal });
    }

    if (input.target === undefined) {
        throw new InputError("vars.map", [{ path: "target", message: "Name the variable to bind, as 'namespace/recipe/variableName', or pass --remove." }]);
    }

    const target = mappings.formatTarget(mappings.parseTarget(input.target));
    const { file, changed } = await mappings.set(input.envName, mappings.parseTarget(target), { dryRun });

    if (changed && !dryRun) {
        ctx.configChanged();
    }

    return IntentOutputs.of<VarsMapResult>(
        { envName: input.envName, target, file, changed, dryRun },
        { summary: changed ? `${dryRun ? "Would map" : "Mapped"} ${input.envName} to ${target} in ${file}.` : `${input.envName} is already mapped to ${target}.` },
    );
}

/** Every `vars` intent, as registered. */
export const varsIntents: IntentDefinition[] = [
    {
        intent: "vars.ask",
        needsRecipeFiles: true,
        summary: "Answer the variables this project's recipes define, storing each answer in .sous/.env or an env override",
        description:
            "Asks only what is unanswered or no longer fits; --all asks everything again. The name may be a variable, an environment variable name, a recipe, a namespace or a repository. Every question can be answered ahead of time with --answer <name>=<value> or --answers-file.",
        input: jsonSchema<VarsAskInput>({
            type: "object",
            properties: {
                name: { type: "string", description: "What to ask about: a variable, an environment variable name, a recipe, a namespace or a repository" },
                all: { type: "boolean", default: false, description: "Ask every variable again, including the ones already answered" },
                repo: { type: "string", description: "Ask only the variables published by this repository" },
                namespace: { type: "string", description: "Ask only the variables published in this namespace" },
                recipe: { type: "string", description: "Ask only the variables published by this recipe (namespace/recipe)" },
                var: { type: "array", items: { type: "string" }, description: "Ask only this variable" },
                within: { type: "array", items: { type: "string" }, description: "Ask only what the recipes named here (namespace/recipe) still need" },
                acceptFirst: { type: "boolean", default: false, description: "When a name matches several things, take the first one listed" },
                file: FILE_FIELD,
                dryRun: { type: "boolean", default: false, description: "Report what would be asked and written, without writing anything" },
                answer: { type: "array", items: { type: "string" }, description: "Answer a variable ahead of its question, as <name>=<value>" },
                answersFile: { type: "string", description: "Read answers from a YAML, JSON or .env file of name: value pairs" },
                ...overrideScopeFlagsWithNotes(
                    { everyone: "the default for shared variables", me: "the default for local variables and secrets" },
                    {
                        everyone: "Store every answer of this run in .sous/.env, which is committed and shared with everyone on the project",
                        me: "Store every answer of this run in an env override on this machine for this project, in every checkout and worktree",
                        "me-everywhere": "Store every answer of this run in an env override on this machine for every project",
                        "this-checkout": "Store every answer of this run in .sous/.env.local, which is gitignored and stays in this checkout",
                    },
                ),
                saveLocally: { type: "boolean", default: false, description: "The old spelling of --for-this-checkout" },
                saveShared: { type: "boolean", default: false, description: "The old spelling of --for-everyone" },
                yes: { type: "boolean", default: false, description: "Answer yes to storing a secret or machine-specific answer in the committed .sous/.env" },
            },
            additionalProperties: false,
        }),
        cli: {
            command: ["vars", "ask"],
            positional: ["name"],
            examples: [
                "sous vars ask",
                "sous vars ask apiUrl",
                "sous vars ask SOUS_VAR_API_URL",
                "sous vars ask workflow/task-files",
                "sous vars ask workflow --accept-first",
                "sous vars ask --namespace workflow --var apiUrl",
                "sous vars ask --all",
                "sous vars ask --file ./questions.yaml",
                "sous vars ask --answer apiUrl=https://api.example.com",
                "sous vars ask --answers-file ./answers.yaml",
                "sous vars ask --for-this-checkout",
                "sous vars ask apiToken --for-me-everywhere",
            ],
            // `within` is how subscribing asks for the recipes it installed; not a flag for people.
            flags: { within: { hidden: true }, saveLocally: { hidden: true }, saveShared: { hidden: true }, yes: { short: "y", aliases: ["force"] } },
        },
        agent: {
            usage: "Pass every answer with `answer` (name=value pairs) or `answersFile`; questions cannot be asked through MCP unless the client supports elicitation.",
        },
        requiresProject: true,
        handle: handleAsk as unknown as IntentDefinition["handle"],
    },
    {
        intent: "vars.list",
        needsRecipeFiles: true,
        summary: "List every variable this project's recipes define, with its answer",
        input: jsonSchema<VarsListInput>({
            type: "object",
            properties: {
                name: { type: "string", description: "A variable's name, its namespace/recipe.name key, or an environment variable name that answers it, to show in full" },
                file: FILE_FIELD,
            },
            additionalProperties: false,
        }),
        parallel: true,
        cli: {
            command: ["vars", "list"],
            aliases: [["vars", "ls"], ["vars"]],
            positional: ["name"],
            examples: ["sous vars", "sous vars apiUrl", "sous vars list", "sous vars list --file ./questions.yaml"],
        },
        requiresProject: true,
        handle: handleList as unknown as IntentDefinition["handle"],
    },
    {
        intent: "vars.show",
        needsRecipeFiles: true,
        summary: "Show everything about one variable, including how it was answered",
        input: jsonSchema<VarsShowInput>({
            type: "object",
            properties: {
                name: { type: "string", description: "A variable's name, its namespace/recipe.name key, or an environment variable name that answers it" },
                file: FILE_FIELD,
                acceptFirst: { type: "boolean", default: false, description: "When the name matches several variables, take the first one listed" },
            },
            required: ["name"],
            additionalProperties: false,
        }),
        parallel: true,
        cli: {
            command: ["vars", "show"],
            positional: ["name"],
            examples: ["sous vars show apiUrl", "sous vars show workflow/task-files.apiUrl", "sous vars show SOUS_VAR_API_URL"],
        },
        requiresProject: true,
        handle: handleShow as unknown as IntentDefinition["handle"],
    },
    {
        intent: "vars.map",
        needsRecipeFiles: true,
        summary: "Bind an environment variable to one recipe variable, in conf.d/520-var-mappings.jsonc",
        input: jsonSchema<VarsMapInput>({
            type: "object",
            properties: {
                envName: { type: "string", description: "The environment variable name, in upper snake case" },
                target: { type: "string", description: "The variable it answers: namespace/recipe/variableName, optionally repo:-qualified" },
                remove: { type: "boolean", default: false, description: "Remove the mapping instead" },
                dryRun: { type: "boolean", default: false, description: "Report what would change, without writing anything" },
            },
            required: ["envName"],
            additionalProperties: false,
        }),
        changesConfig: true,
        cli: {
            command: ["vars", "map"],
            positional: ["envName", "target"],
            examples: ["sous vars map TEAM_API_URL the-pantry:misc/stuff/apiUrl", "sous vars map TEAM_API_URL --remove"],
        },
        requiresProject: true,
        handle: handleMap as unknown as IntentDefinition["handle"],
    },
];
