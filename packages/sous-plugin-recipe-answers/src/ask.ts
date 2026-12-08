/**
 * Asking for missing answers.
 *
 * A definition is inert. A question is asked only when an active recipe needs a variable and
 * nothing answers it, or when the answer in scope no longer fits the definition. An answer already
 * there is kept and reported with where it came from.
 *
 * Answers are stored in `.sous/.env` for shared ones, committed with the project, and in the env
 * override for this project (`--for-me`) for machine-specific values and every secret, which stays
 * on this machine. An override flag sends every answer of a run to one place instead.
 *
 * Several recipes may define a variable of the same name. Their definitions arrive already combined
 * (`combineSharedNames` in `definitions.ts`), so one question is asked under the strictest of them,
 * naming the other recipes; definitions that could not be combined are asked one recipe at a time,
 * after a note saying why. A version of a recipe whose definition cannot be combined with the
 * version asked is not asked at all: the run warns, and lists it as left unanswered.
 *
 * Questions go through the chain's `Prompter`. Every one is answered by a flag too,
 * `--answer <name>=<value>`; a run that cannot ask fails naming, for each variable, the
 * environment variables that would answer it, most specific first.
 */

import { indicatesEnabled, LogLevel, NonInteractiveError, type Prompter, type Reporter } from "@sous-io/sous-plugin-api";
import { VariablePriority } from "@sous-io/sous-plugin-formats";
import type { VariableDefinition } from "@sous-io/sous-plugin-formats/types";
import { recipeKey } from "./definitions.js";
import { describeSource, ENV_FILE_NAMES, type Ladder, RUNG_LABELS } from "./ladder.js";
import { formatMappingTarget, mappingTargetFor } from "./mappings.js";
import { answerFileFor, displayValue } from "./sources.js";
import type { AnsweredVariable, AnswerFile, ApplicableAnswer, DefinedVariable, LadderCandidate, ResolvedAnswer, VarsAskResult } from "./types.js";
import { allowsEmpty, isEmptyAnswer, validateAnswer } from "./validate.js";

/** Where an answer is stored: which env file, under which name. */
export interface StoragePlan {
    readonly file: AnswerFile;
    readonly envName: string;
}

/** Writing what `vars.ask` stores. Its methods do nothing on a dry run but say where they would write. */
export interface AnswerStore {
    /** The path of an env file; for `override`, the `.env` of the run's override folder. */
    envPath(file: AnswerFile): string;
    /** The path of the mapping file. */
    mappingPath(): string;
    /** Writes one answer. */
    writeAnswer(file: AnswerFile, envName: string, value: string, comment: string): Promise<void>;
    /** Writes one mapping record; returns the file. */
    writeMapping(envName: string, target: string): Promise<string>;
}

/** What one run needs besides the variables and the ladder. */
export interface AskRun {
    readonly prompter: Prompter;
    readonly reporter: Reporter;
    readonly store: AnswerStore;
    /** What a hidden value prints as. */
    readonly hidden: string;
    readonly dryRun: boolean;
    /** The env file every answer of this run goes to (an override flag); unset means each answer's own. */
    readonly envFile?: AnswerFile;
    /** `--yes`: the committed file may receive a secret or machine-specific answer without asking. */
    readonly yes?: boolean;
    /** Called once, before the run reports anything while it runs (a warning, a note, a question). */
    readonly beforeReporting?: () => void;
}

/** How the questions are picked. */
export interface AskOptions {
    /** Only these variables, by key; they are asked even when answered or optional. */
    only?: ReadonlySet<string>;
    /**
     * Only the variables of these recipes (`namespace/recipe`), asked as `sous subscription add`
     * and `sous update` ask: what nothing answers, except that a default that fits answers a
     * variable of standard priority, and a variable of high priority is asked even when optional.
     */
    within?: ReadonlySet<string>;
    /** Variables an answer was given for up front, by key: neither asked nor reported here. */
    skip?: ReadonlySet<string>;
    /** Ask again even when an answer fits. */
    reask?: boolean;
}

/** What one run did, before it is merged with the answers given up front. */
export interface AskReport {
    answered: AnsweredVariable[];
    inherited: Array<{ variable: DefinedVariable; resolved: ResolvedAnswer }>;
    skipped: Array<{ variable: DefinedVariable; reason: string }>;
    /** Variables nothing answers whose default is used; nothing is stored for them. */
    defaulted: DefinedVariable[];
    /** On a dry run with no terminal: what a terminal would be asked. */
    wouldAsk: Array<{ variable: DefinedVariable; current?: string }>;
}

/** The reason a run gives for an optional variable it did not ask. */
export const OPTIONAL_REASON = "no answer yet, and this variable is optional";

/**
 * What a report says after leaving optional variables unanswered: how to answer them. `--all` asks
 * again what is answered too, so the sentence says so.
 */
export const OPTIONAL_HINT = "To answer an optional variable, run 'sous vars ask <name>'. 'sous vars ask --all' asks every variable, including the ones already answered.";

/** What a report says after listing the defaults a run used: that they are not stored, and how to change one. */
export const DEFAULTS_HINT = "A default is not stored as an answer, so a later version of its recipe may change it. To choose your own value, run 'sous vars ask <name>'.";

/** One question to ask, and the value Enter alone would accept. */
interface PlannedQuestion {
    readonly variable: DefinedVariable;
    readonly suggestion?: string;
}

/** "1 answer" or "4 answers". */
function answerCount(count: number): string {
    return count === 1 ? "1 answer" : `${count} answers`;
}

/** The flag that answers one variable. */
export function answeredBy(variable: DefinedVariable): string {
    return `--answer ${variable.definition.name}=<value>`;
}

/**
 * The one sentence reported before any question when a run spans more than one recipe.
 *
 * ```ts
 * askLeadIn([
 *     { key: "workflow/task-files", count: 4, direct: true },
 *     { key: "workflow/sub-agent-delegation", count: 2, direct: false },
 * ]);
 * // -> "workflow/task-files needs 4 answers, and workflow/sub-agent-delegation, which it depends on, needs 2."
 * ```
 */
export function askLeadIn(groups: ReadonlyArray<{ key: string; count: number; direct: boolean }>): string | undefined {
    if (groups.length < 2) {
        return undefined;
    }

    const parts = groups.map((group, index) => {
        const relation = index === 0 || group.direct ? "" : ", which it depends on,";
        const needs = index === 0 ? answerCount(group.count) : String(group.count);

        return `${group.key}${relation} needs ${needs}`;
    });
    const last = parts.pop()!;

    return `${[...parts, `and ${last}`].join(", ")}.`;
}

/**
 * The line reported before one recipe's questions.
 *
 * ```ts
 * recipeOpeningLine("workflow/task-files", 4);
 * // -> "workflow/task-files needs 4 answers before it can be used."
 * ```
 */
export function recipeOpeningLine(key: string, count: number): string {
    return `${key} needs ${answerCount(count)} before it can be used.`;
}

/** The comment written above a newly stored answer. */
export function answerComment(variable: DefinedVariable): string {
    return `Set by sous for ${recipeKey(variable.recipe)}: ${variable.definition.prompt}`;
}

/** The error a run that cannot ask fails with: each variable, and every name that would answer it. */
export function nonInteractiveError(pending: ReadonlyArray<{ variable: DefinedVariable; candidates: readonly LadderCandidate[]; current?: string }>): NonInteractiveError {
    const details: string[] = ["Set one of the environment variables listed under each variable, pass --answer <name>=<value>, or run 'sous vars ask' from a terminal."];

    for (const entry of pending) {
        details.push("", `${entry.variable.definition.name} (${recipeKey(entry.variable.recipe)}): ${entry.variable.definition.prompt}`);

        if (entry.current !== undefined) {
            details.push(`  The value currently in scope does not fit this variable: ${entry.current}`);
        }

        if (entry.variable.separate !== undefined) {
            details.push(`  ${entry.variable.separate} Each recipe needs its own answer.`);
        }

        for (const candidate of entry.candidates) {
            details.push(`  ${candidate.envName}  (${RUNG_LABELS[candidate.rung]})`);
        }
    }

    const first = pending[0]!;
    const question = pending.length === 1 ? first.variable.definition.prompt : `${pending.length} questions about recipe variables`;

    // Exit code 1, as before the refactor: nothing was typed wrong, an answer is just missing.
    const error = new NonInteractiveError(question, pending.length === 1 ? answeredBy(first.variable) : "--answer <name>=<value>", { details, exitCode: 1 });

    // The count says how much is missing, which the generic "sous needed to ask" sentence cannot.
    error.message =
        pending.length === 1
            ? "One variable still needs an answer, and there is no terminal to ask on."
            : `${pending.length} variables still need answers, and there is no terminal to ask on.`;

    return error;
}

/**
 * The recipe a question is asked for, and the other recipes whose definitions of the same name it
 * was combined with.
 *
 * ```ts
 * askedFor(variable); // -> "misc/stuff, also used by misc/other"
 * ```
 */
export function askedFor(variable: DefinedVariable): string {
    const others = variable.separate === undefined ? (variable.requiredBy ?? []) : [];

    return others.length === 0 ? recipeKey(variable.recipe) : `${recipeKey(variable.recipe)}, also used by ${others.map(recipeKey).join(", ")}`;
}

/**
 * The note said before a variable that is asked one recipe at a time, because its definitions
 * could not be combined; `undefined` for any other variable.
 */
export function separateNote(variable: DefinedVariable): string | undefined {
    return variable.separate === undefined ? undefined : `${variable.separate} Each recipe is asked for its own answer, stored under its recipe-scoped name.`;
}

/**
 * The short reason a run's summary gives for a variable it did not ask because another version of
 * its recipe is asked instead; the warning said before it has the whole story.
 *
 * ```ts
 * unanswerableReason(variable); // -> "not asked for support/base 2.0.0, which cannot share an answer with another version of support/base"
 * ```
 */
export function unanswerableReason(variable: DefinedVariable): string {
    const key = recipeKey(variable.recipe);

    return `not asked for ${key} ${variable.recipe.version}, which cannot share an answer with another version of ${key}`;
}

/** The warning for a secret or machine-specific answer headed for the committed env file. */
export function committedFileWarning(variable: DefinedVariable, file: string): string {
    const what = variable.definition.secret ? "a secret" : "machine-specific";
    // A combined definition may be secret or local because of another recipe's definition.
    const who =
        variable.published === undefined || variable.requiredBy === undefined
            ? `${recipeKey(variable.recipe)} declared this variable ${what}`
            : `${recipeKey(variable.recipe)} shares this variable with ${variable.requiredBy.map(recipeKey).join(", ")}, and one of their definitions declares it ${what}`;

    return (
        `${who}, and ${file} is committed to git. An answer stored there enters your ` +
        `project's git history, is pushed with every clone, and is visible to everyone who can read the repository.`
    );
}

/**
 * Where an answer goes: the file an override flag chose for the run, else the file given. Returns
 * false when the answer would reach the committed file against its recipe's wishes and the
 * person answering declined (or `--yes` was not passed and nobody can be asked).
 */
async function allowedFile(variable: DefinedVariable, file: AnswerFile, run: AskRun): Promise<boolean> {
    if (file !== "shared" || run.envFile !== "shared" || answerFileFor(variable.definition) === "shared" || run.yes === true) {
        return true;
    }

    const name = ENV_FILE_NAMES.shared;

    run.reporter.warning(committedFileWarning(variable, `.sous/${name}`));

    return run.prompter.confirm({ message: `Store this answer in .sous/${name} anyway?`, answeredBy: "--yes", default: false });
}

/**
 * Whether an answer left blank skips the question instead of being refused: an optional variable
 * that does not allow an empty answer is left unanswered, and nothing is saved for it (gh-320).
 */
function skipsWhenBlank(definition: VariableDefinition, answer: string): boolean {
    return isEmptyAnswer(answer) && !definition.required && !allowsEmpty(definition);
}

/** Checks a value against a variable's definition, naming its recipe. */
function check(variable: DefinedVariable, value: string) {
    return validateAnswer(variable.definition, value, { recipe: recipeKey(variable.recipe) });
}

/**
 * Stores the answers given up front, each where the asking flow would put it; an answer already in
 * one of the env files is replaced where it lives, so the old value does not keep winning. A value
 * the shell sets is not sous's to rewrite: the answer is stored where it belongs and the result
 * says what covers it.
 *
 * @returns What was stored, and the keys of the variables these answers settled.
 */
export async function storeGivenAnswers(applicable: readonly ApplicableAnswer[], ladder: Ladder, run: AskRun): Promise<{ stored: AnsweredVariable[]; keys: Set<string> }> {
    const stored: AnsweredVariable[] = [];
    const keys = new Set<string>();
    const written = new Set<string>();

    for (const entry of applicable) {
        keys.add(entry.target.key);

        const existing = ladder.resolve(entry.target);
        const fallback: StoragePlan = { file: run.envFile ?? answerFileFor(entry.target.definition), envName: ladder.bareName(entry.target) };
        const plan: StoragePlan =
            run.envFile === undefined && existing !== undefined && (existing.source.file === "local" || existing.source.file === "shared")
                ? { file: existing.source.file, envName: existing.source.envName }
                : fallback;
        const slot = `${plan.file}:${plan.envName}`;

        if (written.has(slot)) {
            continue;
        }

        written.add(slot);

        if (!(await allowedFile(entry.target, plan.file, run))) {
            continue;
        }

        const outcome = run.dryRun ? "not written" : ladder.lookupIn(plan.file, plan.envName) === undefined ? "appended" : "updated";

        if (!run.dryRun) {
            await run.store.writeAnswer(plan.file, plan.envName, entry.value, answerComment(entry.target));
        }

        // Recorded on a dry run too: the rest of the run plans as though it were stored.
        ladder.record(plan.file, plan.envName, entry.value);

        stored.push({
            variable: entry.target,
            envName: plan.envName,
            file: plan.file,
            filePath: run.store.envPath(plan.file),
            value: displayValue(entry.value, entry.target.definition.secret, run.hidden),
            outcome,
            ...(existing === undefined || existing.value === entry.value ? {} : { replaced: displayValue(existing.value, entry.target.definition.secret, run.hidden) }),
            ...(existing?.source.file === "shell" ? { shadowedBy: existing.source.envName } : {}),
        });
    }

    return { stored, keys };
}

/**
 * Walks every definition, keeps the answers that fit, asks for the rest, and stores what it
 * collects. Everything is decided before the first question, so the run can say how many answers
 * each recipe needs first.
 */
export async function askForMissing(variables: readonly DefinedVariable[], ladder: Ladder, options: AskOptions, run: AskRun): Promise<AskReport> {
    const report: AskReport = { answered: [], inherited: [], skipped: [], defaulted: [], wouldAsk: [] };
    let announced = false;
    const announce = (): void => {
        if (!announced) {
            announced = true;
            run.beforeReporting?.();
        }
    };
    const pending: Array<{ variable: DefinedVariable; candidates: readonly LadderCandidate[]; current?: string }> = [];
    const questions: PlannedQuestion[] = [];
    const deferred: DefinedVariable[] = [];
    /** Names an earlier question in this run will write. */
    const plannedNames = new Set<string>();
    const named = options.only !== undefined;
    /** Asked as `sous subscription add` and `sous update` ask (`AskOptions.within`). */
    const subscribing = options.within !== undefined;

    for (const variable of variables) {
        if (options.only !== undefined && !options.only.has(variable.key)) continue;
        if (options.within !== undefined && !options.within.has(recipeKey(variable.recipe))) continue;

        // Another version of this recipe is asked this name instead; this one gets no answer.
        if (variable.unanswerable !== undefined) {
            announce();
            run.reporter.warning(variable.unanswerable);
            report.skipped.push({ variable, reason: unanswerableReason(variable) });
            continue;
        }

        if (options.skip?.has(variable.key) === true) continue;

        const { definition } = variable;
        const diagnosis = ladder.diagnose(variable);
        const existing = diagnosis.resolved;
        const validity = existing === undefined ? undefined : check(variable, existing.value);

        if (existing !== undefined && validity?.ok === true && options.reask !== true && !named) {
            report.inherited.push({ variable, resolved: existing });
            continue;
        }

        // An earlier question in this run will answer one of this variable's names (a definition of
        // the same name, combined with this one), so it is settled once that answer is stored. That
        // holds when the value in scope does not fit either: the earlier question replaces it.
        if ((existing === undefined || validity?.ok === false) && options.reask !== true && !named && diagnosis.candidates.some((candidate) => plannedNames.has(candidate.envName))) {
            deferred.push(variable);
            continue;
        }

        const invalid = existing !== undefined && validity?.ok === false;
        // Named or re-asked variables need an answer of their own, whatever their default.
        const askedAnyway = options.reask === true || named;
        const unanswered = existing === undefined && !askedAnyway;
        // Priority is read only while subscribing or updating; a plain run asks as it always has.
        const high = subscribing && definition.priority === VariablePriority.High;
        const defaultFits = definition.default !== undefined && check(variable, String(definition.default)).ok;

        // While subscribing or updating, a default that fits answers a variable of standard priority,
        // as it does in a build.
        if (unanswered && subscribing && !high && defaultFits) {
            report.defaulted.push(variable);
            continue;
        }

        const mustAsk = invalid || (existing === undefined && (definition.required || high)) || askedAnyway;

        if (!mustAsk) {
            report.skipped.push({ variable, reason: OPTIONAL_REASON });
            continue;
        }

        // Without a terminal, a default that fits answers the variable, as it does in a build, and an
        // optional variable is left unanswered even when its priority is high.
        if (!run.prompter.interactive && unanswered && defaultFits) {
            report.defaulted.push(variable);
            continue;
        }

        if (!run.prompter.interactive && unanswered && !definition.required) {
            report.skipped.push({ variable, reason: OPTIONAL_REASON });
            continue;
        }

        // A dry run with nobody to ask lists the question instead of failing for want of an answer.
        if (!run.prompter.interactive && run.dryRun) {
            report.wouldAsk.push({ variable, ...(validity?.ok === false ? { current: validity.message } : {}) });
            continue;
        }

        if (!run.prompter.interactive) {
            pending.push({ variable, candidates: diagnosis.candidates, ...(validity?.ok === false ? { current: validity.message } : {}) });
            continue;
        }

        const suggestion = existing !== undefined && validity?.ok === true ? existing.value : definition.default !== undefined ? String(definition.default) : undefined;

        plannedNames.add(ladder.bareName(variable));
        questions.push({ variable, ...(suggestion === undefined ? {} : { suggestion }) });
    }

    if (pending.length > 0) {
        throw nonInteractiveError(pending);
    }

    if (questions.length > 0) {
        announce();
    }

    // Said once per name, before any question, so the separate questions are no surprise.
    for (const note of new Set(questions.map((question) => separateNote(question.variable)))) {
        if (note !== undefined) {
            run.reporter.note(note);
        }
    }

    const groups = groupQuestions(questions);
    const leadIn = askLeadIn(groups.map((group) => ({ key: group.key, count: group.questions.length, direct: group.direct })));

    if (leadIn !== undefined) {
        run.reporter.note(leadIn);
    }

    for (const group of groups) {
        run.reporter.note(recipeOpeningLine(group.key, group.questions.length));

        for (const [position, question] of group.questions.entries()) {
            await runQuestion(question, { index: position + 1, total: group.questions.length }, ladder, run, report);
        }
    }

    // A variable another answer was expected to cover: inherited if it now is, else asked alone.
    for (const variable of deferred) {
        const resolved = ladder.resolve(variable);

        if (resolved !== undefined && check(variable, resolved.value).ok) {
            report.inherited.push({ variable, resolved });
            continue;
        }

        announce();
        run.reporter.note(recipeOpeningLine(recipeKey(variable.recipe), 1));
        await runQuestion({ variable }, { index: 1, total: 1 }, ladder, run, report);
    }

    return report;
}

/** The questions of each recipe, in the order they arrived. */
function groupQuestions(questions: readonly PlannedQuestion[]): Array<{ key: string; direct: boolean; questions: PlannedQuestion[] }> {
    const groups = new Map<string, { key: string; direct: boolean; questions: PlannedQuestion[] }>();

    for (const question of questions) {
        const key = recipeKey(question.variable.recipe);
        const group = groups.get(key);

        if (group === undefined) {
            groups.set(key, { key, direct: question.variable.recipe.direct !== false, questions: [question] });
        } else {
            group.questions.push(question);
        }
    }

    return [...groups.values()];
}

/**
 * Asks the one question a variable's type calls for: a pick for an enum, yes or no for a boolean,
 * free text otherwise.
 */
async function askByType(definition: VariableDefinition, variable: DefinedVariable, suggestion: string | undefined, prompter: Prompter): Promise<string> {
    const by = answeredBy(variable);

    if (definition.type === "enum") {
        const options = definition.validate?.enum ?? [];
        const index = suggestion === undefined ? -1 : options.indexOf(suggestion);

        return prompter.askChoice({
            message: definition.prompt,
            answeredBy: by,
            choices: options.map((option) => ({ label: option, value: option })),
            ...(index === -1 ? {} : { defaultIndex: index }),
        });
    }

    if (definition.type === "boolean") {
        const current = suggestion ?? String(definition.default ?? "");

        return String(await prompter.confirm({ message: definition.prompt, answeredBy: by, default: indicatesEnabled(current, false) === true }));
    }

    return prompter.askValue({
        message: definition.prompt,
        answeredBy: by,
        validate: (value) => {
            // Enter with nothing typed skips an optional question that does not allow an empty answer.
            if (skipsWhenBlank(definition, value)) {
                return undefined;
            }

            const result = check(variable, value);

            return result.ok ? undefined : result.message;
        },
        ...(suggestion === undefined ? {} : { default: suggestion }),
        ...(definition.secret ? { secret: true } : {}),
    });
}

/** Asks one question, stores the answer, and reports what was stored and where. */
async function runQuestion(question: PlannedQuestion, place: { index: number; total: number }, ladder: Ladder, run: AskRun, report: AskReport): Promise<void> {
    const { variable } = question;
    const { definition } = variable;
    const plan: StoragePlan = { file: run.envFile ?? answerFileFor(definition), envName: ladder.bareName(variable) };

    if (!(await allowedFile(variable, plan.file, run))) {
        report.skipped.push({ variable, reason: `not stored in .sous/${ENV_FILE_NAMES.shared}, which is committed to git` });

        return;
    }

    run.reporter.question({
        index: place.index,
        total: place.total,
        name: definition.name,
        ...(definition.description === undefined ? {} : { description: definition.description }),
        ...(definition.example === undefined ? {} : { example: String(definition.example) }),
        recipe: askedFor(variable),
        storedIn: run.store.envPath(plan.file),
        storedAs: plan.envName,
    });

    const answer = await askByType(definition, variable, question.suggestion, run.prompter);

    if (skipsWhenBlank(definition, answer)) {
        report.skipped.push({ variable, reason: OPTIONAL_REASON });
        run.reporter.note(`Nothing was typed, so ${definition.name} is left unanswered and nothing is saved.`);

        return;
    }

    const checked = check(variable, answer);

    if (!checked.ok) {
        report.skipped.push({ variable, reason: checked.message });

        return;
    }

    const stored = await storeAnswer(variable, String(checked.value), plan, ladder, run);

    report.answered.push(stored);
    run.reporter.variables(
        [
            { label: "Answer", value: `${stored.envName}=${stored.value}` },
            { label: run.dryRun ? "Would be saved to" : "Saved to", value: stored.filePath },
        ],
        undefined,
        LogLevel.Notice,
    );
}

/**
 * Stores one answer under its plan. When the name it would be stored under already holds a value
 * that does not fit, a mapping record under the recipe-scoped name is offered instead of an
 * overwrite (taken without asking when the run cannot ask).
 */
async function storeAnswer(variable: DefinedVariable, value: string, plan: StoragePlan, ladder: Ladder, run: AskRun): Promise<AnsweredVariable> {
    let envName = plan.envName;
    let mapping: AnsweredVariable["mapping"];
    const occupant = ladder.lookup(envName);

    // An empty value the definition does not allow counts as no answer, so it is simply replaced.
    if (occupant !== undefined && !isEmptyAnswer(occupant.value) && !check(variable, occupant.value).ok) {
        const scoped = ladder.recipeScopedName(variable);
        const target = formatMappingTarget(mappingTargetFor(variable));
        const useMapping = run.prompter.interactive
            ? await run.prompter.askChoice({
                  message: `${envName} already holds a value that does not fit ${variable.definition.name}. Where should this answer go?`,
                  choices: [
                      { label: `${scoped}, with a mapping record (recommended)`, value: true },
                      { label: `${envName}, replacing what is there`, value: false },
                  ],
              })
            : true;

        if (useMapping) {
            envName = scoped;
            mapping = { envName: scoped, target, filePath: run.dryRun ? run.store.mappingPath() : await run.store.writeMapping(scoped, target) };
            ladder.addMapping(scoped, target);
        }
    }

    const outcome = run.dryRun ? "not written" : ladder.lookupIn(plan.file, envName) === undefined ? "appended" : "updated";

    if (!run.dryRun) {
        await run.store.writeAnswer(plan.file, envName, value, answerComment(variable));
        ladder.record(plan.file, envName, value);
    }

    // A value the shell sets may still win over the one just stored; the result says so.
    const winner = ladder.resolve(variable);
    const shadowedBy = winner?.source.file === "shell" && (winner.source.envName !== envName || winner.value !== value) ? winner.source.envName : undefined;

    return {
        variable,
        envName,
        file: plan.file,
        filePath: run.store.envPath(plan.file),
        value: displayValue(value, variable.definition.secret, run.hidden),
        outcome,
        ...(mapping === undefined ? {} : { mapping }),
        ...(shadowedBy === undefined ? {} : { shadowedBy }),
    };
}

/** One line of a run's report, standing for every recipe that shares it. */
export interface ReportedOnce<T> {
    readonly entry: T;
    /** Each recipe the line stands for (`namespace/recipe`), in the order they came. */
    readonly recipes: readonly string[];
    /** Whether the recipes should be named: several share the line, or another line has the same name. */
    readonly named: boolean;
}

/**
 * Entries that say the same thing about one variable name, once each: recipes defining the same
 * name share one answer, so their entries would repeat one line (gh-204 bug 48). `sameness` says
 * what makes two entries the same line besides the name.
 *
 * ```ts
 * reportedOnce([memoryRoot of misc/a, memoryRoot of misc/b], (entry) => entry.reason);
 * // -> [{ entry: memoryRoot of misc/a, recipes: ["misc/a", "misc/b"], named: true }]
 * ```
 */
export function reportedOnce<T extends { readonly variable: DefinedVariable }>(entries: readonly T[], sameness: (entry: T) => string): Array<ReportedOnce<T>> {
    const lines = new Map<string, { entry: T; recipes: string[] }>();
    const linesPerName = new Map<string, number>();

    for (const entry of entries) {
        const name = entry.variable.definition.name;
        const key = JSON.stringify([name, sameness(entry)]);
        const recipe = recipeKey(entry.variable.recipe);
        const line = lines.get(key);

        if (line === undefined) {
            lines.set(key, { entry, recipes: [recipe] });
            linesPerName.set(name, (linesPerName.get(name) ?? 0) + 1);
        } else if (!line.recipes.includes(recipe)) {
            line.recipes.push(recipe);
        }
    }

    return [...lines.values()].map(({ entry, recipes }) => ({ entry, recipes, named: recipes.length > 1 || (linesPerName.get(entry.variable.definition.name) ?? 0) > 1 }));
}

/** What makes two answers already in scope the same line: the name and value that answered them. */
export function inheritedSameness(entry: VarsAskResult["inherited"][number]): string {
    return JSON.stringify([entry.resolved.source.envName, entry.resolved.source.file, entry.resolved.value]);
}

/**
 * The summary of a run, in plain lines: what was stored, what was already answered (always shown,
 * with where it came from, so an answer from elsewhere is never a surprise) and what was left.
 */
export function askSummary(result: VarsAskResult, hidden: string): string[] {
    const lines: string[] = [];

    if (result.inherited.length > 0) {
        lines.push("Answers already in scope:");

        for (const { entry, recipes, named } of reportedOnce(result.inherited, inheritedSameness)) {
            const shown = displayValue(entry.resolved.value, entry.variable.definition.secret, hidden);
            const usedBy = named ? `; used by ${recipes.join(", ")}` : "";

            lines.push(`  ${entry.variable.definition.name}  ${shown}  (from ${describeSource(entry.resolved.source)}${usedBy})`);
        }

        lines.push("");
    }

    if (result.answered.length > 0) {
        lines.push(result.dryRun ? "Answers that would be stored:" : "Answers stored:");

        for (const entry of result.answered) {
            lines.push(`  ${entry.variable.definition.name}  ${entry.value}  (${entry.envName} in ${entry.file === "override" ? entry.filePath : ENV_FILE_NAMES[entry.file]})`);

            if (entry.mapping !== undefined) {
                lines.push(`    mapped to ${entry.mapping.target} in the conf.d layer`);
            }

            if (entry.replaced !== undefined) {
                lines.push(`    ${result.dryRun ? "replacing" : "replaced"} the answer already there: ${entry.replaced}`);
            }

            if (entry.shadowedBy !== undefined) {
                lines.push(`    ${entry.shadowedBy} is set in your shell environment and answers this variable first; unset it for the stored answer to take effect`);
            }
        }

        lines.push("");
    }

    if (result.skipped.length > 0) {
        lines.push("Left unanswered:");

        for (const { entry, recipes, named } of reportedOnce(result.skipped, (skipped) => skipped.reason)) {
            lines.push(`  ${entry.variable.definition.name}  ${entry.reason}${named ? ` (used by ${recipes.join(", ")})` : ""}`);
        }

        if (result.skipped.some((entry) => entry.reason === OPTIONAL_REASON)) {
            lines.push(OPTIONAL_HINT);
        }

        lines.push("");
    }

    if (result.defaulted !== undefined && result.defaulted.length > 0) {
        lines.push("Defaults used:");

        for (const { entry, recipes, named } of reportedOnce(result.defaulted, (defaulted) => defaulted.value)) {
            lines.push(`  ${entry.variable.definition.name}  ${entry.value}${named ? `  (used by ${recipes.join(", ")})` : ""}`);
        }

        lines.push(DEFAULTS_HINT, "");
    }

    if (result.wouldAsk !== undefined && result.wouldAsk.length > 0) {
        lines.push("Questions that would be asked:");

        for (const entry of result.wouldAsk) {
            lines.push(`  ${entry.variable.definition.name}  ${entry.variable.definition.prompt}  (${recipeKey(entry.variable.recipe)}; answer it with ${answeredBy(entry.variable)})`);
        }

        lines.push("");
    }

    if (lines.length === 0) {
        lines.push("Every variable in play already has an answer that fits its definition.");
    }

    while (lines.at(-1) === "") {
        lines.pop();
    }

    return lines;
}
