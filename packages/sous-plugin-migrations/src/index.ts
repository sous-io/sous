/**
 * sous-plugin-migrations: sous's own migrations. A plugin adds one with
 * `sous.migrations.add({ version, order, up })`; the project's lockfile records the version of
 * sous whose migrations it last ran (`migratedVersion`); `migrations.run` (`sous migrate`) runs the
 * pending ones, and every other command runs them first (`migrate-first.ts`), with `--yes` and
 * `--skip-failed-migrations`, the global arguments this plugin adds.
 *
 * The contract other plugins code against is `./types.ts`.
 */

import { definePlugin, jsonSchema, type PluginDefinition } from "@sous-io/sous-plugin-api";
import { DOCTOR_CHECK_ORDER, type DoctorCheckEntity } from "@sous-io/sous-plugin-doctor";
import type {} from "@sous-io/sous-plugin-cli/types";
import type {} from "@sous-io/sous-plugin-recipes/types";
import { migrateFirst } from "./migrate-first.js";
import { DEFAULT_ORDER, isVersion } from "./pending.js";
import { answerHint, valuesOf } from "./run.js";
import { createMigrationsService } from "./service.js";
import type { MigrationDefinition, MigrationEntity, MigrationsRunInput, MigrationsRunResult, MigrationsService } from "./types.js";
import "./types.js";
import packageJson from "../package.json" with { type: "json" };

/** The plugin's name. */
export const PLUGIN_NAME = "@sous-io/sous-plugin-migrations";

/** The `migration` kind's schema. `up` and `answered` are functions, which JSON Schema cannot describe. */
const migrationSchema = jsonSchema<MigrationEntity>({
    type: "object",
    required: ["id", "version", "order", "description", "plugin"],
    properties: {
        id: { type: "string" },
        version: { type: "string", description: "The version of sous this migration belongs to." },
        order: { type: "number", description: "Among migrations of one version, a higher number runs later." },
        description: { type: "string" },
        plugin: { type: "string" },
    },
});

const runInput = jsonSchema<MigrationsRunInput>({
    type: "object",
    properties: {
        yes: { type: "boolean", default: false, description: "Take every question's default instead of asking." },
        answer: { type: "array", items: { type: "string" }, description: "Answer a migration's question ahead of time, as <name>=<value>." },
        dryRun: { type: "boolean", default: false, description: "List the pending migrations and their answers, and change nothing." },
        skipFailedMigrations: { type: "boolean", default: false, description: "Skip a migration that fails or asks a question nobody can answer, and run the rest; a skipped migration never runs again." },
    },
    additionalProperties: false,
});

/** Turns what a plugin passed to `sous.migrations.add` into the entity, checking the version. */
export function toEntity(migration: MigrationDefinition, plugin: string, index: number): MigrationEntity {
    if (typeof migration.version !== "string" || !isVersion(migration.version)) {
        throw new Error(`${plugin} added a migration whose version "${String(migration.version)}" is not a version such as 1.2.0.`);
    }

    if (typeof migration.up !== "function") {
        throw new Error(`${plugin} added the migration for sous ${migration.version} without an up function.`);
    }

    const id = migration.id ?? `${plugin}@${migration.version}#${index}`;

    return {
        id,
        version: migration.version,
        order: migration.order ?? DEFAULT_ORDER,
        description: migration.description ?? `The migration ${id}`,
        plugin,
        up: migration.up,
        ...(migration.questions === undefined ? {} : { questions: migration.questions }),
    };
}

/** The doctor check for pending migrations: its fix runs them, and they ask their own questions. */
export const migrationsCheck: DoctorCheckEntity = {
    id: "migrations",
    order: DOCTOR_CHECK_ORDER.migrations,
    description: "Every migration for this version of sous has run",
    confirm: false,
    check(ctx, run) {
        // A config that does not load may be what a migration repairs (an option a newer sous
        // removed), so the check still looks; only when the lockfile cannot be read does it skip.
        let pending: MigrationEntity[];

        try {
            pending = (ctx.services.get("migrations") as MigrationsService).pending();
        } catch (error) {
            if (run.configFailed) {
                return { status: "skipped", summary: "Skipped: the config did not load." };
            }

            throw error;
        }

        if (pending.length === 0) {
            return { status: "ok" };
        }

        // Without a terminal, --yes or an answer, a question cannot be answered, so nothing would
        // run (spec 19, 7-e). That waits on a person rather than being a problem: it does not fail
        // the command, which scripts calling `sous doctor` rely on.
        const given = new Set(answersForMigrations(ctx, run.answers).map((entry) => entry.slice(0, entry.indexOf("=")).trim()));
        const unanswered = (migration: MigrationEntity) => (migration.questions ?? []).filter((question) => question.answered?.(ctx, {}) === undefined && !given.has(question.id));
        const waiting = run.yes || ctx.prompter.interactive ? 0 : pending.reduce((count, migration) => count + unanswered(migration).length, 0);

        if (waiting > 0) {
            // Each migration by name, with the questions it asks under it; one that asks nothing
            // waits too, because none runs until every question is answered (#265).
            return {
                status: "pending",
                summary: `${pending.length === 1 ? "1 migration is" : `${pending.length} migrations are`} waiting to run, because sous could not ask ${waiting === 1 ? "the question" : `the ${waiting} questions`} below without a terminal.`,
                details: pending.map((migration) => {
                    const questions = unanswered(migration);
                    const name = `${migration.description} [sous ${migration.version}]`;

                    return questions.length === 0
                        ? `${name}: it asks nothing, and waits because migrations run in order and none runs until every question is answered.`
                        : { text: `${name} asks:`, details: questions.map((question) => `${question.message} Answer it with ${answerHint(question.id, valuesOf(question), question.default)}.`) };
                }),
                waiting: { count: pending.length, label: pending.length === 1 ? "1 migration" : `${pending.length} migrations` },
            };
        }

        return {
            status: "problem",
            summary: `${pending.length === 1 ? "1 migration is" : `${pending.length} migrations are`} waiting to run.`,
            details: pending.map((migration) => `${migration.description} [sous ${migration.version}]`),
            fix: "Run the pending migrations",
        };
    },
    async fix(ctx, run) {
        const outputs = await ctx.run("migrations.run", { ...(run.yes ? { yes: true } : {}), ...(run.answers.length === 0 ? {} : { answer: answersForMigrations(ctx, run.answers) }) });
        const result = outputs.toPlain() as MigrationsRunResult;

        if (result.unanswered.length > 0) {
            return {
                summary: `No migration ran: sous could not ask ${result.unanswered.length === 1 ? "this question" : "these questions"} without a terminal, and none runs until every question is answered.`,
                details: result.unanswered.map((question) => `${question.message} Answer it with ${answerHint(question.question, question.values, question.default)}.`),
            };
        }

        return {
            summary: `${result.migrations.length === 1 ? "1 migration ran" : `${result.migrations.length} migrations ran`}; the project is recorded as migrated to sous ${result.to}.`,
            details: result.migrations.map((report) => `${report.description}${report.outcome?.summary === undefined ? "" : `: ${report.outcome.summary}`}`),
        };
    },
};

/**
 * The `--answer` entries of `sous doctor` that answer a migration's question: `sous doctor` takes
 * one `--answer` list for migrations and recipe variables alike.
 */
function answersForMigrations(ctx: Parameters<NonNullable<DoctorCheckEntity["fix"]>>[0], answers: readonly string[]): string[] {
    const ids = new Set((ctx.services.get("migrations") as MigrationsService).all().flatMap((migration) => (migration.questions ?? []).map((question) => question.id)));

    return answers.filter((entry) => ids.has(entry.slice(0, Math.max(0, entry.indexOf("="))).trim()));
}

/** The plugin. */
export const migrationsPlugin: PluginDefinition = definePlugin({
    name: PLUGIN_NAME,
    version: packageJson.version,
    description: "Sous's own migrations, the version a project last migrated to, and running the pending ones before every command.",
    dependsOn: {
        "@sous-io/sous-plugin-doctor": `^${packageJson.version}`,
    },

    register(sous) {
        sous.entities.define("migration", migrationSchema, {
            description: "A step that brings a project's files in line with a newer version of sous.",
        });

        const counts = new Map<string, number>();

        sous.extensions.add("migrations", (other) => ({
            add(migration: MigrationDefinition) {
                const index = (counts.get(other.plugin.name) ?? 0) + 1;

                counts.set(other.plugin.name, index);
                other.entities.add("migration", toEntity(migration, other.plugin.name, index));
            },
        }));

        sous.services.add("migrations", (_config, ctx) => createMigrationsService(ctx, sous.engine.app.version), { lifetime: "config" });

        sous.entities.add("doctor-check", migrationsCheck);

        sous.intents.add({
            intent: "migrations.run",
            summary: "Run the migrations from newer versions of sous that this project has not run",
            description:
                "Every command runs them first, asking before it does; this runs them on their own. Each question a " +
                "migration asks can be answered ahead with --answer, or with its default by --yes.",
            input: runInput,
            requiresProject: true,
            // A migration may be what makes the config load again (an option a newer sous removed).
            toleratesConfigErrors: true,
            cli: {
                command: ["migrate"],
                // The name before `sous migrate`; `sous upgrade` runs it in the new copy, which may be a version without `migrate`.
                hiddenAliases: [["migrations", "run"]],
                flags: { yes: { short: "y", aliases: ["force"] } },
                examples: ["sous migrate", "sous migrate --dry-run", "sous migrate --yes", "sous migrate --answer memories.location=keep", "sous migrate --skip-failed-migrations"],
            },
            load: () => import("./run.js"),
        });

        // `--yes` and `--skip-failed-migrations` on every command: the CLI hands them to every chain as
        // `ctx.globals`. A command whose own flag is spelled `--yes` (or `--force`) shares its value.
        sous.entities.add("cli-global-argument", {
            id: "yes",
            schema: jsonSchema<boolean>({ type: "boolean", default: false }),
            short: "y",
            aliases: ["force"],
            description: "Run the migrations waiting in this project without asking, taking each question's default.",
        });
        sous.entities.add("cli-global-argument", {
            id: "skip-failed-migrations",
            schema: jsonSchema<boolean>({ type: "boolean", default: false }),
            description: "Skip a waiting migration that fails or cannot be answered, for good, and run the command.",
        });

        sous.on("*.before", migrateFirst());

        // A project's first lockfile records the running version: nothing an older version wrote is
        // there to migrate (spec 19: "`sous init` stores the running version in a new project").
        sous.on("recipes.locked", async (event, ctx) => {
            if (event.payload.created === true && ctx.services.has("recipes.lock")) {
                const lock = ctx.services.get("recipes.lock");

                if (lock.migratedVersion() === undefined && isVersion(ctx.engine.app.version)) {
                    await lock.setMigratedVersion(ctx.engine.app.version);
                }
            }
        });
    },
});

export default migrationsPlugin;

export { orderMigrations, pendingMigrations, versionReached, versionToStore, DEFAULT_ORDER } from "./pending.js";
export { INTENTS_WITHOUT_MIGRATIONS, migrateFirst, NOT_MIGRATED_MESSAGE } from "./migrate-first.js";
export { answerHint } from "./run.js";
export type * from "./types.js";
