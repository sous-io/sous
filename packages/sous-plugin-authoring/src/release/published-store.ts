/**
 * Where a release reads and writes a repository's published data, in the form its manifest chose
 * (`formats.repo-location`, `publishedData`):
 *
 * - embedded: the `published:` block of `sous.repo.yaml`, which is then written whole, hand-edited
 *   fields first (`formats.repo-manifest`, `stringify`). A manifest with neither a `published:`
 *   block nor a `sous.index.json` beside it has published nothing yet, and its first release
 *   embeds;
 * - a file: `sous.index.json` beside the manifest, or the `.json` path `index` names;
 * - tags: nothing is written; clients build the same facts from the tags.
 *
 * Every write hands the formats the file's text as it stands, so what this Sous does not know (a
 * key or a published version a newer Sous wrote, an extension key) is kept.
 */

import fs from "node:fs";
import path from "node:path";
import { parseDocument, type DocumentFormat } from "@sous-io/sous-lib-documents";
import type { IndexFile, PublishedIndex, RepoManifest } from "@sous-io/sous-plugin-formats/types";
import type { AuthoringTools } from "../tools.js";
import { relative, type RepoValidation } from "../shared/repository.js";

/** One form of published data, as a release works with it. */
export interface PublishedStore {
    /** `embedded` covers a repository that has published nothing yet: its first release embeds. */
    readonly form: "embedded" | "file" | "tags";
    /** The file written, absolute: the repository manifest, or the index file; `undefined` for tags. */
    readonly path: string | undefined;
    /** What messages call the published data: `sous.repo.yaml published`, `sous.index.json`, `the tags`. */
    readonly label: string;
}

/** The published data's form and file, from what validation found. */
export function publishedStoreOf(validation: RepoValidation): PublishedStore {
    const published = validation.published;

    if (published.kind === "tags") {
        return { form: "tags", path: undefined, label: "the release tags" };
    }

    if (published.kind === "file") {
        return { form: "file", path: published.path, label: relative(validation.rootDir, published.path) };
    }

    return { form: "embedded", path: validation.manifestPath, label: `${relative(validation.rootDir, validation.manifestPath)} published` };
}

/**
 * The published data as it stands, or `undefined` when there is none yet (or the form keeps none).
 *
 * @throws when the index file is there and cannot be read; the caller decides whether to fail or regenerate.
 */
export function readPublished(tools: AuthoringTools, store: PublishedStore, validation: RepoValidation): IndexFile | undefined {
    if (store.form === "tags" || store.path === undefined) {
        return undefined;
    }

    if (store.form === "embedded") {
        return tools.repoManifest.embeddedIndex(validation.manifest, validation.name);
    }

    if (!fs.existsSync(store.path)) {
        return undefined;
    }

    return tools.indexFile.parse(JSON.parse(fs.readFileSync(store.path, "utf8")), store.path);
}

/**
 * The text the published data's file would hold: the whole repository manifest with its
 * `published:` block, or the index file. `undefined` for tags.
 */
export function publishedText(tools: AuthoringTools, store: PublishedStore, validation: RepoValidation, index: IndexFile): string | undefined {
    if (store.form === "tags") {
        return undefined;
    }

    if (store.form === "file") {
        return tools.indexFile.stringify(index, currentText(store.path), store.path);
    }

    const { formatVersion: _formatVersion, name: _name, ...published } = index;

    return manifestText(tools, validation.manifestPath, { ...handEditedManifest(validation), published: published as PublishedIndex });
}

/** A file's text as it stands, or `undefined` when there is no file. */
function currentText(file: string | undefined): string | undefined {
    return file !== undefined && fs.existsSync(file) ? fs.readFileSync(file, "utf8") : undefined;
}

/**
 * A whole repository manifest's text: YAML with its header and marker lines, or, for a manifest
 * written as JSON, the same fields in the same order as JSON. What the manifest on disk holds that
 * this Sous does not know is kept.
 */
export function manifestText(tools: AuthoringTools, manifestPath: string, manifest: RepoManifest & Record<`x-${string}`, unknown>): string {
    const yaml = tools.repoManifest.stringify(manifest, currentText(manifestPath), manifestPath);

    if (formatOf(manifestPath) === "yaml") {
        return yaml;
    }

    return `${JSON.stringify(tools.manifests.parseText(yaml, "sous.repo.yaml"), null, 2)}\n`;
}

/**
 * Writes the published data when its file would change; returns whether it did.
 */
export function writePublished(tools: AuthoringTools, store: PublishedStore, validation: RepoValidation, index: IndexFile): boolean {
    const text = publishedText(tools, store, validation, index);

    if (text === undefined || store.path === undefined) {
        return false;
    }

    const current = fs.existsSync(store.path) ? fs.readFileSync(store.path, "utf8") : undefined;

    if (current === text) {
        return false;
    }

    fs.mkdirSync(path.dirname(store.path), { recursive: true });
    fs.writeFileSync(store.path, text, "utf8");

    return true;
}

/**
 * Adds recipe folders to the manifest's `recipes` list. An embedded manifest is written whole, as
 * every release writes it; any other is edited in place, so its comments and layout stay.
 */
export function addRecipePaths(tools: AuthoringTools, store: PublishedStore, validation: RepoValidation, paths: readonly string[]): void {
    const listed = validation.manifest.recipes;
    const added = paths.filter((entry) => !listed.includes(entry));

    if (added.length === 0) {
        return;
    }

    if (store.form === "embedded") {
        const manifest = { ...handEditedManifest(validation), recipes: [...listed, ...added] };
        const existing = validation.manifest.published;

        fs.writeFileSync(validation.manifestPath, manifestText(tools, validation.manifestPath, existing === undefined ? manifest : { ...manifest, published: existing }), "utf8");

        return;
    }

    const text = fs.readFileSync(validation.manifestPath, "utf8");
    const document = parseDocument(text, formatOf(validation.manifestPath));

    document.atPath(["recipes"]).set([...listed, ...added]);
    fs.writeFileSync(validation.manifestPath, document.toString(), "utf8");
}

/**
 * The repository manifest as it was read, with the `published:` block left out. Its extension keys
 * and the keys this Sous does not know are put back when it is written (`manifestText`).
 */
function handEditedManifest(validation: RepoValidation): RepoManifest {
    const { published: _published, ...manifest } = validation.manifest;

    return manifest;
}

function formatOf(manifestPath: string): DocumentFormat {
    const extension = path.extname(manifestPath).toLowerCase();

    return extension === ".json" || extension === ".jsonc" ? "jsonc" : "yaml";
}
