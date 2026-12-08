import { describe, expect, it } from "vitest";
import { activeRecipe, definition, ladder, pinnedRecipe, variable } from "../test/stand-ins.js";
import { definitionsFromRecipes } from "./definitions.js";
import { AnswersService, answersForRecipe, booleanNames, computeAnswers, noRecipeAnswers, unansweredWarning } from "./answers.js";
import { recipeAnswersSource } from "./variable-source.js";

describe("boolean answers (gh-161, ADR 0038)", () => {
    /**
     * A boolean's answer is given in its one form, whatever word stored it, and a default of
     * `false` is `"false"`; the variable source names it a boolean, so Liquid sees `false`.
     *
     * jiraEnabled answered "No" -> "false"; default false -> "false"
     */
    it("should give a boolean answer as true or false, and name it a boolean", () => {
        const flag = variable({ name: "jiraEnabled", type: "boolean", example: "true" });

        expect(computeAnswers([flag], ladder({ shared: { SOUS_VAR_JIRA_ENABLED: "No" } })).merged).toEqual({ jiraEnabled: "false" });
        expect(computeAnswers([variable({ name: "jiraEnabled", type: "boolean", example: "true", default: false })], ladder()).merged).toEqual({ jiraEnabled: "false" });
        expect(computeAnswers([variable({ name: "jiraEnabled", type: "boolean", example: "true", default: true })], ladder()).merged).toEqual({ jiraEnabled: "true" });
        expect(computeAnswers([flag], ladder({ shared: { SOUS_VAR_JIRA_ENABLED: "Enabled" } })).merged).toEqual({ jiraEnabled: "true" });
        expect(computeAnswers([flag], ladder({ shared: { SOUS_VAR_JIRA_ENABLED: "f" } })).merged).toEqual({ jiraEnabled: "false" });
        expect(booleanNames([flag, variable()])).toEqual(["jiraEnabled"]);
        expect(recipeAnswersSource([flag], { get: () => undefined, has: () => false } as never).booleans?.({} as never)).toEqual(["jiraEnabled"]);
    });
});

describe("path answers (gh-351)", () => {
    /**
     * A `path` answer, or default, has a leading `~` expanded to the home directory, because agent
     * file tools do not expand it; any other type is laid in as typed.
     *
     * taskFileRoot answered "~/notes/tasks" -> "/home/me/notes/tasks"
     */
    it("should expand a leading tilde in a path answer and nowhere else", () => {
        const folder = variable({ name: "taskFileRoot", type: "path", example: "notes" });

        expect(computeAnswers([folder], ladder({ shared: { SOUS_VAR_TASK_FILE_ROOT: "~/notes/tasks" } }), "/home/me").merged).toEqual({ taskFileRoot: "/home/me/notes/tasks" });
        expect(computeAnswers([variable({ name: "taskFileRoot", type: "path", example: "notes", default: "~" })], ladder(), "/home/me").merged).toEqual({ taskFileRoot: "/home/me" });
        expect(computeAnswers([folder], ladder({ shared: { SOUS_VAR_TASK_FILE_ROOT: "docs/~tasks" } }), "/home/me").merged).toEqual({ taskFileRoot: "docs/~tasks" });
        expect(computeAnswers([variable()], ladder({ shared: { SOUS_VAR_API_URL: "~/x" } }), "/home/me").merged).toEqual({ apiUrl: "~/x" });
    });
});

describe("computeAnswers()", () => {
    /** A stored answer should land in the merged view under the definition's name. */
    it("should lay a stored answer into the merged view under the definition's name", () => {
        const answers = computeAnswers([variable()], ladder({ shared: { SOUS_VAR_API_URL: "https://api.example.com" } }));

        expect(answers.merged).toEqual({ apiUrl: "https://api.example.com" });
        expect(answers.byRecipe).toEqual({ "misc/stuff": { apiUrl: "https://api.example.com" } });
        expect(answers.unanswered).toEqual([]);
    });

    /** The definition's default should answer when nothing else does, as a string. */
    it("should fall back to the definition's default, stringified", () => {
        expect(computeAnswers([variable({ default: "https://default.example.com" })], ladder()).merged).toEqual({ apiUrl: "https://default.example.com" });
        expect(computeAnswers([variable({ name: "port", type: "number", default: 8080 })], ladder()).merged).toEqual({ port: "8080" });
    });

    /**
     * A default another recipe's definition rules out should not answer: the build's unanswered
     * check reads the combined definition, which is required because one definition is.
     *
     * misc/stuff: port (optional, default 80), misc/other: port (required, min 1024)
     * // -> unanswered: both; merged: {}
     */
    it("should not count a default the combined definition rules out", () => {
        const variables = definitionsFromRecipes([
            activeRecipe("misc/stuff", [definition({ name: "port", type: "number", required: false, default: 80 })]),
            activeRecipe("misc/other", [definition({ name: "port", type: "number", validate: { min: 1024 } })]),
        ]);
        const answers = computeAnswers(variables, ladder());

        expect(answers.merged).toEqual({});
        expect(answers.unanswered.map((entry) => entry.key)).toEqual(["misc/stuff.port", "misc/other.port"]);
    });

    /** Required variables nothing answers should be listed; optional ones dropped. */
    it("should list required definitions nothing answered, and drop optional ones", () => {
        const required = variable();
        const optional = variable({ name: "extra", required: false });
        const answers = computeAnswers([required, optional], ladder());

        expect(answers.unanswered).toEqual([required]);
        expect(answers.merged).toEqual({});
    });

    /** Each recipe should get its own view, while the first definition wins the merged one. */
    it("should give each recipe its own view while the first definition wins the merged view", () => {
        const first = variable({}, { name: "first" });
        const second = variable({}, { name: "second" });
        const answers = computeAnswers([first, second], ladder({ shared: { SOUS_VAR_MISC_FIRST_API_URL: "one", SOUS_VAR_MISC_SECOND_API_URL: "two" } }));

        expect(answers.merged).toEqual({ apiUrl: "one" });
        expect(answers.byRecipe).toEqual({ "misc/first": { apiUrl: "one" }, "misc/second": { apiUrl: "two" } });
    });

    /** A recipe's own view should include the merged answers, its own laid over them. */
    it("should include the merged answers in a recipe's own view", () => {
        const answers = computeAnswers(
            [variable({ name: "shared" }, { name: "first" }), variable({}, { name: "second" })],
            ladder({ shared: { SOUS_VAR_SHARED: "s", SOUS_VAR_API_URL: "a" } }),
        );

        expect(answersForRecipe(answers, "misc/second")).toEqual({ shared: "s", apiUrl: "a" });
        expect(answersForRecipe(answers, "misc/unknown")).toEqual(answers.merged);
    });

    /** A mapping record should win over the generated names. */
    it("should honor a mapping record above the generated names", () => {
        const answers = computeAnswers([variable()], ladder({ local: { TEAM: "mapped", SOUS_VAR_API_URL: "shared" } }, { TEAM: "misc/stuff/apiUrl" }));

        expect(answers.merged).toEqual({ apiUrl: "mapped" });
    });

    /**
     * A version of a recipe that is not asked a variable should get no answer, not even its
     * default, and render it empty in the scope of each recipe holding that version.
     *
     * support/base 1.0.0 (lib/one): tone (string), 2.0.0 (lib/two): tone (number, default 3); SOUS_VAR_TONE=warm
     * // -> merged tone "warm"; lib/two's scope: tone ""; unanswerable: the 2.0.0 definition
     */
    it("should render a variable empty where a version that is not asked is used", () => {
        const variables = definitionsFromRecipes([
            pinnedRecipe([definition({ name: "tone" })], [{ holder: "lib/two", version: "2.0.0", variables: [definition({ name: "tone", type: "number", default: 3 })] }]),
        ]);
        const answers = computeAnswers(variables, ladder({ shared: { SOUS_VAR_TONE: "warm" } }));

        expect(answers.merged).toEqual({ tone: "warm" });
        expect(answersForRecipe(answers, "lib/one")).toEqual({ tone: "warm" });
        expect(answersForRecipe(answers, "lib/two")).toEqual({ tone: "" });
        expect(answers.unanswerable.map((entry) => entry.recipe.version)).toEqual(["2.0.0"]);
        expect(answers.unanswered).toEqual([]);
    });

    /** Every name declared secret should be listed, answered or not. */
    it("should list the secrets", () => {
        expect([...computeAnswers([variable({ name: "apiToken", secret: true, scope: "local" })], ladder()).secrets]).toEqual(["apiToken"]);
    });

    /** No definitions should give empty views. */
    it("should return empty views for no definitions", () => {
        expect(computeAnswers([], ladder())).toEqual(noRecipeAnswers());
    });
});

describe("AnswersService", () => {
    /** The service should compute once per config, and lay one recipe's answers over the rest. */
    it("should compute once and serve each recipe's scope", () => {
        let runs = 0;
        const service = new AnswersService(() => {
            runs += 1;

            return computeAnswers([variable()], ladder({ shared: { SOUS_VAR_API_URL: "a" } }));
        });

        expect(service.get().merged).toEqual({ apiUrl: "a" });
        expect(service.forRecipe("misc/stuff")).toEqual({ apiUrl: "a" });
        expect(runs).toBe(1);
    });
});

describe("unansweredWarning()", () => {
    /** Nothing missing should give no warning. */
    it("should return undefined when nothing is unanswered", () => {
        expect(unansweredWarning(noRecipeAnswers())).toBeUndefined();
    });

    /** The warning should name the variable, its recipe and the command that answers it. */
    it("should name the variable, its recipe and the command that answers it", () => {
        const warning = unansweredWarning(computeAnswers([variable()], ladder()));

        expect(warning).toBe(
            "1 required recipe variable has no answer, so the templates that use it render an empty value:\n" +
                "  • apiUrl (asked by misc/stuff)\n" +
                "Run 'sous vars ask' to answer it.",
        );
    });

    /** A variable the render scope already holds is not missing. */
    it("should not warn about a variable the render scope already holds", () => {
        expect(unansweredWarning(computeAnswers([variable()], ladder()), { apiUrl: "from _vars" })).toBeUndefined();
    });
});

describe("computeAnswers() with empty values (gh-320)", () => {
    /**
     * A stored empty value the definition does not allow counts as unanswered: the default applies,
     * a required variable with no default is listed as unanswered, and each name is listed once
     * under `emptyAnswers`, with where the value was set.
     *
     * computeAnswers([teamName default "core", apiUrl required], SOUS_VAR_TEAM_NAME="" and SOUS_VAR_API_URL="");
     * // -> merged { teamName: "core" }; unanswered [apiUrl]; emptyAnswers [teamName, apiUrl]
     */
    it("should count a stored empty value it does not allow as unanswered, and list it", () => {
        const team = variable({ name: "teamName", required: false, default: "core" });
        const answers = computeAnswers([team, variable(), variable({}, { name: "other" })], ladder({ shared: { SOUS_VAR_TEAM_NAME: "", SOUS_VAR_API_URL: "" } }));

        expect(answers.merged).toEqual({ teamName: "core" });
        expect(answers.unanswered.map((entry) => entry.key)).toEqual(["misc/stuff.apiUrl", "misc/other.apiUrl"]);
        expect(answers.emptyAnswers.map((entry) => [entry.variable.definition.name, entry.where])).toEqual([
            ["teamName", "the shared scope name SOUS_VAR_TEAM_NAME, from the .env file"],
            ["apiUrl", "the shared scope name SOUS_VAR_API_URL, from the .env file"],
        ]);
    });

    /** An empty value a definition allows is its answer, and nothing is listed. */
    it("should render an empty value the definition allows", () => {
        const answers = computeAnswers([variable({ required: false, allowEmpty: true, default: "x" })], ladder({ shared: { SOUS_VAR_API_URL: "" } }));

        expect(answers.merged).toEqual({ apiUrl: "" });
        expect(answers.emptyAnswers).toEqual([]);
    });
});
