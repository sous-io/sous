/**
 * Where a client finds what a repository publishes, read through any way of reading one file at
 * `HEAD` (a host's read strategies, a linked checkout): `sous.repo.yaml` first, at the root and then
 * in `.sous/`, and then whatever it says.
 *
 * - a `published:` block (or `index: embedded`): the index is in the manifest itself;
 * - `index: <path>.json`: the index file at that path;
 * - `index: tags`: the repository's tags; the caller builds the index from them;
 * - none of these: a `sous.index.json` beside the manifest, or nothing published yet.
 *
 * Only when neither place holds a manifest is a `sous.index.json` at the root read, as a repository
 * released before manifests said where their data is.
 */

import path from "node:path";
import { ConfigError } from "@sous-io/sous-plugin-api";
import { INDEX_FILENAME, stableJsonStringify } from "@sous-io/sous-plugin-formats";
import type { FormatParser, FormatsManifests, FormatsRepoLocation, IndexFile, RepoManifest, RepoManifestFormat } from "@sous-io/sous-plugin-formats/types";
import { messageOf } from "../support.js";

/** What reading one file gave. A file the repository does not have is `{ found: false }`; a read that failed throws. */
export type FileRead =
    | { readonly found: true; readonly text: string; readonly etag?: string }
    | { readonly found: true; readonly notModified: true; readonly etag?: string }
    | { readonly found: false };

/** Reads one file at `HEAD`, by its path relative to the repository root; `etag` makes the read conditional. */
export type RepoFileReader = (relativePath: string, etag?: string) => Promise<FileRead>;

/** The formats the reading goes through. */
export interface PublishedReadFormats {
    readonly manifests: Pick<FormatsManifests, "parseText">;
    readonly repoLocation: Pick<FormatsRepoLocation, "candidates" | "publishedData">;
    readonly repoManifest: Pick<RepoManifestFormat, "parse" | "embeddedIndex">;
    readonly indexFile: FormatParser<IndexFile>;
}

/** How to read. */
export interface PublishedReadOptions {
    /** The repository, as file names in messages start: its URL. */
    readonly label: string;
    /** The repository's name when its manifest names none. */
    readonly fallbackName: string;
    /** The ETag to send when reading a file, from the copy cached from that file. */
    readonly etagOf?: (relativePath: string) => string | undefined;
    /** The running sous version, recorded as the generator of an index for a repository that published nothing yet. */
    readonly generator?: string;
    readonly now?: () => Date;
}

/** What a repository publishes, as far as reading files can tell. */
export type PublishedRead =
    /**
     * The index, read from `readFrom` (the manifest that embeds it, or an index file). `text` is what
     * the index cache stores and hashes: an index file's text exactly as served, else the stable JSON
     * (`stableJsonStringify`) of the index as published, before the index format dropped anything
     * this Sous does not know, so a later read still finds what was left out.
     */
    | { readonly kind: "index"; readonly index: IndexFile; readonly text: string; readonly readFrom: string; readonly etag?: string }
    /** `readFrom` is unchanged since the cached copy was read from it. */
    | { readonly kind: "not-modified"; readonly readFrom: string; readonly etag?: string }
    /** The repository publishes through its tags; `manifestPath` is where its manifest is. */
    | { readonly kind: "tags"; readonly manifest: RepoManifest; readonly manifestPath: string };

/** Neither a manifest nor a root `sous.index.json` is in the repository. */
export class NoPublishedDataError extends ConfigError {
    constructor(readonly label: string) {
        super(
            `${label} has no 'sous.repo.yaml' (at its root or in '.sous/') and no '${INDEX_FILENAME}', so it is not a sous recipe repository, ` +
                `or nothing in it has been released yet.`,
        );
    }
}

/** A directory standing for the repository root, so the formats' path rules apply to a repository read remotely. */
const VIRTUAL_ROOT = path.resolve(path.sep, "sous-repository");

/** A path below {@link VIRTUAL_ROOT}, relative to it, with forward slashes. */
function relativeOf(absolute: string): string {
    return path.relative(VIRTUAL_ROOT, absolute).split(path.sep).join("/");
}

/**
 * Reads what a repository publishes.
 *
 * ```ts
 * await readPublishedData(read, formats, { label: "https://github.com/acme/recipes", fallbackName: "recipes" });
 * // a repository with an embedded index:
 * // -> { kind: "index", index: { name: "acme", recipes: { ... } }, readFrom: "sous.repo.yaml", etag: "\"v3\"" }
 * ```
 *
 * @throws NoPublishedDataError when the repository has neither a manifest nor a root index.
 */
export async function readPublishedData(read: RepoFileReader, formats: PublishedReadFormats, options: PublishedReadOptions): Promise<PublishedRead> {
    const etagOf = options.etagOf ?? (() => undefined);
    const found = await firstFound(read, formats.repoLocation.candidates(), etagOf);

    if (found === undefined) {
        const index = await read(INDEX_FILENAME, etagOf(INDEX_FILENAME));

        if (!index.found) {
            throw new NoPublishedDataError(options.label);
        }

        return fromIndexFile(index, INDEX_FILENAME, formats, options);
    }

    const [manifestPath, file] = found;

    if ("notModified" in file) {
        return { kind: "not-modified", readFrom: manifestPath, ...(file.etag === undefined ? {} : { etag: file.etag }) };
    }

    const said = followManifest(manifestPath, file.text, formats, options, file.etag);

    if (said.kind !== "file") {
        return said;
    }

    const index = await read(said.path, etagOf(said.path));

    if (index.found) {
        return fromIndexFile(index, said.path, formats, options);
    }

    return missingIndexFile(said, options);
}

/** What a manifest says: the index itself, tags, or an index file to read next. */
export type ManifestSays = Exclude<PublishedRead, { kind: "not-modified" }> | ManifestNamesFile;

/** The index is in a file the manifest names, or the default one beside it. */
export interface ManifestNamesFile {
    readonly kind: "file";
    /** Relative to the repository root, with forward slashes. */
    readonly path: string;
    /** The manifest, for what to do when the file is not there. */
    readonly manifest: RepoManifest;
    readonly manifestPath: string;
}

/**
 * Reads a repository manifest's text and says where its published data is.
 *
 * ```ts
 * followManifest("sous.repo.yaml", "recipes: [recipes/a]\nindex: tags\n", formats, options);
 * // -> { kind: "tags", manifest, manifestPath: "sous.repo.yaml" }
 * ```
 */
export function followManifest(manifestPath: string, text: string, formats: PublishedReadFormats, options: PublishedReadOptions, etag?: string): ManifestSays {
    const name = `${options.label}/${manifestPath}`;
    const raw = formats.manifests.parseText(text, name);
    const manifest = formats.repoManifest.parse(raw, name);
    const absolute = path.join(VIRTUAL_ROOT, ...manifestPath.split("/"));
    // Whether an index sits beside the manifest is found out by reading it.
    const where = formats.repoLocation.publishedData(manifest, { path: absolute, directory: path.dirname(absolute), root: VIRTUAL_ROOT }, () => true);

    if (where.kind === "tags") {
        return { kind: "tags", manifest, manifestPath };
    }

    if (where.kind === "embedded") {
        const embedded = formats.repoManifest.embeddedIndex(manifest, options.fallbackName) ?? emptyIndex(manifest, options);
        // What the manifest publishes, before either format dropped anything, is what the cache keeps.
        const published = formats.repoManifest.embeddedIndex({ ...manifest, published: (raw as { published?: unknown } | undefined)?.published } as RepoManifest, options.fallbackName) ?? embedded;

        return { kind: "index", index: formats.indexFile.parse(embedded, name), text: stableJsonStringify(published), readFrom: manifestPath, ...(etag === undefined ? {} : { etag }) };
    }

    if (where.kind === "none") {
        return indexOf(emptyIndex(manifest, options), manifestPath);
    }

    return { kind: "file", path: relativeOf(where.path), manifest, manifestPath };
}

/**
 * The answer when the index file a manifest leads to is not there: nothing published yet when the
 * manifest relies on the default `sous.index.json` beside it; an error when it names the file.
 */
export function missingIndexFile(said: ManifestNamesFile, options: PublishedReadOptions): PublishedRead {
    if (said.manifest.index !== undefined) {
        throw new ConfigError(`${options.label}/${said.manifestPath} says its index is at '${said.manifest.index}', and ${options.label} has no file there.`, {
            details: ["The repository's maintainers fix this: release again, or correct 'index' in the manifest."],
        });
    }

    return indexOf(emptyIndex(said.manifest, options), said.manifestPath);
}

/** An index sous made up itself (nothing published yet), with the text the cache keeps of it. */
function indexOf(index: IndexFile, readFrom: string): Extract<PublishedRead, { kind: "index" }> {
    return { kind: "index", index, text: stableJsonStringify(index), readFrom };
}

/**
 * The first candidate that is in the repository, in the candidates' order. The first is read on its
 * own (it is the usual one, and its read finds out how to reach the repository); the rest together.
 */
async function firstFound(read: RepoFileReader, candidates: readonly string[], etagOf: (relativePath: string) => string | undefined): Promise<[string, Extract<FileRead, { found: true }>] | undefined> {
    const [first, ...rest] = candidates;

    if (first === undefined) {
        return undefined;
    }

    const head = await read(first, etagOf(first));

    if (head.found) {
        return [first, head];
    }

    const reads = await Promise.allSettled(rest.map((candidate) => read(candidate, etagOf(candidate))));

    for (const [index, outcome] of reads.entries()) {
        if (outcome.status === "rejected") {
            throw outcome.reason;
        }

        if (outcome.value.found) {
            return [rest[index]!, outcome.value];
        }
    }

    return undefined;
}

/** An index file's text as an index, or its not-modified answer. */
export function fromIndexFile(file: Extract<FileRead, { found: true }>, readFrom: string, formats: PublishedReadFormats, options: PublishedReadOptions): PublishedRead {
    const etag = file.etag === undefined ? {} : { etag: file.etag };

    if ("notModified" in file) {
        return { kind: "not-modified", readFrom, ...etag };
    }

    let parsed: unknown;

    try {
        parsed = JSON.parse(file.text);
    } catch (error) {
        throw new ConfigError(`The index that ${options.label} published (${readFrom}) is not valid JSON.`, {
            details: [messageOf(error), "A repository's index is written by 'sous repo release'; this one may be damaged or may not be a sous repository at all."],
        });
    }

    return { kind: "index", index: formats.indexFile.parse(parsed, `${options.label} (${readFrom})`), text: file.text, readFrom, ...etag };
}

/** The index of a repository that has published nothing yet. */
function emptyIndex(manifest: RepoManifest, options: PublishedReadOptions): IndexFile {
    return {
        formatVersion: 1,
        name: manifest.name ?? options.fallbackName,
        generatedAt: (options.now?.() ?? new Date()).toISOString(),
        generator: options.generator ?? "0.0.0",
        namespaces: {},
        recipes: {},
    };
}
