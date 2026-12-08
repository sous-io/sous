import { BufferedReporter, NonInteractiveError, nonInteractivePrompter, nullReporter, ReportEntryStyle, type Prompter, scriptedPrompter, type VariableSet } from "@sous-io/sous-plugin-api";
import { describe, expect, it } from "vitest";
import { activeRecipe, definition, ladder, pinnedRecipe, silentPrompter, variable } from "../test/stand-ins.js";
import { VariablePriority } from "@sous-io/sous-plugin-formats";
import { type AnswerStore, askForMissing, askLeadIn, type AskRun, askSummary, nonInteractiveError, recipeOpeningLine, storeGivenAnswers } from "./ask.js";
import { definitionsFromRecipes } from "./definitions.js";
import type { Ladder } from "./ladder.js";
import { matchAnswers } from "./preanswers.js";
import type { AnswerFile, DefinedVariable } from "./types.js";

/** A store that keeps what is written. */
function memoryStore(): AnswerStore & { answers: Array<[AnswerFile, string, string]>; mappings: Array<[string, string]> } {
    const answers: Array<[AnswerFile, string, string]> = [];
    const mappings: Array<[string, string]> = [];

    return {
        answers,
        mappings,
        envPath: (file) => (file === "local" ? "/p/.sous/.env.local" : file === "override" ? "/home/.sous/overrides/projects/p/.env" : "/p/.sous/.env"),
        mappingPath: () => "/p/.sous/conf.d/520-var-mappings.jsonc",
        writeAnswer: async (file, envName, value) => {
            answers.push([file, envName, value]);
        },
        writeMapping: async (envName, target) => {
            mappings.push([envName, target]);

            return "/p/.sous/conf.d/520-var-mappings.jsonc";
        },
    };
}

/** A run over a prompter, writing to a memory store. */
function run(prompter: Prompter = silentPrompter, dryRun = false, reporter = nullReporter as AskRun["reporter"]) {
    const store = memoryStore();

    return { store, run: { prompter, reporter, store, hidden: "(hidden)", dryRun } satisfies AskRun };
}

/** Stores answers given up front. */
async function give(variables: DefinedVariable[], answers: Record<string, string>, subject: Ladder, dryRun = false, envFile?: AnswerFile) {
    const given = run(envFile === undefined ? silentPrompter : nonInteractivePrompter, dryRun);

    if (envFile !== undefined) {
        Object.assign(given.run, { envFile });
    }

    const provided = Object.entries(answers).map(([name, value]) => ({ name, value, from: "--answer" }));
    const result = await storeGivenAnswers(matchAnswers(provided, variables), subject, given.run);

    return { ...result, store: given.store };
}

describe("askLeadIn()", () => {
    /**
     * It should name each recipe and its count, marking one that came as a dependency.
     *
     * askLeadIn([{ key: "a", count: 4, direct: true }, { key: "b", count: 2, direct: false }]);
     * // -> "a needs 4 answers, and b, which it depends on, needs 2."
     */
    it("should name every recipe, its count, and how it got here", () => {
        expect(
            askLeadIn([
                { key: "workflow/task-files", count: 4, direct: true },
                { key: "workflow/sub-agent-delegation", count: 2, direct: false },
            ]),
        ).toBe("workflow/task-files needs 4 answers, and workflow/sub-agent-delegation, which it depends on, needs 2.");
    });

    /** One recipe needs no lead-in. */
    it("should produce nothing for a single recipe", () => {
        expect(askLeadIn([{ key: "workflow/task-files", count: 4, direct: true }])).toBeUndefined();
    });
});

describe("recipeOpeningLine()", () => {
    /** It should use the right noun for the count. */
    it("should count answers with the right noun", () => {
        expect(recipeOpeningLine("workflow/task-files", 4)).toBe("workflow/task-files needs 4 answers before it can be used.");
        expect(recipeOpeningLine("workflow/task-files", 1)).toBe("workflow/task-files needs 1 answer before it can be used.");
    });
});

describe("storeGivenAnswers()", () => {
    /** A given answer should go where the asking flow would put it: its declared name, its file. */
    it("should store a given answer in the file its scope asks for", async () => {
        const { stored, keys, store } = await give([variable()], { apiUrl: "https://x.test" }, ladder());

        expect([...keys]).toEqual(["misc/stuff.apiUrl"]);
        expect(stored[0]).toMatchObject({ envName: "SOUS_VAR_API_URL", file: "shared", outcome: "appended", filePath: "/p/.sous/.env" });
        expect(store.answers).toEqual([["shared", "SOUS_VAR_API_URL", "https://x.test"]]);
    });

    /** A secret should go to the env override for this project (`--for-me`), and never be echoed. */
    it("should store a secret in the env override for this project", async () => {
        const { stored, store } = await give([variable({ name: "apiToken", secret: true, scope: "local" })], { apiToken: "t0ken" }, ladder());

        expect(stored[0]).toMatchObject({ file: "override", value: "(hidden)", filePath: "/home/.sous/overrides/projects/p/.env" });
        expect(store.answers).toEqual([["override", "SOUS_VAR_API_TOKEN", "t0ken"]]);
    });

    /** An answer already stored should be replaced where it lives, and the result should say so. */
    it("should overwrite an answer that is already stored, and say so", async () => {
        const { stored, store } = await give([variable()], { apiUrl: "https://new.test" }, ladder({ shared: { SOUS_VAR_MISC_STUFF_API_URL: "https://old.test" } }));

        expect(stored[0]).toMatchObject({ envName: "SOUS_VAR_MISC_STUFF_API_URL", replaced: "https://old.test", outcome: "updated" });
        expect(store.answers).toEqual([["shared", "SOUS_VAR_MISC_STUFF_API_URL", "https://new.test"]]);
    });

    /** A shell variable that outranks the stored answer should be named. */
    it("should name a shell variable that outranks the stored answer", async () => {
        const { stored, store } = await give([variable()], { apiUrl: "https://new.test" }, ladder({ shell: { SOUS_VAR_API_URL: "https://shell.test" } }));

        expect(stored[0]!.shadowedBy).toBe("SOUS_VAR_API_URL");
        expect(store.answers).toEqual([["shared", "SOUS_VAR_API_URL", "https://new.test"]]);
    });

    /** Every answer should be checked before any is written. */
    it("should refuse an answer that does not fit its definition, writing nothing", async () => {
        const variables = [variable({ type: "url" }), variable({ name: "taskFileRoot", type: "path" })];

        await expect(give(variables, { taskFileRoot: ".sous/tasks", apiUrl: "not-a-url" }, ladder())).rejects.toMatchObject({
            details: expect.arrayContaining(["apiUrl must be a URL, including its scheme (for example 'https://example.com').", "For example: https://api.example.com"]),
        });
    });

    /** A dry run should write nothing, but plan as though the answer were stored. */
    it("should write nothing on a dry run", async () => {
        const subject = ladder();
        const { stored, store } = await give([variable()], { apiUrl: "https://x.test" }, subject, true);

        expect(stored[0]!.outcome).toBe("not written");
        expect(store.answers).toEqual([]);
        expect(subject.lookupIn("shared", "SOUS_VAR_API_URL")).toBe("https://x.test");
    });
});

describe("askForMissing()", () => {
    /** An answer that fits should be kept, and nothing asked. */
    it("should inherit an answer that fits", async () => {
        const { run: io } = run();
        const report = await askForMissing([variable()], ladder({ shared: { SOUS_VAR_API_URL: "https://x" } }), {}, io);

        expect(report.inherited).toHaveLength(1);
        expect(report.answered).toEqual([]);
    });

    /** An optional variable with no answer should be left, with the reason. */
    it("should skip an optional variable", async () => {
        const report = await askForMissing([variable({ required: false })], ladder(), {}, run().run);

        expect(report.skipped[0]!.reason).toBe("no answer yet, and this variable is optional");
    });

    /**
     * A run that cannot ask should fail naming, for each variable, every environment name that
     * would answer it and the flag that answers it.
     */
    it("should fail without a terminal, naming the flag and every name", async () => {
        const error = await askForMissing([variable()], ladder(), {}, run().run).catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(NonInteractiveError);
        expect((error as NonInteractiveError).answeredBy).toBe("--answer apiUrl=<value>");
        expect((error as NonInteractiveError).message).toBe("One variable still needs an answer, and there is no terminal to ask on.");
        expect((error as NonInteractiveError).exitCode).toBe(1);
        expect((error as NonInteractiveError).details).toEqual(
            expect.arrayContaining(["apiUrl (misc/stuff): Which API?", "  SOUS_VAR_MISC_STUFF_API_URL  (recipe scope)", "  SOUS_VAR_API_URL  (shared scope)"]),
        );
    });

    /**
     * Without a terminal, a required variable with a default that fits should take the default, as a
     * build does, instead of failing (core/sous-skills' skillsRoot).
     *
     * askForMissing([skillsRoot required, default "prompts/skills"], emptyLadder, {}, noTerminal);
     * // -> defaulted: [skillsRoot]; nothing skipped, nothing stored
     */
    it("should use a required variable's default without a terminal", async () => {
        const { run: io, store } = run();
        const report = await askForMissing([variable({ name: "skillsRoot", default: "prompts/skills" })], ladder(), {}, io);

        expect(report.defaulted.map((entry) => entry.definition.name)).toEqual(["skillsRoot"]);
        expect(report.skipped).toEqual([]);
        expect(store.answers).toEqual([]);
    });

    /**
     * A variable named on the command line still needs an answer of its own, so its default does not
     * settle it without a terminal.
     *
     * askForMissing([skillsRoot with a default], emptyLadder, { only: {skillsRoot} }, noTerminal);
     * // -> throws NonInteractiveError
     */
    it("should still fail without a terminal for a named variable with a default", async () => {
        const subject = variable({ name: "skillsRoot", default: "prompts/skills" });
        const error = await askForMissing([subject], ladder(), { only: new Set([subject.key]) }, run().run).catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(NonInteractiveError);
    });

    /**
     * With a terminal, the default should be offered rather than taken silently.
     *
     * askForMissing([skillsRoot with a default], emptyLadder, {}, terminal answering "");
     * // -> asked once
     */
    it("should still ask at a terminal, offering the default", async () => {
        const prompter = scriptedPrompter(["prompts/skills"]);
        const report = await askForMissing([variable({ name: "skillsRoot", default: "prompts/skills" })], ladder(), {}, run(prompter).run);

        expect(prompter.asked).toEqual(["Which API?"]);
        expect(report.answered).toHaveLength(1);
    });

    /** A value that no longer fits should be named in that failure. */
    it("should name a value in scope that no longer fits", () => {
        const error = nonInteractiveError([{ variable: variable(), candidates: [], current: "apiUrl must not be empty." }]);

        expect(error.details).toContain("  The value currently in scope does not fit this variable: apiUrl must not be empty.");
    });

    /** Questions should be asked through the prompter by type, and the answers stored. */
    it("should ask through the prompter and store each answer", async () => {
        const prompter = scriptedPrompter(["https://typed.example.com", "beta", true]);
        const reporter = new BufferedReporter();
        const { run: io, store } = run(prompter, false, reporter);
        const variables = [
            variable(),
            variable({ name: "channel", type: "enum", validate: { enum: ["alpha", "beta"] } }),
            variable({ name: "verbose", type: "boolean" }, { name: "other", direct: false }),
        ];

        const report = await askForMissing(variables, ladder(), {}, io);

        expect(prompter.asked).toEqual(["Which API?", "Which API?", "Which API?"]);
        expect(store.answers).toEqual([
            ["shared", "SOUS_VAR_API_URL", "https://typed.example.com"],
            ["shared", "SOUS_VAR_CHANNEL", "beta"],
            ["shared", "SOUS_VAR_VERBOSE", "true"],
        ]);
        expect(report.answered.map((entry) => entry.outcome)).toEqual(["appended", "appended", "appended"]);
        expect(reporter.at("notice")).toEqual(
            expect.arrayContaining([
                "misc/stuff needs 2 answers, and misc/other, which it depends on, needs 1.",
                "misc/stuff needs 2 answers before it can be used.",
                "Question 1 of 2: apiUrl",
            ]),
        );
        expect(reporter.styled(ReportEntryStyle.Question)[0]?.details).toMatchObject({ index: 1, total: 2, name: "apiUrl", recipe: "misc/stuff" });
        expect((reporter.styled(ReportEntryStyle.VariableList)[0]?.message as VariableSet).entries).toEqual([
            { label: "Answer", value: "SOUS_VAR_API_URL=https://typed.example.com" },
            { label: "Saved to", value: "/p/.sous/.env" },
        ]);
    });

    /**
     * A boolean question should offer the stored answer as its default, read with
     * `indicatesEnabled`, whichever spelling stored it.
     *
     * SOUS_VAR_VERBOSE=enabled, asked again -> the question defaults to yes
     */
    it("should default a boolean question to the stored answer in any spelling", async () => {
        const defaults: Array<boolean | undefined> = [];
        const prompter: Prompter = { ...silentPrompter, interactive: true, confirm: async (question) => (defaults.push(question.default), true) };
        const verbose = variable({ name: "verbose", type: "boolean" });

        for (const stored of ["enabled", "Off"]) {
            await askForMissing([verbose], ladder({ shared: { SOUS_VAR_VERBOSE: stored } }), { only: new Set(["misc/stuff.verbose"]) }, run(prompter).run);
        }

        expect(defaults).toEqual([true, false]);
    });

    /** A name the user picked should be asked even when answered, and --all asks everything. */
    it("should ask a named variable, and every one with reask", async () => {
        const subject = ladder({ shared: { SOUS_VAR_API_URL: "https://old" } });
        const named = await askForMissing([variable()], subject, { only: new Set(["misc/stuff.apiUrl"]) }, run(scriptedPrompter(["https://new"])).run);

        expect(named.answered[0]).toMatchObject({ envName: "SOUS_VAR_API_URL", outcome: "updated" });

        const all = await askForMissing([variable()], ladder({ shared: { SOUS_VAR_API_URL: "https://old" } }), { reask: true }, run(scriptedPrompter(["https://again"])).run);

        expect(all.answered).toHaveLength(1);
    });

    /** Two recipes sharing a name should be asked once; the second inherits the first's answer. */
    it("should ask a shared name once", async () => {
        const prompter = scriptedPrompter(["https://once"]);
        const report = await askForMissing([variable(), variable({}, { name: "other" })], ladder(), {}, run(prompter).run);

        expect(prompter.asked).toHaveLength(1);
        expect(report.inherited.map((entry) => entry.variable.key)).toEqual(["misc/other.apiUrl"]);
    });

    /**
     * A secret, local definition paired with another recipe's plain, shared one should be asked
     * once, as a secret, and stored in the env override for this project; the question names the
     * other recipe.
     */
    it("should ask a combined secret once and store it in the env override", async () => {
        const prompter = scriptedPrompter(["t0ken"]);
        const reporter = new BufferedReporter();
        const { run: io, store } = run(prompter, false, reporter);
        const variables = definitionsFromRecipes([
            activeRecipe("misc/stuff", [definition({ name: "apiToken" })]),
            activeRecipe("misc/other", [definition({ name: "apiToken", secret: true, scope: "local" })]),
        ]);

        const report = await askForMissing(variables, ladder(), {}, io);

        expect(prompter.asked).toHaveLength(1);
        expect(store.answers).toEqual([["override", "SOUS_VAR_API_TOKEN", "t0ken"]]);
        expect(report.answered[0]).toMatchObject({ file: "override", value: "(hidden)" });
        expect(report.inherited.map((entry) => entry.variable.key)).toEqual(["misc/other.apiToken"]);
        expect(reporter.styled(ReportEntryStyle.Question)[0]?.details).toMatchObject({ recipe: "misc/stuff, also used by misc/other" });
    });

    /**
     * Definitions that cannot be combined should be asked one recipe at a time, each stored under
     * its recipe-scoped name, after a note saying why.
     */
    it("should ask each recipe separately when the definitions cannot be combined", async () => {
        const prompter = scriptedPrompter(["8080", "main"]);
        const reporter = new BufferedReporter();
        const { run: io, store } = run(prompter, false, reporter);
        const variables = definitionsFromRecipes([
            activeRecipe("misc/stuff", [definition({ name: "port", type: "number" })]),
            activeRecipe("misc/other", [definition({ name: "port", type: "string" })]),
        ]);

        await askForMissing(variables, ladder(), {}, io);

        expect(prompter.asked).toHaveLength(2);
        expect(store.answers).toEqual([
            ["shared", "SOUS_VAR_MISC_STUFF_PORT", "8080"],
            ["shared", "SOUS_VAR_MISC_OTHER_PORT", "main"],
        ]);
        expect(reporter.at("notice")).toContain(
            "misc/stuff defines port as a number, and misc/other defines it as a string, so no answer fits both. Each recipe is asked for its own answer, stored under its recipe-scoped name.",
        );
    });

    /**
     * A version of a recipe whose definition cannot be combined with the version asked should not
     * be asked: the run warns, naming both versions, their holders and the reason, and lists it as
     * left unanswered. Only the shared version's answer is stored.
     *
     * support/base 1.0.0 (lib/one): tone (string), 2.0.0 (lib/two): tone (number)
     * // -> one question; warning "The variable tone of support/base 2.0.0 cannot be answered alongside support/base 1.0.0, ..."
     */
    it("should not ask a version of a recipe that cannot share an answer with the version asked", async () => {
        const prompter = scriptedPrompter(["warm"]);
        const reporter = new BufferedReporter();
        const { run: io, store } = run(prompter, false, reporter);
        const variables = definitionsFromRecipes([
            pinnedRecipe([definition({ name: "tone" })], [{ holder: "lib/two", version: "2.0.0", variables: [definition({ name: "tone", type: "number" })] }]),
        ]);

        const report = await askForMissing(variables, ladder(), {}, io);
        const warning = reporter.at("warning").join("\n");

        expect(prompter.asked).toHaveLength(1);
        expect(store.answers).toEqual([["shared", "SOUS_VAR_TONE", "warm"]]);
        expect(warning).toContain("The variable tone of support/base 2.0.0 cannot be answered alongside support/base 1.0.0");
        expect(warning).toContain("support/base 2.0.0 is used by lib/two, and support/base 1.0.0 by lib/one.");
        expect(warning).toContain("support/base 1.0.0 defines tone as a string, and support/base 2.0.0 defines it as a number, so no answer fits both.");
        expect(report.skipped.map((entry) => [entry.variable.recipe.version, entry.reason])).toEqual([
            ["2.0.0", "not asked for support/base 2.0.0, which cannot share an answer with another version of support/base"],
        ]);
    });

    /**
     * Without a terminal, a version that is not asked should not count as a missing answer, and an
     * answer given up front should not be checked against its definition.
     *
     * sous vars ask --answer tone=warm --non-interactive  // -> stored once, no error
     */
    it("should not need an answer for a version that is not asked", async () => {
        const variables = definitionsFromRecipes([
            pinnedRecipe([definition({ name: "tone" })], [{ holder: "lib/two", version: "2.0.0", variables: [definition({ name: "tone", type: "number" })] }]),
        ]);
        const subject = ladder();
        const given = await give(variables, { tone: "warm" }, subject);
        const { run: io } = run(nonInteractivePrompter);

        await expect(askForMissing(variables, subject, { skip: given.keys }, io)).resolves.toMatchObject({ answered: [] });
        expect(given.store.answers).toEqual([["shared", "SOUS_VAR_TONE", "warm"]]);
    });

    /**
     * Two versions of one recipe that combine with each other, asked apart from another recipe,
     * should get one question under the recipe-scoped name, which answers both.
     */
    it("should ask the combined versions of one recipe once when another recipe is asked separately", async () => {
        const prompter = scriptedPrompter(["calm", "5"]);
        const { run: io, store } = run(prompter);
        const variables = definitionsFromRecipes([
            activeRecipe("misc/other", [definition({ name: "tone" })]),
            pinnedRecipe(
                [definition({ name: "tone", type: "number", validate: { min: 1 } })],
                [{ holder: "lib/two", version: "2.0.0", variables: [definition({ name: "tone", type: "number", validate: { max: 9 } })] }],
            ),
        ]);

        const report = await askForMissing(variables, ladder(), {}, io);

        expect(prompter.asked).toHaveLength(2);
        expect(store.answers).toEqual([
            ["shared", "SOUS_VAR_MISC_OTHER_TONE", "calm"],
            ["shared", "SOUS_VAR_SUPPORT_BASE_TONE", "5"],
        ]);
        expect(report.inherited.map((entry) => entry.variable.recipe.version)).toEqual(["2.0.0"]);
    });

    /**
     * A stored answer should be checked against the combination, not only the first definition;
     * here the old value is replaced where it is (the second scripted answer picks "replace").
     */
    it("should re-ask when a stored answer fails another recipe's definition", async () => {
        const prompter = scriptedPrompter(["beta", false]);
        const { run: io, store } = run(prompter);
        const variables = definitionsFromRecipes([
            activeRecipe("misc/stuff", [definition({ name: "channel", type: "enum", validate: { enum: ["alpha", "beta"] } })]),
            activeRecipe("misc/other", [definition({ name: "channel", type: "enum", validate: { enum: ["beta", "gamma"] } })]),
        ]);

        await askForMissing(variables, ladder({ shared: { SOUS_VAR_CHANNEL: "alpha" } }), {}, io);

        expect(prompter.asked).toHaveLength(2);
        expect(prompter.asked[0]).toBe("Which API?");
        expect(store.answers).toEqual([["shared", "SOUS_VAR_CHANNEL", "beta"]]);
    });

    /** Variables answered up front should be neither asked nor reported. */
    it("should skip variables answered up front", async () => {
        const report = await askForMissing([variable()], ladder(), { skip: new Set(["misc/stuff.apiUrl"]) }, run().run);

        expect(report).toEqual({ answered: [], inherited: [], skipped: [], defaulted: [], wouldAsk: [] });
    });

    /**
     * When the name an answer goes under holds a value that does not fit, a mapping under the
     * recipe-scoped name should be written instead (without asking when the run cannot ask).
     */
    it("should map the answer to the recipe-scoped name when its name is taken", async () => {
        const prompter = scriptedPrompter(["https://mine.example.com", true]);
        const { run: io, store } = run(prompter);
        const subject = ladder({ shared: { SOUS_VAR_API_URL: "not a url" } });
        const report = await askForMissing([variable({ type: "url" })], subject, {}, io);

        expect(report.answered[0]).toMatchObject({
            envName: "SOUS_VAR_MISC_STUFF_API_URL",
            mapping: { envName: "SOUS_VAR_MISC_STUFF_API_URL", target: "sous-recipes:misc/stuff/apiUrl" },
        });
        expect(store.mappings).toEqual([["SOUS_VAR_MISC_STUFF_API_URL", "sous-recipes:misc/stuff/apiUrl"]]);
        expect(store.answers).toEqual([["shared", "SOUS_VAR_MISC_STUFF_API_URL", "https://mine.example.com"]]);
    });
});

/** A terminal that answers in order and records, per question, the answer Enter alone would accept. */
function offeringPrompter(answers: unknown[]): Prompter & { readonly asked: string[]; readonly offered: Array<string | undefined> } {
    const scripted = scriptedPrompter(answers);
    const offered: Array<string | undefined> = [];

    return {
        ...scripted,
        asked: scripted.asked,
        offered,
        askValue: (question) => {
            offered.push(question.default);

            return scripted.askValue(question);
        },
    };
}

describe("askForMissing() while subscribing or updating", () => {
    /** The recipes a subscription installed, as `within` names them. */
    const within = new Set(["misc/stuff"]);

    /**
     * A variable with a default that fits and standard priority is not asked: its default answers
     * it, and nothing is stored, at a terminal or without one.
     *
     * askForMissing([taskDir, default "docs/tasks"], emptyLadder, { within }, terminal);
     * // -> nothing asked; defaulted: [taskDir]; nothing stored
     */
    it("should use the default of a standard variable, at a terminal or without one", async () => {
        for (const prompter of [scriptedPrompter([]), silentPrompter]) {
            const { run: io, store } = run(prompter);
            const report = await askForMissing([variable({ name: "taskDir", default: "docs/tasks" })], ladder(), { within }, io);

            expect(report.defaulted.map((entry) => entry.definition.name)).toEqual(["taskDir"]);
            expect(report.answered).toEqual([]);
            expect(store.answers).toEqual([]);
        }
    });

    /**
     * An optional variable with a default and standard priority takes its default too, and is
     * listed with the defaults rather than as left unanswered.
     */
    it("should list an optional variable's default as used", async () => {
        const report = await askForMissing([variable({ name: "taskDir", required: false, default: "docs/tasks" })], ladder(), { within }, run(scriptedPrompter([])).run);

        expect(report.defaulted).toHaveLength(1);
        expect(report.skipped).toEqual([]);
    });

    /**
     * A variable of high priority is asked even though it has a default, which is offered as the
     * answer.
     *
     * askForMissing([teamName, default "my-team", priority high], emptyLadder, { within }, terminal);
     * // -> asked once, offering "my-team"
     */
    it("should ask a high priority variable with a default, offering the default", async () => {
        const prompter = offeringPrompter(["platform"]);
        const { run: io, store } = run(prompter);
        const report = await askForMissing([variable({ name: "teamName", default: "my-team", priority: VariablePriority.High })], ladder(), { within }, io);

        expect(prompter.asked).toEqual(["Which API?"]);
        expect(prompter.offered).toEqual(["my-team"]);
        expect(report.defaulted).toEqual([]);
        expect(store.answers).toEqual([["shared", "SOUS_VAR_TEAM_NAME", "platform"]]);
    });

    /** A variable of high priority is asked even when it is optional. */
    it("should ask a high priority variable that is optional", async () => {
        const prompter = scriptedPrompter(["platform"]);
        const report = await askForMissing([variable({ name: "teamName", required: false, priority: VariablePriority.High })], ladder(), { within }, run(prompter).run);

        expect(prompter.asked).toEqual(["Which API?"]);
        expect(report.answered).toHaveLength(1);
    });

    /**
     * Without a terminal, a high priority variable takes its default when it has one, and an
     * optional one without a default is left unanswered: neither fails the run.
     */
    it("should not fail without a terminal for a high priority variable that has a default or is optional", async () => {
        const report = await askForMissing(
            [
                variable({ name: "teamName", default: "my-team", priority: VariablePriority.High }),
                variable({ name: "teamSize", type: "number", required: false, priority: VariablePriority.High }),
            ],
            ladder(),
            { within },
            run().run,
        );

        expect(report.defaulted.map((entry) => entry.definition.name)).toEqual(["teamName"]);
        expect(report.skipped).toEqual([{ variable: expect.objectContaining({ key: "misc/stuff.teamSize" }), reason: "no answer yet, and this variable is optional" }]);
    });

    /** A required variable with no default is asked as before, and fails without a terminal. */
    it("should ask a required variable with no default as before", async () => {
        const prompter = scriptedPrompter(["https://typed.example.com"]);

        await askForMissing([variable()], ladder(), { within }, run(prompter).run);
        expect(prompter.asked).toEqual(["Which API?"]);

        await expect(askForMissing([variable()], ladder(), { within }, run().run)).rejects.toBeInstanceOf(NonInteractiveError);
    });

    /** An answer already in scope is kept, whatever the priority. */
    it("should keep an answer already in scope for a high priority variable", async () => {
        const report = await askForMissing(
            [variable({ name: "teamName", default: "my-team", priority: VariablePriority.High })],
            ladder({ shared: { SOUS_VAR_TEAM_NAME: "platform" } }),
            { within },
            run(scriptedPrompter([])).run,
        );

        expect(report.inherited).toHaveLength(1);
    });

    /**
     * Plain `sous vars ask` reads no priority: a required variable with a default is offered at a
     * terminal, an optional high one is left, and naming either or `--all` asks it.
     */
    it("should leave a plain run as it was, and ask any of them when named or with --all", async () => {
        const standard = variable({ name: "taskDir", default: "docs/tasks" });
        const high = variable({ name: "teamName", required: false, priority: VariablePriority.High });

        const plain = scriptedPrompter(["docs/tasks"]);
        const plainReport = await askForMissing([standard, high], ladder(), {}, run(plain).run);

        expect(plain.asked).toHaveLength(1);
        expect(plainReport.answered.map((entry) => entry.variable.definition.name)).toEqual(["taskDir"]);
        expect(plainReport.skipped.map((entry) => entry.variable.definition.name)).toEqual(["teamName"]);

        const named = scriptedPrompter(["docs/mine"]);
        await askForMissing([standard, high], ladder(), { only: new Set([standard.key]) }, run(named).run);
        expect(named.asked).toHaveLength(1);

        const all = scriptedPrompter(["docs/mine", "platform"]);
        await askForMissing([standard, high], ladder(), { reask: true }, run(all).run);
        expect(all.asked).toHaveLength(2);
    });
});

describe("askSummary()", () => {
    /** It should list what was kept, stored and left, with where each answer came from. */
    it("should summarize a run in plain lines", () => {
        const lines = askSummary(
            {
                inherited: [{ variable: variable(), resolved: { value: "https://x", source: { rung: "shared", envName: "SOUS_VAR_API_URL", file: "shared" } } }],
                answered: [{ variable: variable({ name: "port" }), envName: "SOUS_VAR_PORT", file: "shared", filePath: "/p/.sous/.env", value: "80", outcome: "appended", replaced: "79" }],
                skipped: [{ variable: variable({ name: "extra" }), reason: "no answer yet, and this variable is optional" }],
                dryRun: false,
            },
            "(hidden)",
        );

        expect(lines).toEqual([
            "Answers already in scope:",
            "  apiUrl  https://x  (from the shared scope name SOUS_VAR_API_URL, from the .env file)",
            "",
            "Answers stored:",
            "  port  80  (SOUS_VAR_PORT in .env)",
            "    replaced the answer already there: 79",
            "",
            "Left unanswered:",
            "  extra  no answer yet, and this variable is optional",
            "To answer an optional variable, run 'sous vars ask <name>'. 'sous vars ask --all' asks every variable, including the ones already answered.",
        ]);
    });

    /** It should list the defaults used, and say how to change one. */
    it("should list the defaults used and name 'sous vars ask'", () => {
        const lines = askSummary({ inherited: [], answered: [], skipped: [], defaulted: [{ variable: variable({ name: "taskDir" }), value: "docs/tasks" }], dryRun: false }, "(hidden)");

        expect(lines).toEqual([
            "Defaults used:",
            "  taskDir  docs/tasks",
            "A default is not stored as an answer, so a later version of its recipe may change it. To choose your own value, run 'sous vars ask <name>'.",
        ]);
    });

    /** A run with nothing to do should say so. */
    it("should say when everything is answered", () => {
        expect(askSummary({ inherited: [], answered: [], skipped: [], dryRun: false }, "(hidden)")).toEqual(["Every variable in play already has an answer that fits its definition."]);
    });
});

describe("--for-this-checkout and --for-everyone (an envFile for the whole run)", () => {
    /** Every answer of the run should go to the chosen file, whatever its recipe prefers. */
    it("should store every answer in the chosen file", async () => {
        const prompter = scriptedPrompter(["https://typed.example.com"]);
        const { run: io, store } = run(prompter);

        await askForMissing([variable()], ladder(), {}, { ...io, envFile: "local" });

        expect(store.answers).toEqual([["local", "SOUS_VAR_API_URL", "https://typed.example.com"]]);
    });

    /** A secret headed for the committed file should warn with facts and ask first. */
    it("should warn and confirm before a secret goes to the committed file", async () => {
        const prompter = scriptedPrompter([true, "s3cret"]);
        const reporter = new BufferedReporter();
        const { run: io, store } = run(prompter, false, reporter);

        await askForMissing([variable({ secret: true })], ladder(), {}, { ...io, envFile: "shared" });

        expect(reporter.at("warning")[0]).toContain("declared this variable a secret, and .sous/.env is committed to git");
        expect(store.answers).toEqual([["shared", "SOUS_VAR_API_URL", "s3cret"]]);
    });

    /** Declining the confirmation should leave the variable unanswered. */
    it("should not store the answer when the confirmation is declined", async () => {
        const { run: io, store } = run(scriptedPrompter([false]));
        const report = await askForMissing([variable({ secret: true })], ladder(), {}, { ...io, envFile: "shared" });

        expect(store.answers).toEqual([]);
        expect(report.skipped).toHaveLength(1);
    });

    /** --yes should store without asking. */
    it("should not ask when --yes was passed", async () => {
        const prompter = scriptedPrompter(["s3cret"]);
        const { run: io, store } = run(prompter);

        await askForMissing([variable({ secret: true })], ladder(), {}, { ...io, envFile: "shared", yes: true });

        expect(prompter.asked).toHaveLength(1);
        expect(store.answers).toHaveLength(1);
    });

    /** Without a terminal and without --yes, an answer given by flag should fail naming --yes. */
    it("should fail naming --yes when nobody can be asked", async () => {
        const error = await give([variable({ secret: true })], { apiUrl: "x" }, ladder(), false, "shared").catch((e) => e);

        expect(error).toBeInstanceOf(NonInteractiveError);
        expect(error.message).toContain("--yes");
    });
});

describe("askForMissing() with empty answers (gh-320)", () => {
    /**
     * Enter with nothing typed on an optional question that does not allow an empty answer skips
     * it: nothing is saved, and the report lists it as left unanswered.
     *
     * askForMissing([teamName optional, no default], emptyLadder, { only: teamName }, terminal answering "");
     * // -> skipped: "no answer yet, and this variable is optional"; nothing written
     */
    it("should skip an optional question answered with nothing, and save nothing", async () => {
        const subject = variable({ name: "teamName", required: false });
        const reporter = new BufferedReporter();
        const { run: io, store } = run(scriptedPrompter([""]), false, reporter);
        const report = await askForMissing([subject], ladder(), { only: new Set([subject.key]) }, io);

        expect(report.answered).toEqual([]);
        expect(report.skipped.map((entry) => entry.reason)).toEqual(["no answer yet, and this variable is optional"]);
        expect(store.answers).toEqual([]);
        expect(reporter.at("notice").join("\n")).toContain("Nothing was typed, so teamName is left unanswered and nothing is saved.");
    });

    /**
     * A definition with `allowEmpty: true` takes the empty answer and saves it.
     *
     * askForMissing([teamName optional, allowEmpty], emptyLadder, { only: teamName }, terminal answering "");
     * // -> answered; SOUS_VAR_TEAM_NAME="" written
     */
    it("should save an empty answer when the definition allows it", async () => {
        const subject = variable({ name: "teamName", required: false, allowEmpty: true });
        const { run: io, store } = run(scriptedPrompter([""]));
        const report = await askForMissing([subject], ladder(), { only: new Set([subject.key]) }, io);

        expect(report.answered).toHaveLength(1);
        expect(store.answers).toEqual([["shared", "SOUS_VAR_TEAM_NAME", ""]]);
    });

    /**
     * A stored empty value the definition does not allow counts as no answer: an optional variable
     * is left alone, without a terminal too, instead of failing as a value that does not fit.
     *
     * askForMissing([teamName optional], ladder with SOUS_VAR_TEAM_NAME="", {}, noTerminal);
     * // -> skipped as optional; no error
     */
    it("should treat a stored empty value as no answer", async () => {
        const report = await askForMissing([variable({ name: "teamName", required: false })], ladder({ shared: { SOUS_VAR_TEAM_NAME: "" } }), {}, run().run);

        expect(report.inherited).toEqual([]);
        expect(report.skipped.map((entry) => entry.reason)).toEqual(["no answer yet, and this variable is optional"]);
    });

    /**
     * A new answer for a name that holds an empty value the definition does not allow replaces it
     * there, with no mapping record offered.
     *
     * askForMissing([teamName], ladder with SOUS_VAR_TEAM_NAME="", {}, terminal answering "platform");
     * // -> SOUS_VAR_TEAM_NAME=platform, no mapping
     */
    it("should replace a stored empty value without offering a mapping record", async () => {
        const { run: io, store } = run(scriptedPrompter(["platform"]));
        const report = await askForMissing([variable({ name: "teamName" })], ladder({ shared: { SOUS_VAR_TEAM_NAME: "" } }), {}, io);

        expect(report.answered[0]).toMatchObject({ envName: "SOUS_VAR_TEAM_NAME", outcome: "updated" });
        expect(store.answers).toEqual([["shared", "SOUS_VAR_TEAM_NAME", "platform"]]);
        expect(store.mappings).toEqual([]);
    });
});
