import { IntentOutputs, jsonSchema, type IntentInfo } from "@sous-io/sous-plugin-api";
import { describe, expect, it } from "vitest";
import { CommandTree } from "./command-tree.js";
import { globalSpecs } from "./globals.js";
import { parseLine } from "./parse.js";
import { BUILT_IN_GLOBAL_ARGUMENTS } from "./plugin.js";

const info = (intent: string, input?: object, cli?: IntentInfo["definition"]["cli"]): IntentInfo => ({
    plugin: "p",
    definition: { intent, handle: () => new IntentOutputs(), ...(input ? { input: jsonSchema(input as never) } : {}), ...(cli ? { cli } : {}) },
});

const tree = CommandTree.build(
    [
        info("repo.add", { type: "object", properties: { url: { type: "string" }, count: { type: "integer" } } }, { positional: ["url"] }),
        info("build"),
    ],
    [],
);
const globals = globalSpecs([
    ...BUILT_IN_GLOBAL_ARGUMENTS,
    { id: "profile", schema: jsonSchema({ type: "string" }), description: "A profile", short: "p" },
    { id: "jobs", schema: jsonSchema({ type: "integer" }), description: "Jobs" },
]);

describe("parseLine()", () => {
    /**
     * Global flags may come before the command words, with their values.
     *
     * parseLine(["--log-level", "debug", "-p", "x", "repo", "add", "u"]) // -> run repo.add { url: "u" }
     */
    it("should accept global flags and their values before the command words", () => {
        const line = parseLine(["--log-level", "debug", "-p", "x", "repo", "add", "u"], tree, globals);

        expect(line).toMatchObject({ kind: "run", input: { url: "u" }, globals: { "log-level": "debug", profile: "x" } });
    });

    /** Everything after `--` is positional, even when it looks like a flag. */
    it("should treat everything after -- as positional", () => {
        expect(parseLine(["repo", "add", "--", "--weird"], tree, globals)).toMatchObject({ kind: "run", input: { url: "--weird" } });
    });

    /**
     * A passThrough command hands every token it does not know to its last positional, in order,
     * and everything after `--` as it is; its own flags and the global ones still parse.
     *
     * launch dump --no-build --model=opus -p x --resume -- -c  // -> tool: ["dump", "--model=opus", "--resume", "-c"]
     */
    it("should pass unknown tokens through for a passThrough command", () => {
        const launch = CommandTree.build(
            [
                info(
                    "launch",
                    { type: "object", properties: { tool: { type: "array", items: { type: "string" } }, noBuild: { type: "boolean" } } },
                    { positional: ["tool"], passThrough: true },
                ),
            ],
            [],
        );

        expect(parseLine(["launch", "dump", "--no-build", "--model=opus", "-p", "x", "--resume", "--", "-c"], launch, globals)).toMatchObject({
            kind: "run",
            input: { tool: ["dump", "--model=opus", "--resume", "-c"], noBuild: true },
            globals: { profile: "x" },
        });
    });

    /** A global argument's value is converted by its schema type, and a bad one is an error. */
    it("should convert global argument values, rejecting bad ones", () => {
        expect(parseLine(["build", "--jobs", "4"], tree, globals)).toMatchObject({ kind: "run", globals: { jobs: 4 } });
        expect(parseLine(["build", "--jobs", "many"], tree, globals)).toMatchObject({ kind: "error", message: '--jobs takes a whole number, not "many".' });
    });

    /**
     * A global argument answers to its aliases and to `-y` and `-f` when spelled `--yes` or
     * `--force`; a command whose own flag answers to the global's name (`sous clear`, whose
     * `--force` is also spelled `--yes`) shares its value with the global.
     *
     * parseLine(["build", "-f"])            // -> globals: { yes: true }
     * parseLine(["clear", "--force"])       // -> input: { force: true }, globals: { yes: true }
     */
    it("should read a global's aliases and share a value with the command's own flag of that name", () => {
        const withYes = globalSpecs([...BUILT_IN_GLOBAL_ARGUMENTS, { id: "yes", schema: jsonSchema({ type: "boolean", default: false }), description: "Yes", short: "y", aliases: ["force"] }]);
        const commands = CommandTree.build(
            [
                info("build"),
                info("clear", { type: "object", properties: { force: { type: "boolean" } } }, { flags: { force: { short: "f", aliases: ["yes"] } } }),
                info("init", { type: "object", properties: { yes: { type: "boolean" }, force: { type: "boolean" } } }, { flags: { yes: { short: "y" } } }),
            ],
            [],
        );

        for (const spelling of ["--yes", "--force", "-y", "-f"]) {
            expect(parseLine(["build", spelling], commands, withYes)).toMatchObject({ kind: "run", globals: { yes: true } });
        }

        expect(parseLine(["clear", "--force"], commands, withYes)).toMatchObject({ kind: "run", input: { force: true }, globals: { yes: true } });
        expect(parseLine(["clear", "--yes"], commands, withYes)).toMatchObject({ kind: "run", input: { force: true }, globals: { yes: true } });
        // `sous init`'s own --force keeps its meaning; only its --yes is the global's.
        expect(parseLine(["init", "--force"], commands, withYes)).toMatchObject({ kind: "run", input: { force: true } });
        expect((parseLine(["init", "--force"], commands, withYes) as { globals: Record<string, unknown> }).globals.yes).toBeUndefined();
        expect(parseLine(["init", "-y"], commands, withYes)).toMatchObject({ kind: "run", input: { yes: true }, globals: { yes: true } });
    });

    /** A positional argument is converted by its field's type. */
    it("should reject a positional value of the wrong type", () => {
        const typed = CommandTree.build([info("n.set", { type: "object", properties: { n: { type: "number" } } }, { positional: ["n"] })], []);

        expect(parseLine(["n", "set", "x"], typed, globals)).toMatchObject({ kind: "error", message: '<n> takes a number, not "x".' });
    });

    /** `--version` counts only at the root; `--help` wins anywhere. */
    it("should answer --version at the root and --help anywhere", () => {
        expect(parseLine(["--version"], tree, globals).kind).toBe("version");
        expect(parseLine(["build", "--version"], tree, globals).kind).toBe("run");
        expect(parseLine(["repo", "add", "u", "-h"], tree, globals)).toMatchObject({ kind: "help" });
    });

    /** An unknown command with nothing close gives no suggestion; extra words after a command suggest a subcommand. */
    it("should explain unknown commands, with suggestions only when something is close", () => {
        expect(parseLine(["zzzzzzzz"], tree, globals)).toMatchObject({ kind: "error", message: 'There is no command "zzzzzzzz".', details: [] });
        expect(parseLine(["build", "extra"], tree, globals)).toMatchObject({ kind: "error", message: "Unexpected argument: extra", details: ['"sous build" takes no arguments.'] });
    });

    /**
     * A boolean flag given a value reads it with `indicatesEnabled`, on a command's own flag, an
     * alias and a global flag alike; a value wins over the bare flag.
     *
     * build --debug=yes      // -> globals: { debug: true }
     * init --force=off       // -> input: { force: false }
     */
    it("should read every spelling of a boolean given to a boolean flag", () => {
        const commands = CommandTree.build(
            [info("init", { type: "object", properties: { force: { type: "boolean" } } }, { flags: { force: { aliases: ["yes"] } } })],
            [],
        );

        expect(parseLine(["build", "--debug=yes"], tree, globals)).toMatchObject({ kind: "run", globals: { debug: true } });
        expect(parseLine(["build", "--debug=Off"], tree, globals)).toMatchObject({ kind: "run", globals: { debug: false } });
        expect(parseLine(["init", "--force=enabled"], commands, globals)).toMatchObject({ kind: "run", input: { force: true } });
        expect(parseLine(["init", "--yes=n"], commands, globals)).toMatchObject({ kind: "run", input: { force: false } });
        expect(parseLine(["init", "--force", "--force=0"], commands, globals)).toMatchObject({ kind: "run", input: { force: false } });
    });

    /**
     * A boolean flag given a value it cannot read is an error naming the flag and the spellings.
     *
     * build --debug=maybe  // -> error: --debug takes true or false, written as one of ...
     */
    it("should report a boolean flag given a value that is not a boolean", () => {
        expect(parseLine(["build", "--debug=maybe"], tree, globals)).toMatchObject({
            kind: "error",
            message: '--debug takes true or false, written as one of true/false, t/f, yes/no, y/n, on/off, 1/0, enable/disable, enabled/disabled; "maybe" is not one of them.',
        });
    });

    /** Any other parse problem is reported as it is. */
    it("should report a flag given a value it cannot take", () => {
        const line = parseLine(["build", "--version=x"], tree, globals);

        expect(line.kind).toBe("error");
    });
});
