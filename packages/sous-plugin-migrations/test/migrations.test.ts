import { ConfigError, IntentOutputs, scriptedPrompter, SousError, type Context } from "@sous-io/sous-plugin-api";
import { describe, expect, it } from "vitest";
import { INTENTS_WITHOUT_MIGRATIONS, NOT_MIGRATED_MESSAGE } from "../src/migrate-first.js";
import type { MigrationDefinition, MigrationsRunResult } from "../src/types.js";
import { emptyLock, engineWith, type LockState } from "./helpers.js";

/** A migration that records that it ran, with the answers it got. */
function recording(log: string[], version: string, extra: Partial<MigrationDefinition> = {}): MigrationDefinition {
    return {
        version,
        description: `Migrate to ${version}`,
        up: (_ctx, { answers }) => {
            log.push(`${version}${Object.keys(answers).length === 0 ? "" : ` ${JSON.stringify(answers)}`}`);

            return { summary: `Did ${version}.` };
        },
        ...extra,
    };
}

/** The question of the memories migration (where the memories file goes), as a test fixture. */
const whereQuestion = {
    id: "memories.location",
    message: "Where should the memories file be written?",
    choices: [
        { value: "move", label: "To the new rules file" },
        { value: "keep", label: "To CLAUDE.md" },
    ],
    default: "move",
};

describe("sous.migrations.add", () => {
    /**
     * A plugin adds a migration with `sous.migrations.add({ version, order, up })`; it becomes a
     * `migration` entity with an id, the default order 500 and the plugin's name.
     */
    it("should add a migration entity with the default order and a generated id", async () => {
        const { engine } = await engineWith({ lock: { lockfile: emptyLock("1.0.0") }, migrations: [{ version: "1.1.0", up: () => undefined }] });
        const [entity] = engine.config.entities.list("migration");

        expect(entity).toMatchObject({ id: "test-adder@1.1.0#1", version: "1.1.0", order: 500, plugin: "test-adder" });
    });

    /** A version that is not a version is refused when the plugin registers. */
    it("should refuse a migration whose version is not a version", async () => {
        await expect(engineWith({ lock: { lockfile: emptyLock() }, migrations: [{ version: "soon", up: () => undefined }] })).rejects.toThrow(/is not a version/);
    });
});

describe("migrations.run", () => {
    /**
     * Every migration above the stored version runs, lowest version first and then by order, and
     * the running version is stored.
     *
     * stored 1.0.0, running 1.2.0; migrations 1.2.0, 1.1.0/900, 1.1.0/100, 1.0.0 -> 1.1.0/100, 1.1.0/900, 1.2.0
     */
    it("should run the pending migrations in order and store the running version", async () => {
        const log: string[] = [];
        const lock: LockState = { lockfile: emptyLock("1.0.0") };
        const { submit } = await engineWith({
            lock,
            migrations: [
                recording(log, "1.2.0"),
                recording(log, "1.1.0", { order: 900, up: () => void log.push("1.1.0 late") }),
                recording(log, "1.1.0", { order: 100, up: () => void log.push("1.1.0 early") }),
                recording(log, "1.0.0"),
            ],
        });
        const result = (await submit("migrations.run")).toPlain() as MigrationsRunResult;

        expect(log).toEqual(["1.1.0 early", "1.1.0 late", "1.2.0"]);
        expect(lock.lockfile?.migratedVersion).toBe("1.2.0");
        expect(result).toMatchObject({ from: "1.0.0", to: "1.2.0", unanswered: [] });
    });

    /**
     * Without a terminal and without --yes, a migration that needs an answer does not run, and
     * neither does any other; the result names the question and the --answer for it. The command
     * does not fail.
     */
    it("should run nothing and list the question when nobody can answer it", async () => {
        const log: string[] = [];
        const lock: LockState = { lockfile: emptyLock("1.0.0") };
        const { submit } = await engineWith({ lock, migrations: [recording(log, "1.1.0"), recording(log, "1.2.0", { questions: [whereQuestion] })] });
        const outputs = await submit("migrations.run");
        const result = outputs.toPlain() as MigrationsRunResult;

        expect(log).toEqual([]);
        expect(lock.lockfile?.migratedVersion).toBe("1.0.0");
        expect(result.unanswered).toEqual([
            { migration: "test-adder@1.2.0#2", question: "memories.location", message: whereQuestion.message, values: ["move", "keep"], default: "move" },
        ]);
        expect(outputs.toText()).toContain("Answer it with --answer memories.location=<move|keep> (--yes takes move).");
        expect(outputs.exitCode).toBeUndefined();
    });

    /** With --yes, each question takes its default. */
    it("should take each question's default under --yes", async () => {
        const log: string[] = [];
        const { submit } = await engineWith({ lock: { lockfile: emptyLock("1.0.0") }, migrations: [recording(log, "1.1.0", { questions: [whereQuestion] })] });

        await submit("migrations.run", { yes: true });

        expect(log).toEqual(['1.1.0 {"memories.location":"move"}']);
    });

    /** Under --yes, a question without a default is left waiting, as without a terminal. */
    it("should leave a question without a default waiting under --yes", async () => {
        const log: string[] = [];
        const { submit } = await engineWith({ lock: { lockfile: emptyLock("1.0.0") }, migrations: [recording(log, "1.1.0", { questions: [{ ...whereQuestion, default: undefined }] })] });
        const outputs = await submit("migrations.run", { yes: true });
        const result = outputs.toPlain() as MigrationsRunResult;

        expect(log).toEqual([]);
        expect(result.unanswered.map((question) => question.default)).toEqual([undefined]);
        expect(outputs.toText()).toContain("Answer it with --answer memories.location=<move|keep>.");
    });

    /** --answer answers a question ahead of time; a value the question does not take is refused. */
    it("should take --answer, and refuse a value the question does not offer", async () => {
        const log: string[] = [];
        const { submit } = await engineWith({ lock: { lockfile: emptyLock("1.0.0") }, migrations: [recording(log, "1.1.0", { questions: [whereQuestion] })] });

        await submit("migrations.run", { answer: ["memories.location=keep"] });

        expect(log).toEqual(['1.1.0 {"memories.location":"keep"}']);

        const again = await engineWith({ lock: { lockfile: emptyLock("1.0.0") }, migrations: [recording([], "1.1.0", { questions: [whereQuestion] })] });

        const error = (await again.submit("migrations.run", { answer: ["memories.location=elsewhere"] }).catch((caught: unknown) => caught)) as { details: string[] };

        expect(error.details.join("\n")).toContain('memories.location takes move or keep, not "elsewhere"');
    });

    /**
     * A yes-or-no question takes every spelling of a boolean through --answer, and the migration
     * reads `yes` or `no`; a word that is not a boolean is refused, naming the spellings.
     *
     * --answer acme.tidy=off  // -> the migration gets { "acme.tidy": "no" }
     */
    it("should read any spelling of a boolean for a yes-or-no question", async () => {
        const tidy = { id: "acme.tidy", message: "Tidy up?", default: "true" };
        const log: string[] = [];
        const { submit } = await engineWith({ lock: { lockfile: emptyLock("1.0.0") }, migrations: [recording(log, "1.1.0", { questions: [tidy] })] });

        await submit("migrations.run", { answer: ["acme.tidy=off"] });

        expect(log).toEqual(['1.1.0 {"acme.tidy":"no"}']);

        const byDefault: string[] = [];
        const defaults = await engineWith({ lock: { lockfile: emptyLock("1.0.0") }, migrations: [recording(byDefault, "1.1.0", { questions: [tidy] })] });

        await defaults.submit("migrations.run", { yes: true });

        expect(byDefault).toEqual(['1.1.0 {"acme.tidy":"yes"}']);

        const again = await engineWith({ lock: { lockfile: emptyLock("1.0.0") }, migrations: [recording([], "1.1.0", { questions: [tidy] })] });
        const error = (await again.submit("migrations.run", { answer: ["acme.tidy=maybe"] }).catch((caught: unknown) => caught)) as { details: string[] };

        expect(error.details.join("\n")).toContain('acme.tidy takes yes or no, written as one of true/false, t/f, yes/no, y/n, on/off, 1/0, enable/disable, enabled/disabled; "maybe" is not one of them');
    });

    /** A question the config already answers is not asked, even with no terminal. */
    it("should not ask a question the config already answers", async () => {
        const log: string[] = [];
        const { submit } = await engineWith({
            lock: { lockfile: emptyLock("1.0.0") },
            migrations: [recording(log, "1.1.0", { questions: [{ ...whereQuestion, answered: () => "keep" }] })],
        });
        const result = (await submit("migrations.run")).toPlain() as MigrationsRunResult;

        expect(log).toEqual(['1.1.0 {"memories.location":"keep"}']);
        expect(result.migrations[0]?.answers).toEqual([{ question: "memories.location", value: "keep", source: "config" }]);
    });

    /**
     * A follow-up question sees the answers given before it in the same migration, so it can stand
     * down when an earlier answer makes it moot.
     *
     * memories.location=keep (--answer) -> memories.cleanup answered "no" from the config, never asked
     */
    it("should give a question the answers to the questions before it", async () => {
        const log: string[] = [];
        const cleanup = {
            id: "memories.cleanup",
            message: "Remove the duplicated line?",
            default: "no",
            answered: (_ctx: Context, earlier: Readonly<Record<string, string>>) => (earlier["memories.location"] === "keep" ? "no" : undefined),
        };
        const { submit } = await engineWith({ lock: { lockfile: emptyLock("1.0.0") }, migrations: [recording(log, "1.1.0", { questions: [whereQuestion, cleanup] })] });
        const result = (await submit("migrations.run", { answer: ["memories.location=keep"] })).toPlain() as MigrationsRunResult;

        expect(result.unanswered).toEqual([]);
        expect(result.migrations[0]?.answers).toEqual([
            { question: "memories.location", value: "keep", source: "answer" },
            { question: "memories.cleanup", value: "no", source: "config" },
        ]);
    });

    /** With a terminal, the question is asked. */
    it("should ask the question when there is a terminal", async () => {
        const log: string[] = [];
        const prompter = scriptedPrompter(["keep"]);
        const { submit } = await engineWith({ lock: { lockfile: emptyLock("1.0.0") }, migrations: [recording(log, "1.1.0", { questions: [whereQuestion] })] });

        await submit("migrations.run", {}, prompter);

        expect(prompter.asked).toEqual([whereQuestion.message]);
        expect(log).toEqual(['1.1.0 {"memories.location":"keep"}']);
    });

    /** --dry-run lists what would run and changes nothing. */
    it("should change nothing on a dry run", async () => {
        const log: string[] = [];
        const lock: LockState = { lockfile: emptyLock("1.0.0") };
        const { submit } = await engineWith({ lock, migrations: [recording(log, "1.1.0")] });
        const result = (await submit("migrations.run", { dryRun: true })).toPlain() as MigrationsRunResult;

        expect(log).toEqual([]);
        expect(lock.lockfile?.migratedVersion).toBe("1.0.0");
        expect(result.migrations.map((entry) => entry.result)).toEqual(["would-run"]);
    });

    /**
     * A failed migration stops the run; the version stored is the highest one all of whose
     * migrations ran, so the failed one runs again next time.
     */
    it("should store the version reached before a failure and report the failure", async () => {
        const log: string[] = [];
        const lock: LockState = { lockfile: emptyLock("1.0.0") };
        const { submit } = await engineWith({
            lock,
            migrations: [
                recording(log, "1.1.0"),
                recording(log, "1.2.0", {
                    up: () => {
                        throw new Error("disk full");
                    },
                }),
            ],
        });
        const error = await submit("migrations.run").catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(SousError);
        expect((error as Error).message).toContain("failed: disk full");
        expect(log).toEqual(["1.1.0"]);
        expect(lock.lockfile?.migratedVersion).toBe("1.1.0");
    });

    /** A project with no lockfile yet is new: nothing is pending. */
    it("should treat a project with no lockfile as having nothing pending", async () => {
        const { engine } = await engineWith({ lock: { lockfile: undefined }, migrations: [recording([], "1.1.0")] });

        expect(engine.config.services.get("migrations").pending()).toEqual([]);
    });
});

/** A plugin's `extra` that adds the intent `work`, which runs `inner` and records that it ran. */
function workIntent(ran: string[]) {
    return (sous: Parameters<NonNullable<Parameters<typeof engineWith>[0]["extra"]>>[0]) => {
        sous.intents.add({
            intent: "work",
            handle: async (_input: unknown, ctx: Context) => {
                await ctx.run("inner" as never);
                ran.push("work");

                return IntentOutputs.of({ worked: true });
            },
        });
        sous.intents.add({ intent: "inner", handle: () => IntentOutputs.of({}) });
    };
}

describe("every command runs the pending migrations first", () => {
    /**
     * Without a terminal and with no question to ask, the migrations run, once, before the
     * command, which then runs with its own result; what ran is reported, not returned.
     *
     * stored 1.0.0, running 1.2.0; sous work </dev/null  // -> 1.1.0 and 1.2.0 run, then work
     */
    it("should run them without a terminal when no question is left, then run the command", async () => {
        const log: string[] = [];
        const ran: string[] = [];
        const lock: LockState = { lockfile: emptyLock("1.0.0") };
        const { submit, reporter } = await engineWith({ lock, migrations: [recording(log, "1.1.0"), recording(log, "1.2.0")], extra: workIntent(ran) });

        expect((await submit("work")).toPlain()).toEqual({ worked: true });
        expect(log).toEqual(["1.1.0", "1.2.0"]);
        expect(ran).toEqual(["work"]);
        expect(lock.lockfile?.migratedVersion).toBe("1.2.0");
        expect(reporter.at("notice" as never).join("\n")).toContain("2 migrations from a newer version of sous ran; the project is now recorded as migrated to sous 1.2.0.");
    });

    /**
     * Without a terminal, a question nobody can answer fails the command with Luke's message,
     * naming the question; nothing runs, the command included.
     */
    it("should fail the command without a terminal when a question is left", async () => {
        const log: string[] = [];
        const ran: string[] = [];
        const lock: LockState = { lockfile: emptyLock("1.0.0") };
        const { submit } = await engineWith({ lock, migrations: [recording(log, "1.1.0"), recording(log, "1.2.0", { questions: [whereQuestion] })], extra: workIntent(ran) });
        const error = (await submit("work").catch((caught: unknown) => caught)) as SousError;

        expect(error).toBeInstanceOf(SousError);
        expect(error.message).toBe(NOT_MIGRATED_MESSAGE);
        expect(NOT_MIGRATED_MESSAGE).toBe("Sous was upgraded without running migrations, please run 'sous migrate' or 'sous doctor', first");
        expect(error.details).toEqual([`${whereQuestion.message} Answer it with 'sous migrate --answer memories.location=<move|keep> (--yes takes move)'.`]);
        expect(log).toEqual([]);
        expect(ran).toEqual([]);
        expect(lock.lockfile?.migratedVersion).toBe("1.0.0");
    });

    /**
     * With a terminal, it always asks whether to run them, even when they ask nothing; a yes runs
     * them (their own questions are asked next) and then the command.
     */
    it("should ask first with a terminal, then ask the migrations' questions", async () => {
        const log: string[] = [];
        const ran: string[] = [];
        const quiet = await engineWith({ lock: { lockfile: emptyLock("1.0.0") }, migrations: [recording(log, "1.1.0")], extra: workIntent(ran) });
        const yes = scriptedPrompter([true]);

        await quiet.submit("work", {}, yes);

        expect(yes.asked).toEqual(["Run it now, before this command?"]);
        expect(log).toEqual(["1.1.0"]);

        const asking = await engineWith({ lock: { lockfile: emptyLock("1.0.0") }, migrations: [recording(log, "1.1.0", { questions: [whereQuestion] })], extra: workIntent(ran) });
        const both = scriptedPrompter([true, "keep"]);

        await asking.submit("work", {}, both);

        expect(both.asked).toEqual(["Run it now, before this command?", whereQuestion.message]);
        expect(log).toEqual(["1.1.0", '1.1.0 {"memories.location":"keep"}']);
        expect(ran).toEqual(["work", "work"]);
    });

    /** A no fails the command; nothing runs. */
    it("should fail the command when the person says no", async () => {
        const log: string[] = [];
        const ran: string[] = [];
        const lock: LockState = { lockfile: emptyLock("1.0.0") };
        const { submit } = await engineWith({ lock, migrations: [recording(log, "1.1.0")], extra: workIntent(ran) });
        const error = (await submit("work", {}, scriptedPrompter([false])).catch((caught: unknown) => caught)) as SousError;

        expect(error.message).toBe("The command did not run, because the migrations waiting in this project did not run.");
        expect(log).toEqual([]);
        expect(ran).toEqual([]);
        expect(lock.lockfile?.migratedVersion).toBe("1.0.0");
    });

    /** --yes runs them without asking, taking each default, even with a terminal. */
    it("should run them under --yes without asking, taking the defaults", async () => {
        const log: string[] = [];
        const ran: string[] = [];
        const { submit } = await engineWith({ lock: { lockfile: emptyLock("1.0.0") }, migrations: [recording(log, "1.1.0", { questions: [whereQuestion] })], extra: workIntent(ran) });
        const prompter = scriptedPrompter([]);

        await submit("work", {}, prompter, { yes: true });

        expect(prompter.asked).toEqual([]);
        expect(log).toEqual(['1.1.0 {"memories.location":"move"}']);
        expect(ran).toEqual(["work"]);
    });

    /** Under --yes, a question with no default fails the command; nothing runs. */
    it("should fail the command under --yes when a question has no default", async () => {
        const log: string[] = [];
        const { submit } = await engineWith({
            lock: { lockfile: emptyLock("1.0.0") },
            migrations: [recording(log, "1.1.0", { questions: [{ ...whereQuestion, default: undefined }] })],
            extra: workIntent([]),
        });
        const error = (await submit("work", {}, scriptedPrompter([]), { yes: true }).catch((caught: unknown) => caught)) as SousError;

        expect(error.message).toBe(NOT_MIGRATED_MESSAGE);
        expect(error.details).toEqual([`${whereQuestion.message} Answer it with 'sous migrate --answer memories.location=<move|keep>'.`]);
        expect(log).toEqual([]);
    });

    /**
     * --skip-failed-migrations skips a migration that fails for this command only: the run stops
     * there, the project is recorded as migrated to the version before it, the command runs, and
     * the next command tries the skipped one (and the ones after it) again, by the usual rules.
     *
     * stored 1.0.0; 1.0.5 runs, 1.1.0 fails, 1.1.5 waits -> recorded 1.0.5; the next command fails on 1.1.0 again
     */
    it("should skip a failing migration for this command only under --skip-failed-migrations", async () => {
        const log: string[] = [];
        const ran: string[] = [];
        const lock: LockState = { lockfile: emptyLock("1.0.0") };
        const { submit, reporter } = await engineWith({
            lock,
            migrations: [
                recording(log, "1.0.5"),
                recording(log, "1.1.0", {
                    up: () => {
                        throw new Error("disk full");
                    },
                }),
                recording(log, "1.1.5"),
            ],
            extra: workIntent(ran),
        });

        await submit("work", {}, undefined, { "skip-failed-migrations": true });

        expect(log).toEqual(["1.0.5"]);
        expect(ran).toEqual(["work"]);
        expect(lock.lockfile?.migratedVersion).toBe("1.0.5");
        expect(reporter.at("warning" as never)).toEqual([
            'Skipped the migration "Migrate to 1.1.0" [sous 1.1.0] for this command: disk full. It and the migration after it will be tried again by the next command.',
        ]);

        const again = (await submit("work").catch((caught: unknown) => caught)) as SousError;

        expect(again.message).toContain("failed: disk full");
        expect(ran).toEqual(["work"]);
        expect(lock.lockfile?.migratedVersion).toBe("1.0.5");
    });

    /**
     * A migration nobody can answer is skipped the same way under --skip-failed-migrations: nothing
     * is recorded past it, and a later run with a terminal asks it.
     */
    it("should leave an unanswerable migration pending under --skip-failed-migrations", async () => {
        const log: string[] = [];
        const ran: string[] = [];
        const lock: LockState = { lockfile: emptyLock("1.0.0") };
        const { submit } = await engineWith({ lock, migrations: [recording(log, "1.1.0", { questions: [whereQuestion] }), recording(log, "1.1.5")], extra: workIntent(ran) });

        await submit("work", {}, undefined, { "skip-failed-migrations": true });

        expect(log).toEqual([]);
        expect(ran).toEqual(["work"]);
        expect(lock.lockfile?.migratedVersion).toBe("1.0.0");

        await submit("work", {}, scriptedPrompter([true, "keep"]));

        expect(log).toEqual(['1.1.0 {"memories.location":"keep"}', "1.1.5"]);
        expect(lock.lockfile?.migratedVersion).toBe("1.2.0");
    });

    /** Without the flag, a failing migration fails the command, and the error names the flag. */
    it("should fail the command when a migration fails", async () => {
        const ran: string[] = [];
        const { submit } = await engineWith({
            lock: { lockfile: emptyLock("1.0.0") },
            migrations: [
                recording([], "1.1.0", {
                    up: () => {
                        throw new Error("disk full");
                    },
                }),
            ],
            extra: workIntent(ran),
        });
        const error = (await submit("work").catch((caught: unknown) => caught)) as SousError;

        expect(error.message).toContain("failed: disk full");
        expect(error.details).toContain("To run the command anyway, leaving the failed migration for the next command, add --skip-failed-migrations.");
        expect(ran).toEqual([]);
    });

    /** The commands that deal with migrations themselves, or show something about sous, run none first; nothing pending runs nothing. */
    it("should run nothing for the excluded commands or when nothing is pending", async () => {
        const log: string[] = [];
        const pending = await engineWith({ lock: { lockfile: emptyLock("1.0.0") }, migrations: [recording(log, "1.1.0")] });

        await pending.submit("doctor", { dryRun: true });

        expect(log).toEqual([]);
        expect(INTENTS_WITHOUT_MIGRATIONS.has("doctor")).toBe(true);

        const current = await engineWith({ lock: { lockfile: emptyLock("1.2.0") }, migrations: [recording(log, "1.1.0")], extra: workIntent([]) });

        await current.submit("work", {}, scriptedPrompter([]));

        expect(log).toEqual([]);
    });
});

describe("the doctor check for migrations", () => {
    /**
     * sous doctor runs pending migrations without asking first (they ask their own questions),
     * and reports that nothing is left.
     */
    it("should run pending migrations from sous doctor", async () => {
        const log: string[] = [];
        const lock: LockState = { lockfile: emptyLock("1.0.0") };
        const { submit } = await engineWith({ lock, migrations: [recording(log, "1.1.0")] });
        const outputs = await submit("doctor", { only: ["migrations"] });
        const result = outputs.toPlain() as { problems: number; checks: Array<{ id: string; fix?: { result: string } }> };

        expect(log).toEqual(["1.1.0"]);
        expect(lock.lockfile?.migratedVersion).toBe("1.2.0");
        expect(result.problems).toBe(0);
        expect(result.checks[0]).toMatchObject({ id: "migrations", fix: { result: "applied" } });
    });

    /**
     * Passing `--answer` to sous doctor answers a migration's question, and a migration still
     * waiting for an answer is reported, without failing the command.
     */
    it("should pass doctor's answers to the migrations, and not fail while one waits for an answer", async () => {
        const log: string[] = [];
        const answered = await engineWith({ lock: { lockfile: emptyLock("1.0.0") }, migrations: [recording(log, "1.1.0", { questions: [whereQuestion] })] });

        await answered.submit("doctor", { only: ["migrations"], answer: ["memories.location=keep", "apiUrl=x"] });

        expect(log).toEqual(['1.1.0 {"memories.location":"keep"}']);

        const waiting = await engineWith({ lock: { lockfile: emptyLock("1.0.0") }, migrations: [recording([], "1.1.0", { questions: [whereQuestion] })] });
        const outputs = await waiting.submit("doctor", { only: ["migrations"] });
        const result = outputs.toPlain() as { problems: number; checks: Array<{ found: { status: string; details?: string[] } }> };

        expect(outputs.exitCode).toBeUndefined();
        expect(result.problems).toBe(0);
        expect(result.checks[0]?.found.status).toBe("pending");
        expect(result.checks[0]?.found.details).toEqual([
            { text: "Migrate to 1.1.0 [sous 1.1.0] asks:", details: [`${whereQuestion.message} Answer it with --answer memories.location=<move|keep> (--yes takes move).`] },
        ]);
    });

    /**
     * Without a terminal, every waiting migration is listed by name with its own questions, and
     * one that asks nothing says why it waits; the closing line says nothing failed but that they
     * wait, and the exit code stays 0 (#265).
     *
     * three pending migrations, the last one asking; sous doctor --dry-run </dev/null
     * // -> "3 migrations are waiting to run, because sous could not ask the question below without a terminal."
     * // -> "Nothing failed, but 3 migrations are waiting for an answer. Nothing was changed (--dry-run)."
     */
    it("should list each waiting migration with its own questions, and say so in the closing line", async () => {
        const waiting = await engineWith({
            lock: { lockfile: emptyLock("1.0.0") },
            migrations: [recording([], "1.0.5"), recording([], "1.0.8"), recording([], "1.1.0", { questions: [whereQuestion] })],
        });
        const outputs = await waiting.submit("doctor", { only: ["migrations"], dryRun: true });
        const result = outputs.toPlain() as { problems: number; pending: number; checks: Array<{ found: { status: string; summary: string; details?: unknown[] } }> };
        const text = outputs.toText();

        expect(outputs.exitCode).toBeUndefined();
        expect(result).toMatchObject({ problems: 0, pending: 3 });
        expect(result.checks[0]?.found.summary).toBe("3 migrations are waiting to run, because sous could not ask the question below without a terminal.");
        expect(result.checks[0]?.found.details).toEqual([
            "Migrate to 1.0.5 [sous 1.0.5]: it asks nothing, and waits because migrations run in order and none runs until every question is answered.",
            "Migrate to 1.0.8 [sous 1.0.8]: it asks nothing, and waits because migrations run in order and none runs until every question is answered.",
            { text: "Migrate to 1.1.0 [sous 1.1.0] asks:", details: [`${whereQuestion.message} Answer it with --answer memories.location=<move|keep> (--yes takes move).`] },
        ]);
        expect(text).toContain("Nothing failed, but 3 migrations are waiting for an answer. Nothing was changed (--dry-run).");
        expect(text).not.toContain("No problem was found");
    });

    /**
     * A config that does not load may be what a migration repairs (an option a newer sous
     * removed): sous doctor still finds and runs the pending migrations, and migrations.run runs
     * in spite of the config error.
     *
     * config fails; sous doctor --only migrations  // -> the migration runs
     */
    it("should run pending migrations when the config does not load", async () => {
        const log: string[] = [];
        const lock: LockState = { lockfile: emptyLock("1.0.0") };
        const failing = (sous: Parameters<NonNullable<Parameters<typeof engineWith>[0]["extra"]>>[0]) =>
            sous.config.contribute({
                id: "removed-option",
                contribute() {
                    throw new ConfigError("compilation.targets[0].outputs[0]._if: '_if' was removed.");
                },
            });
        const { submit } = await engineWith({ lock, migrations: [recording(log, "1.1.0")], extra: failing, configFails: true });
        const result = (await submit("doctor", { only: ["migrations"] })).toPlain() as { checks: Array<{ id: string; fix?: { result: string } }> };

        expect(log).toEqual(["1.1.0"]);
        expect(result.checks[0]).toMatchObject({ id: "migrations", fix: { result: "applied" } });
    });
});
