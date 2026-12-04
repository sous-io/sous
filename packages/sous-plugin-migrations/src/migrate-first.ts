/**
 * Every command runs the pending migrations first (the `*.before` listener). Luke's ruling
 * (2026-12-03): "every command runs migrations if they're pending. We resolve if it has any
 * questions, first."
 *
 * 1. The questions are worked out first: a dry run of `migrations.run` answers what the config
 *    (and, under `--yes`, each default) answers, and lists the rest.
 * 2. With a terminal and without `--yes`, it asks whether to run them, always; a no fails the
 *    command. The migrations then ask their own questions.
 * 3. Without a terminal, or under `--yes`, a question left unanswered fails the command with
 *    {@link NOT_MIGRATED_MESSAGE}; with none, they run.
 * 4. Under `--skip-failed-migrations`, a migration that fails or cannot be answered is skipped for
 *    this run: the ones before it are recorded as run, it and every one after it stay pending (the
 *    next command tries them again, by these same rules), and the command runs.
 *
 * It runs only for the intent a chain was started with, once per chain, and never for the
 * intents in {@link INTENTS_WITHOUT_MIGRATIONS}. What the migrations did is reported through the
 * chain's reporter (standard error), so the command's own result stays clean.
 */

import { LogLevel, SousError, type Context, type IntentBeforeEvent } from "@sous-io/sous-plugin-api";
import { answerHint } from "./run.js";
import type { MigrationsRunInput, MigrationsRunResult, MigrationsService } from "./types.js";

/**
 * The commands that do not run the migrations first: the ones that run them or upgrade sous (they
 * deal with them), and the ones that show something about sous rather than work on the project.
 */
export const INTENTS_WITHOUT_MIGRATIONS: ReadonlySet<string> = new Set([
    "doctor",
    "migrations.run",
    "upgrade",
    "help",
    "version",
    "completion",
    "completion.words",
    "mcp.serve",
    "timings.show",
]);

/** The error of a command that could not run the migrations without a terminal. Luke's words, verbatim. */
export const NOT_MIGRATED_MESSAGE = "Sous was upgraded without running migrations, please run 'sous migrate' or 'sous doctor', first";

/** "1 migration", "3 migrations". */
function migrationsCount(count: number): string {
    return count === 1 ? "1 migration" : `${count} migrations`;
}

/** Ends a description with a period, so the outcome after it reads as its own sentence. */
function sentence(text: string): string {
    return /[.!?]$/.test(text) ? text : `${text}.`;
}

/** The global arguments the listener reads, from `ctx.globals`. */
function flagsOf(ctx: Context): { yes: boolean; skip: boolean } {
    return { yes: ctx.globals.yes === true, skip: ctx.globals["skip-failed-migrations"] === true };
}

/** Makes the `*.before` listener. */
export function migrateFirst(): (event: IntentBeforeEvent, ctx: Context) => Promise<void> {
    const checked = new Set<number>();

    return async (event, ctx) => {
        const chain = ctx.chain;

        if (chain === undefined || chain.intent !== event.intent || checked.has(chain.id) || INTENTS_WITHOUT_MIGRATIONS.has(event.intent)) {
            return;
        }

        checked.add(chain.id);

        if (ctx.project === undefined || !ctx.services.has("migrations")) {
            return;
        }

        let count = 0;

        // Anything that goes wrong while looking (a lockfile that does not parse) is left to the
        // command, which reports it in its own words.
        try {
            count = (ctx.services.get("migrations") as MigrationsService).pending().length;
        } catch {
            return;
        }

        if (count === 0) {
            return;
        }

        const { yes, skip } = flagsOf(ctx);
        const input: MigrationsRunInput = { ...(yes ? { yes: true } : {}), ...(skip ? { skipFailedMigrations: true } : {}) };
        const planned = (await ctx.run("migrations.run", { ...input, dryRun: true })).toPlain() as MigrationsRunResult;

        if (!yes && ctx.prompter.interactive) {
            ctx.reporter.list(
                planned.migrations.map((report) => `${report.description} [sous ${report.version}]`),
                { title: `${migrationsCount(count)} from a newer version of sous ${count === 1 ? "is" : "are"} waiting to run in this project:` },
                LogLevel.Notice,
            );

            const run = await ctx.prompter.confirm({ message: `Run ${count === 1 ? "it" : "them"} now, before this command?`, default: true, answeredBy: "--yes" });

            if (!run) {
                throw new SousError("The command did not run, because the migrations waiting in this project did not run.", {
                    details: ["Run them with 'sous migrate', or run the command again with --yes."],
                });
            }
        } else if (planned.unanswered.length > 0 && !skip) {
            throw new SousError(NOT_MIGRATED_MESSAGE, {
                details: planned.unanswered.map((question) => `${question.message} Answer it with 'sous migrate ${answerHint(question.question, question.values, question.default)}'.`),
            });
        }

        const result = (await ctx.run("migrations.run", input)).toPlain() as MigrationsRunResult;

        // Answers the dry run could not foresee (the config changed between the two) leave nothing run.
        if (result.unanswered.length > 0) {
            throw new SousError(NOT_MIGRATED_MESSAGE);
        }

        const ran = result.migrations.filter((report) => report.result === "ran");

        for (const report of result.migrations.filter((entry) => entry.result === "skipped")) {
            const after = result.migrations.filter((entry) => entry.result === "not-run").length;

            ctx.reporter.warning(
                `Skipped the migration "${report.description}" [sous ${report.version}] for this command: ${sentence(report.error ?? "it could not run")} It${after === 0 ? "" : ` and the ${after === 1 ? "migration" : `${after} migrations`} after it`} will be tried again by the next command.`,
            );
        }

        if (ran.length > 0) {
            ctx.reporter.list(
                ran.map((report) => `${sentence(report.description)}${report.outcome?.summary === undefined ? "" : ` ${report.outcome.summary}`}`),
                { title: `${migrationsCount(ran.length)} from a newer version of sous ran; the project is now recorded as migrated to sous ${result.to}.` },
                LogLevel.Notice,
            );
        }

        // The command runs against what the migrations wrote. A parallel chain cannot rebuild the
        // config while other chains use it; the next chain gets the new one.
        if (result.to !== result.from) {
            if (chain.parallel) {
                ctx.configChanged();
            } else {
                await ctx.refreshConfig();
            }
        }
    };
}
