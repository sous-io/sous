/**
 * Stand-ins for the owners the published-data code works through: a ref parser for the forms the
 * tests write (the same forms sous-plugin-authoring's stand-ins parse), the ref format, and the
 * repository hosts a test names. The index parser is the real one.
 */

import { BufferedReporter, ConfigError, type EntityReader } from "@sous-io/sous-plugin-api";
import { indexFileFormat } from "@sous-io/sous-plugin-formats";
import type { NamedRef, NamespaceRef, RecipeRef, RefLocation, RefsFormat, RefsResolver, RepoRef, SousRef } from "@sous-io/sous-plugin-refs/types";
import type { PublishedTools } from "../../src/part-b/published/tools.js";
import type { RepositoryHostEntity } from "../../src/types.js";

/** A location for a locator, as sous-plugin-refs would give it. */
export function locationFor(provider: string, host: string, repoPath: string): RefLocation {
    return { provider, host, repoPath, identity: `${host}/${repoPath}`, url: `https://${host}/${repoPath}` };
}

const DEFAULT_HOSTS: Record<string, string> = { github: "github.com", gitlab: "gitlab.com" };

function splitRange(text: string): { body: string; range?: string } {
    const at = text.lastIndexOf("@");

    return at > 0 ? { body: text.slice(0, at), range: text.slice(at + 1) } : { body: text };
}

/** The named ref a list of segments reads as, under an optional repository. */
function namedRef(segments: readonly string[], range: string | undefined, repo: RepoRef | undefined): NamedRef | undefined {
    if (segments.length === 1 || (segments.length === 2 && segments[1] === "*")) {
        return { kind: "namespace", name: segments[0]!, ...(repo === undefined ? {} : { repo }), ...(segments[1] === "*" ? { wildcard: true as const } : {}) };
    }

    if (segments.length === 2) {
        const namespace: NamespaceRef = { kind: "namespace", name: segments[0]!, ...(repo === undefined ? {} : { repo }) };

        return { kind: "recipe", name: segments[1]!, namespace, ...(range === undefined ? {} : { range }) };
    }

    return undefined;
}

/**
 * Parses the forms the tests write: `ns`, `ns/*`, `ns/name[@range]`, `github://owner/repo/ns[/name][@range]`,
 * a nested `gitlab://a/b/c/d` (several readings), and `https://host/owner/repo/tree/<branch>/<path>` (a browsed path).
 */
export function parseTestRef(input: string): SousRef[] {
    const { body, range } = splitRange(input.trim());
    const scheme = /^([a-z]+):\/\/(.*)$/.exec(body);

    if (scheme === null) {
        if (/^[a-z][a-z0-9-]*(\/([a-z][a-z0-9-]*|\*))?$/.test(body)) {
            return [namedRef(body.split("/"), range, undefined)!];
        }

        if (/^[a-z][a-z0-9-]*$/.test(body)) {
            return [{ kind: "repo", name: body }];
        }

        throw new ConfigError(`'${input}' is not a ref.`);
    }

    const [, provider, rest] = scheme as unknown as [string, string, string];
    const segments = rest.split("/").filter(Boolean);

    if (provider === "https" && segments[0] === "gitlab.com" && !segments.includes("-")) {
        return parseTestRef(`gitlab://${segments.slice(1).join("/")}${range === undefined ? "" : `@${range}`}`);
    }

    if (provider === "https") {
        const [host, owner, name, tree, ...browsed] = segments;
        const location = locationFor(host === "gitlab.com" ? "gitlab" : "github", host!, `${owner}/${name}`);

        if (tree === "tree" || tree === "-") {
            return [{ kind: "repo", location, browsed: browsed.filter((part) => part !== "tree").join("/"), ...(range === undefined ? {} : { range }) }];
        }

        return [{ kind: "repo", location }];
    }

    const host = DEFAULT_HOSTS[provider] ?? provider;
    const readings: SousRef[] = [];
    const ends = provider === "gitlab" ? [...Array(segments.length).keys()].map((index) => index + 1).filter((end) => end >= 2) : [2];

    for (const end of ends) {
        const named = segments.slice(end);
        const repo: RepoRef = { kind: "repo", location: locationFor(provider, host, segments.slice(0, end).join("/")) };
        const ref = named.length === 0 ? repo : namedRef(named, range, repo);

        // A range leaves only recipe readings.
        if (ref !== undefined && (named.length > 0 || ends.length === 1) && (range === undefined || ref.kind === "recipe")) {
            readings.push(ref);
        }
    }

    return readings;
}

/** The repository a ref sits in. */
function repoOfRef(ref: SousRef): RepoRef | undefined {
    if (ref.kind === "repo") {
        return ref;
    }

    if (ref.kind === "namespace") {
        return ref.repo;
    }

    if (ref.kind === "recipe") {
        return ref.namespace?.repo ?? ref.repo;
    }

    return undefined;
}

export const refsFormat: RefsFormat = {
    key(ref) {
        if (ref.kind === "recipe") {
            return `${ref.namespace?.name}/${ref.name}`;
        }

        return ref.kind === "namespace" ? ref.name : ref.kind === "repo" ? (ref.name ?? ref.location?.identity ?? "") : "";
    },
    identity(ref) {
        return `${repoOfRef(ref)?.location?.identity ?? ""}/${this.key(ref)}`;
    },
    format(ref) {
        const repo = repoOfRef(ref);
        const prefix = repo?.location === undefined ? "" : `${repo.location.provider}://${repo.location.repoPath}/`;

        if (ref.kind === "repo") {
            return ref.location === undefined ? (ref.name ?? "") : `${ref.location.provider}://${ref.location.repoPath}${ref.browsed === undefined ? "" : `/${ref.browsed}`}`;
        }

        return `${prefix}${this.key(ref)}`;
    },
    spelling(ref) {
        return this.format(ref);
    },
    describe(ref) {
        return this.format(ref);
    },
    kindLabel: (ref) => ref.kind,
    splitRecipeKey(key) {
        const slash = key.indexOf("/");

        return { namespace: key.slice(0, slash), name: key.slice(slash + 1) };
    },
    namespaceOfKey: (key) => key.split("/")[0]!,
    namespaceRef: (name, repo) => ({ kind: "namespace", name, ...(repo === undefined ? {} : { repo: { kind: "repo", name: repo } }) }),
    recipeRef: (namespace, name, options) => ({
        kind: "recipe",
        name,
        namespace: { kind: "namespace", name: namespace, ...(options?.repo === undefined ? {} : { repo: { kind: "repo", name: options.repo } }) },
        ...(options?.range === undefined ? {} : { range: options.range }),
    }),
    parseNamedRef(input) {
        const ref = parseTestRef(input)[0];

        if (ref === undefined || (ref.kind !== "namespace" && ref.kind !== "recipe")) {
            throw new ConfigError(`'${input}' names no namespace or recipe.`);
        }

        return ref;
    },
    partsOf(ref) {
        const repo = repoOfRef(ref);
        const namespace = ref.kind === "namespace" ? ref : ref.kind === "recipe" ? ref.namespace : undefined;
        const recipe = ref.kind === "recipe" ? (ref as RecipeRef) : undefined;
        const range = ref.kind === "recipe" ? ref.range : ref.kind === "repo" ? ref.range : undefined;

        return { ...(repo === undefined ? {} : { repo }), ...(namespace === undefined ? {} : { namespace }), ...(recipe === undefined ? {} : { recipe }), ...(range === undefined ? {} : { range }) };
    },
};

/** A resolver over the test parser; `known` lists what lookups find for `resolve`. */
export function refsResolver(known: SousRef[] = []): RefsResolver {
    const parse = (input: string) => ({ input, refs: parseTestRef(input), dropped: [], warnings: [], usedLookup: false });

    return {
        parse,
        async resolve(request) {
            const kinds = request.kinds;
            const matches = known.filter(
                (ref) => (kinds === undefined || kinds.includes(ref.kind)) && (refsFormat.key(ref) === request.input || (ref.kind === "repo" && ref.name === request.input)),
            );

            return { input: request.input, refs: matches, dropped: [], warnings: [], usedLookup: true };
        },
        resolveSync: (request) => parse(request.input),
        isValid: (input) => {
            try {
                return parseTestRef(input).length > 0;
            } catch {
                return false;
            }
        },
        findInString: () => [],
    };
}

/** What a test may set on the tools. */
export interface TestToolsOptions {
    hosts?: RepositoryHostEntity[];
    known?: SousRef[];
}

/** The published-data tools, built from the stand-ins. */
export function testTools(options: TestToolsOptions = {}): PublishedTools {
    const hosts = options.hosts ?? [];
    const entities: EntityReader = {
        get: ((kind: string, id: string) => (kind === "repository-host" ? hosts.find((host) => host.id === id) : undefined)) as EntityReader["get"],
        list: ((kind: string) => (kind === "repository-host" ? hosts : [])) as EntityReader["list"],
        has: (kind, id) => kind === "repository-host" && hosts.some((host) => host.id === id),
        describe: (() => []) as EntityReader["describe"],
        kinds: () => ["repository-host"],
    };
    const reporter = new BufferedReporter();

    return {
        refs: refsResolver(options.known),
        format: refsFormat,
        declarations: undefined,
        indexFile: indexFileFormat,
        entities,
        hostContext: () => ({ reporter }) as never,
    };
}
