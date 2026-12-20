/**
 * The error classes every plugin throws and every front end recognizes.
 *
 * A front end turns an error into a message and an exit code. Errors are recognized by their
 * `sousErrorKind` as well as by class, so two copies of this package never confuse a front end.
 */

/** The kind of a sous error, one per class. */
export type SousErrorKind =
    | "sous"
    | "config"
    | "input"
    | "non-interactive"
    | "cancelled"
    | "loop"
    | "plugin"
    | "conflict"
    | "not-found"
    | "budget";

/** Options every sous error accepts. */
export interface SousErrorOptions {
    /** The error that caused this one. */
    cause?: unknown;
    /** More lines that explain it or say how to fix it, shown under the message. */
    details?: readonly string[];
    /** The exit code a CLI should use. Default 1. */
    exitCode?: number;
}

/** The base of every error sous and its plugins throw on purpose. */
export class SousError extends Error {
    /** Identifies sous errors across copies of this package. */
    readonly sousErrorKind: SousErrorKind = "sous";
    /** More lines that explain the error or say how to fix it. */
    readonly details: readonly string[];
    /** The exit code a CLI should use. */
    readonly exitCode: number;

    constructor(message: string, options: SousErrorOptions = {}) {
        super(message, options.cause === undefined ? undefined : { cause: options.cause });
        this.name = new.target.name;
        this.details = options.details ?? [];
        this.exitCode = options.exitCode ?? 1;
    }
}

/** The config could not be built, or is not valid. */
export class ConfigError extends SousError {
    override readonly sousErrorKind: SousErrorKind = "config";
}

/** What `NeedsNewerSousError` records about the file it refused. */
export interface NeedsNewerSousFacts {
    /** The file, as a path or another label naming where it came from. */
    readonly file: string;
    /** The format's name, a Title Case proper noun: `Recipe Manifest`, `Lockfile`. */
    readonly format: string;
    /** The format version the file is written in. */
    readonly found: number;
    /** The newest version of that format this Sous reads. */
    readonly newest: number;
    /** The running Sous's version. */
    readonly running: string;
}

/**
 * A file is written in a newer version of its format than this Sous reads, so Sous refuses to read
 * it rather than misread it, and never changes it. The message names the file and both versions,
 * and ends by naming `sous upgrade`, the command that installs a newer Sous.
 *
 * ```text
 * The file /work/.sous/sous.lock.json is written in Lockfile Format Version 2, and this Sous
 * (version 1.7.0) reads Lockfile Format Version 1 at the newest. Sous did not change the file. Run
 * "sous upgrade" to install a newer Sous.
 * ```
 */
export class NeedsNewerSousError extends ConfigError {
    /** The file it refused. */
    readonly file: string;
    /** The format's name, in Title Case. */
    readonly format: string;
    /** The format version the file is written in. */
    readonly found: number;
    /** The newest version of the format this Sous reads. */
    readonly newest: number;
    /** The running Sous's version. */
    readonly running: string;

    constructor(facts: NeedsNewerSousFacts, options: SousErrorOptions = {}) {
        super(
            `The file ${facts.file} is written in ${facts.format} Format Version ${facts.found}, and this Sous ` +
                `(version ${facts.running}) reads ${facts.format} Format Version ${facts.newest} at the newest. ` +
                `Sous did not change the file. Run "sous upgrade" to install a newer Sous.`,
            options,
        );
        this.file = facts.file;
        this.format = facts.format;
        this.found = facts.found;
        this.newest = facts.newest;
        this.running = facts.running;
    }
}

/** What `SousRequirementError` records about the requirement this Sous does not meet. */
export interface SousRequirementFacts {
    /** What states the requirement, as the message opens with it: a file path, or a recipe key (`acme/widget`). */
    readonly subject: string;
    /** The range of Sous versions it requires, as stored: `>=1.8.0`. */
    readonly range: string;
    /** The running Sous's version. */
    readonly running: string;
}

/**
 * A file or a recipe states that it requires a range of Sous versions the running Sous is outside.
 * The message names what states it, the range and the running version, and ends by naming
 * `sous upgrade`.
 *
 * ```text
 * acme/widget requires Sous >=1.8.0, and this is Sous 1.7.0. Run "sous upgrade" to install a
 * newer Sous.
 * ```
 */
export class SousRequirementError extends ConfigError {
    /** What states the requirement. */
    readonly subject: string;
    /** The range it requires. */
    readonly range: string;
    /** The running Sous's version. */
    readonly running: string;

    constructor(facts: SousRequirementFacts, options: SousErrorOptions = {}) {
        super(`${facts.subject} requires Sous ${facts.range}, and this is Sous ${facts.running}. Run "sous upgrade" to install a newer Sous.`, options);
        this.subject = facts.subject;
        this.range = facts.range;
        this.running = facts.running;
    }
}

/** One problem with an intent's input, or a config value: where, and what. */
export interface InputIssue {
    /** Where, as a path string (`ref`, `targets[2].id`); `""` for the value itself. */
    path: string;
    message: string;
}

/** An intent's input did not match its schema. */
export class InputError extends SousError {
    override readonly sousErrorKind: SousErrorKind = "input";
    /** The intent whose input was wrong. */
    readonly intent: string;
    /** Every problem found. */
    readonly issues: readonly InputIssue[];

    constructor(intent: string, issues: readonly InputIssue[], options: SousErrorOptions = {}) {
        super(`The input to "${intent}" is not valid.`, {
            exitCode: 2,
            ...options,
            details: options.details ?? issues.map((issue) => (issue.path ? `${issue.path}: ${issue.message}` : issue.message)),
        });
        this.intent = intent;
        this.issues = issues;
    }
}

/**
 * A question could not be asked, because nothing can answer it in this run. The message
 * names the question and the flag or argument that answers it ahead of time.
 */
export class NonInteractiveError extends SousError {
    override readonly sousErrorKind: SousErrorKind = "non-interactive";
    /** The question that could not be asked. */
    readonly question: string;
    /** The flag or argument that answers it, such as `--yes`. */
    readonly answeredBy: string | undefined;

    constructor(question: string, answeredBy: string | undefined, options: SousErrorOptions = {}) {
        const fix = answeredBy ? ` Pass ${answeredBy} to answer it ahead of time.` : "";

        // Exit code 1, as before the refactor: only a command line the CLI could not parse exits 2.
        super(`sous needed to ask "${question}" but cannot ask questions in this run.${fix}`, options);
        this.question = question;
        this.answeredBy = answeredBy;
    }
}

/** A listener cancelled an intent or an event on purpose; `reason` says why. */
export class CancelledError extends SousError {
    override readonly sousErrorKind: SousErrorKind = "cancelled";
    /** What was cancelled: an intent or an event name. */
    readonly target: string;
    /** The reason the listener gave. */
    readonly reason: string;
    /** The plugin whose listener cancelled it. */
    readonly cancelledBy: string | undefined;

    constructor(target: string, reason: string, cancelledBy?: string, options: SousErrorOptions = {}) {
        const by = cancelledBy ? ` (cancelled by ${cancelledBy})` : "";

        super(`"${target}" was cancelled: ${reason}${by}`, options);
        this.target = target;
        this.reason = reason;
        this.cancelledBy = cancelledBy;
    }
}

/** The engine found a loop: the config did not settle, or calls nested past a limit. */
export class LoopError extends SousError {
    override readonly sousErrorKind: SousErrorKind = "loop";
    /** Which limit was passed, as named under the `limits` config key. */
    readonly limit: string;

    constructor(limit: string, message: string, options: SousErrorOptions = {}) {
        super(message, options);
        this.limit = limit;
    }
}

/** A plugin could not be found, loaded or registered, or a plugin it depends on is missing. */
export class PluginError extends SousError {
    override readonly sousErrorKind: SousErrorKind = "plugin";
    /** The plugin, by name or by the specifier it was asked for under. */
    readonly plugin: string;

    constructor(plugin: string, message: string, options: SousErrorOptions = {}) {
        super(message, options);
        this.plugin = plugin;
    }
}

/**
 * Two plugins claim the same thing (a service replacement, an intent, a CLI command) and the
 * config does not pick one. The message names both and the config key that picks one.
 */
export class ConflictError extends SousError {
    override readonly sousErrorKind: SousErrorKind = "conflict";
    /** What is claimed twice. */
    readonly subject: string;
    /** The plugins claiming it. */
    readonly plugins: readonly string[];

    constructor(subject: string, plugins: readonly string[], message: string, options: SousErrorOptions = {}) {
        super(message, options);
        this.subject = subject;
        this.plugins = plugins;
    }
}

/** No plugin provides the intent, service, entity or front end asked for. */
export class NotFoundError extends SousError {
    override readonly sousErrorKind: SousErrorKind = "not-found";
    /** What kind of thing was asked for: `intent`, `service`, `entity`, `front end`. */
    readonly thing: string;
    /** Its name or id. */
    readonly id: string;

    constructor(thing: string, id: string, message?: string, options: SousErrorOptions = {}) {
        super(message ?? `No plugin provides the ${thing} "${id}".`, options);
        this.thing = thing;
        this.id = id;
    }
}

/**
 * Whether a value is a sous error, by class or by its `sousErrorKind` (so a second copy of this
 * package is still recognized).
 */
export function isSousError(value: unknown): value is SousError {
    return (
        value instanceof SousError ||
        (value instanceof Error && typeof (value as { sousErrorKind?: unknown }).sousErrorKind === "string")
    );
}

/** Whether a value is a sous error of one kind. */
export function isSousErrorOfKind(value: unknown, kind: SousErrorKind): value is SousError {
    return isSousError(value) && value.sousErrorKind === kind;
}
