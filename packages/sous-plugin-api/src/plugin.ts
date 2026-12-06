import type { ContributorDefinition, RunPlan } from "./config.js";
import type { Environment, EngineHandle, ProjectInfo } from "./context.js";
import type { EntityKindOptions, EntityReader } from "./entities.js";
import type { HandlerRegistry } from "./handlers.js";
import type { EventFor, EventForPattern, EventPattern, EventPayload, Listener, ListenerOptions } from "./events.js";
import type { IntentDefinition, IntentWrapper, IntentInputOf } from "./intents.js";
import type { EntityKind, EntityType, IntentReturn, ServiceName, ServiceType } from "./registry.js";
import type { Reporter } from "./reporter.js";
import type { SousSchema } from "./schema.js";
import type { ServiceFactory, ServiceOptions, ServiceReader, ServiceWrapper } from "./services.js";

/**
 * A plugin: a module that registers contributors, intents, listeners, services and entities. Its module's default export is the definition.
 */
export interface PluginDefinition {
    /** The package name: `sous-plugin-diagrams`, `@sous-io/sous-plugin-skills`. */
    name: string;
    /** Its version, checked against other plugins' `dependsOn`. */
    version?: string;
    /** One sentence saying what it adds. */
    description?: string;
    /**
     * Plugins this one needs, with semver ranges. Sous stops before any intent runs when one is
     * missing, or loaded at a version outside its range, and names it. A plugin may also bring in
     * other plugins as its own dependencies (`sous.plugins.add`); users can set their options or
     * disable them by name, like any other plugin.
     *
     * Ruling by Luke Chavers (2026-10-25): "I think its also appropriate for plugins to declare
     * dependency on other plugins, with a version, and also be able to say "my config processing
     * should always come after x plugin" (or before)."
     */
    dependsOn?: Readonly<Record<string, string>>;
    /** The default `before` of every contributor it adds; `ContributorDefinition.applyOrder` says how it combines with the number. */
    before?: readonly string[];
    /** The default `after` of every contributor it adds. */
    after?: readonly string[];
    /**
     * Service and intent names this plugin's contract declares for other plugins to implement
     * (`compiler.namespace-resolver`). Another plugin registering one is expected, so sous does not
     * warn that it starts with this plugin's prefix.
     */
    implementable?: readonly string[];
    /** Runs once, when the plugin loads during config building. */
    register(sous: Sous): void | Promise<void>;
}

/**
 * Declares a plugin. It only gives the definition its type.
 *
 * ```ts
 * export default definePlugin({
 *     name: "sous-plugin-diagrams",
 *     version: "1.0.0",
 *     dependsOn: { "@sous-io/sous-plugin-skills": "^1.0.0" },
 *
 *     register(sous) {
 *         sous.intents.add({ intent: "diagrams.render", handle: async () => ({ rendered: 0 }) });
 *     },
 * });
 * ```
 */
export function definePlugin<const T extends PluginDefinition>(definition: T): T {
    return definition;
}

/** A front end: the CLI, the MCP server, a web GUI. */
export interface FrontEndDefinition {
    /** `cli`, `mcp`, `web`. */
    id: string;
    /** Takes over after the config is built: turns its input into submitted chains. */
    start(engine: EngineHandle, argv: readonly string[]): void | Promise<void>;
    /**
     * Whether `argv` needs the built config (`boolean = true`). It is asked on the config of the
     * built-in plugins' registrations alone; `false` lets the application start the front end without
     * building the config when the project loads no further plugin.
     */
    needsConfig?(engine: EngineHandle, argv: readonly string[]): boolean;
    /**
     * What `argv` will run, read before the config is built (asked on the config of the built-in
     * plugins' registrations alone), or `undefined` when it cannot tell. The application passes it to
     * the config build as `plan`.
     */
    plan?(engine: EngineHandle, argv: readonly string[]): RunPlan | undefined;
}

/** `sous.intents`. */
export interface IntentRegistry {
    /** Adds an intent. Two plugins adding one name is an error naming both, unless `intents.replace` picks one. */
    add<const N extends string, S extends SousSchema = SousSchema>(definition: IntentDefinition<N, S>): void;
    /** Wraps an intent's handler. */
    wrap<N extends string>(intent: N, wrapper: IntentWrapper<IntentInputOf<N, unknown>, IntentReturn<N>>): void;
    /**
     * The intents the calling code runs inside, outermost first; `[]` outside any intent. Each run
     * of an intent is one object, the same on every call, from its `.before` listeners to its
     * `.after` or `.error` listeners, so it can key a `WeakMap`. Code a chain runs (its listeners,
     * services and a config build it starts) sees that chain only, never another running beside it.
     *
     * ```ts
     * sous.intents.running(); // inside `build` run by `update`: [{ intent: "update", ... }, { intent: "build", ... }]
     * ```
     */
    running(): readonly RunningIntent[];
}

/** One run of an intent, as {@link IntentRegistry.running} lists it. */
export interface RunningIntent {
    readonly intent: string;
    /** Its checked input, as its `.before` listeners left it. */
    readonly input: unknown;
}

/** `sous.services`. */
export interface ServiceRegistry extends ServiceReader {
    /** Adds a service with a lifetime. */
    add<N extends ServiceName>(name: N, factory: ServiceFactory<ServiceType<N>>, options?: ServiceOptions): void;
    /** Wraps a service. Wrappers stack in plugin order. */
    wrap<N extends ServiceName>(name: N, wrapper: ServiceWrapper<ServiceType<N>>): void;
    /**
     * Replaces a service. Two plugins replacing one is an error, unless the config picks one
     * (`services.replace."<name>": "<plugin>"`); sous then warns on every run that the other
     * plugin may not work as expected.
     *
     * The config's pick is an escape hatch for an edge case, and it has a cost. Ruling by Luke
     * Chavers (2026-10-28): "sure, its an edge case, but we give the user an escape hatch. I would
     * only say, though, that doing that will likely have unintended side-effects."
     */
    replace<N extends ServiceName>(name: N, factory: ServiceFactory<ServiceType<N>>, options?: ServiceOptions): void;
}

/** `sous.entities`. */
export interface EntityRegistry extends EntityReader {
    /** Defines a kind, with the schema every entry is checked against. */
    define(kind: string, schema: SousSchema, options?: EntityKindOptions): void;
    /**
     * Adds an entity whose existence does not depend on the config.
 *
 * An entity's methods must not use `this`: the engine stores a copy of each entry (its schema
 * check and its method timing make one), so `this` is not the object the plugin made. Close over
 * what a method needs instead:
 *
 * ```ts
 * const root = ".codex";
 *
 * sous.entities.add("skill-target", {
 *     id: "codex",
 *     directory: () => root,          // not `() => this.root`
 * });
 * ```
     */
    add<K extends EntityKind>(kind: K, entry: EntityType<K>): void;
}

/**
 * The namespaces plugins add to the `sous` object, by name (`sous.migrations`). A plugin declares
 * its own with declaration merging and adds it with `sous.extensions.add`:
 *
 * ```ts
 * declare module "@sous-io/sous-plugin-api" {
 *     interface SousExtensions {
 *         migrations: { add(migration: MigrationDefinition): void };
 *     }
 * }
 *
 * sous.extensions.add("migrations", (other) => ({
 *     add: (migration) => other.entities.add("migration", toEntity(migration)),
 * }));
 * ```
 *
 * A plugin that registers after it then calls `sous.migrations.add(...)`, and what it adds is
 * recorded as its own registration, since the factory receives that plugin's `sous`.
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface SousExtensions {}

/** Makes the value of one extension for one plugin's `sous` object. */
export type SousExtensionFactory<T> = (sous: Sous) => T;

/**
 * What `register(sous)` receives: everything a plugin uses, scoped to that plugin, so every
 * registration is recorded with it. Each namespace another plugin added with
 * `sous.extensions.add` is there too, by its name.
 */
export interface Sous extends SousExtensions {
    /** Adds a namespace to the `sous` object of every plugin, this one included (see {@link SousExtensions}). */
    readonly extensions: {
        add<K extends keyof SousExtensions & string>(name: K, factory: SousExtensionFactory<SousExtensions[K]>): void;
    };
    /** The plugin registering. */
    readonly plugin: { readonly name: string; readonly version: string | undefined };
    readonly project: ProjectInfo | undefined;
    readonly env: Environment;
    /** The engine's reporter, for messages outside any chain. */
    readonly reporter: Reporter;
    /** The engine, as front ends and background intents use it. */
    readonly engine: EngineHandle;

    readonly config: {
        /** Adds a contributor. */
        contribute(definition: ContributorDefinition): void;
    };
    readonly intents: IntentRegistry;
    readonly services: ServiceRegistry;
    readonly entities: EntityRegistry;
    /** Adds handlers: functions run for a purpose (`check`, `uninstall`, ...). Needs `@sous-io/sous-plugin-handlers`. */
    readonly handlers: HandlerRegistry;
    readonly plugins: {
        /** Brings in another plugin as this one's own dependency; users may still disable it by name. */
        add(plugin: PluginDefinition | string): Promise<void>;
    };
    readonly frontEnds: {
        /** Adds a front end. */
        add(definition: FrontEndDefinition): void;
    };

    /** Listens for an event by name, wildcard or regular expression. */
    on<const P extends EventPattern>(pattern: P, listener: Listener<EventForPattern<P>>, options?: ListenerOptions): void;
    /** Listens once, then removes itself. */
    once<const P extends EventPattern>(pattern: P, listener: Listener<EventForPattern<P>>, options?: ListenerOptions): void;
    /** Removes a listener added with the same pattern. */
    off(pattern: EventPattern, listener: Listener<never>): void;
    /** Fires an event and waits for every listener. */
    emit<N extends string>(name: N, payload?: EventPayload<N>): Promise<EventFor<N>>;
}
