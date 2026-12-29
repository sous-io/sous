/**
 * Fetching one recipe's folder at one tag, never the whole repository: a shallow, blobless, sparse
 * clone through `git.runner`, made beside the destination so moving it into place is a rename. The
 * files a recipe version copies from elsewhere in its repository are fetched the same way, with one
 * sparse folder for each place its sources start.
 */

import { copyFile, cp, mkdir, mkdtemp, readdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { ConfigError } from "@sous-io/sous-plugin-api";
import type { Environment } from "@sous-io/sous-plugin-api";
import { copySourceMatches } from "@sous-io/sous-plugin-formats";
import type { CopySource } from "@sous-io/sous-plugin-formats/types";
import { hasGlob, staticBase } from "@sous-io/sous-plugin-host";
import type { RecipeDownloadAttempt, RecipeDownloadProblem, RecipeTreeFetched, RepositoryHostContext, RepositoryToken } from "@sous-io/sous-plugin-recipes/types";
import type {} from "@sous-io/sous-plugin-git/types";
import { firstLine } from "./http-strategy.js";

/** Where to clone from, at which tag, and with what credentials. */
export interface CloneSource {
    /** The clone URLs to try, in order: HTTPS, then SSH. */
    urls: readonly string[];
    tag: string;
    /** The URL that worked last time: tried first when it is one of `urls`. */
    first?: string;
    /** A token for the HTTPS URLs, handed to git through the environment of the clone alone. */
    token?: RepositoryToken;
    /** The user name sent with the token (`oauth2` on GitLab, `x-access-token` on GitHub). */
    tokenUser?: string;
}

/** What to fetch. */
export interface RecipeTreeRequest extends CloneSource {
    /** The recipe folder, relative to the repository root. */
    recipePath: string;
    /** Where its files end up; replaced when it exists. */
    destination: string;
}

/** Which copied files to fetch. */
export interface CopiedFilesRequest extends CloneSource {
    /** The version's copy sources, repository-relative, as its index entry records them. */
    sources: readonly CopySource[];
    /** Where the files end up, each at its repository path; replaced when it exists. */
    destination: string;
}

/** The source name `git credential fill` gives a token: git already sends that credential itself. */
const GIT_CREDENTIAL_SOURCE = "git credential fill";

/**
 * The environment that hands git a token for one HTTPS URL: an `http.<origin>/.extraHeader` set
 * through `GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_<n>` and `GIT_CONFIG_VALUE_<n>`, after any the
 * environment sets already. The token is never put in the URL, so git never prints it or writes it
 * into the clone's `.git/config`. `undefined` for an SSH URL, or a token git found itself.
 *
 * ```ts
 * tokenEnvironment("https://gitlab.example.com:8443/acme/recipes.git", { value: "glpat-x", source: "GITLAB_TOKEN" }, "oauth2", {});
 * // { GIT_CONFIG_COUNT: "1",
 * //   GIT_CONFIG_KEY_0: "http.https://gitlab.example.com:8443/.extraHeader",
 * //   GIT_CONFIG_VALUE_0: "Authorization: Basic b2F1dGgyOmdscGF0LXg=" }
 * ```
 */
export function tokenEnvironment(url: string, token: RepositoryToken | undefined, user: string, env: Environment): Environment | undefined {
    if (token === undefined || token.source === GIT_CREDENTIAL_SOURCE || !/^https:\/\//i.test(url)) {
        return undefined;
    }

    let origin: string;

    try {
        origin = new URL(url).origin;
    } catch {
        return undefined;
    }

    const count = Number.parseInt(env.GIT_CONFIG_COUNT ?? "0", 10);
    const index = Number.isInteger(count) && count > 0 ? count : 0;
    const basic = Buffer.from(`${user}:${token.value}`, "utf8").toString("base64");

    return {
        GIT_CONFIG_COUNT: String(index + 1),
        [`GIT_CONFIG_KEY_${index}`]: `http.${origin}/.extraHeader`,
        [`GIT_CONFIG_VALUE_${index}`]: `Authorization: Basic ${basic}`,
    };
}

/** The URLs in the order to try them: `first` ahead of the rest when it is one of them. */
function inOrder(urls: readonly string[], first: string | undefined): string[] {
    return first !== undefined && urls.includes(first) ? [first, ...urls.filter((url) => url !== first)] : [...urls];
}

/**
 * Fetches one folder at one tag into `destination`, trying each URL until one clones, `first`
 * first. Returns the URL that cloned.
 *
 * ```ts
 * await fetchRecipeTree({
 *     urls: ["https://gitlab.com/acme/recipes.git", "git@gitlab.com:acme/recipes.git"],
 *     tag: "workflow/alpha@1.2.0",
 *     recipePath: "recipes/workflow/alpha",
 *     destination: "/home/me/.sous/cache/.../alpha",
 * }, ctx);
 * ```
 */
export async function fetchRecipeTree(request: RecipeTreeRequest, ctx: RepositoryHostContext): Promise<RecipeTreeFetched> {
    return withCheckout(request, [request.recipePath], request.destination, ctx, `Could not fetch '${request.recipePath}' at the tag '${request.tag}'.`, async (checkout, url) => {
        const source = path.join(checkout, request.recipePath);

        if (!(await isDirectory(source))) {
            throw new ConfigError(`The repository ${url} has no folder '${request.recipePath}' at the tag '${request.tag}'.`, {
                details: ["Its index says the recipe lives there, so either the index is out of date or the tag points at the wrong commit."],
            });
        }

        await rm(request.destination, { recursive: true, force: true });
        await move(source, request.destination);
    });
}

/**
 * Fetches the files a recipe version copies from elsewhere in its repository, at its tag, into
 * `destination`, each at its repository path: one shallow clone, sparse to the folders the sources
 * start in, then only the files a source matches (`copySourceMatches`) are kept. Never the root's
 * `sous.index.json`, a `.git` folder or a symbolic link. Returns the URL that cloned.
 *
 * ```ts
 * await fetchCopiedFiles({
 *     urls: ["https://gitlab.com/acme/recipes.git"],
 *     tag: "workflow/alpha@1.2.0",
 *     sources: [{ include: ["docs/**\/*"], exclude: ["docs/adrs/**"] }],
 *     destination: "/home/me/.sous/cache/.../1.2.0+copies-work",
 * }, ctx);
 * // destination/docs/guides/install.md, but no destination/docs/adrs/
 * ```
 */
export async function fetchCopiedFiles(request: CopiedFilesRequest, ctx: RepositoryHostContext): Promise<RecipeTreeFetched> {
    const failure = `Could not fetch the files the recipe copies from its repository at the tag '${request.tag}'.`;

    return withCheckout(request, copySparseFolders(request.sources), request.destination, ctx, failure, async (checkout) => {
        await rm(request.destination, { recursive: true, force: true });
        await copyMatchedFiles(checkout, request.destination, request.sources);
    });
}

/**
 * Copies the files a recipe copies from a repository's working tree, for a repository with no tag
 * to clone: every file one of `sources` matches, at its path relative to `root`. Only files git
 * tracks when `root` is in a git checkout; every file on disk when it is not.
 *
 * ```ts
 * await copyWorkingTreeFiles("/home/me/recipes", [{ include: ["docs/**\/*"] }], "/tmp/out", ctx);
 * // /tmp/out/docs/install.md, but not an untracked /home/me/recipes/docs/draft.md
 * ```
 */
export async function copyWorkingTreeFiles(root: string, sources: readonly CopySource[], destination: string, ctx: RepositoryHostContext): Promise<void> {
    const git = ctx.services.get("git.runner");
    const tracked = (await git.root(root)) === undefined ? undefined : new Set((await git.run(["ls-files", "-z"], { cwd: root })).stdout.split("\0").filter((file) => file.length > 0));

    await rm(destination, { recursive: true, force: true });
    await copyMatchedFiles(root, destination, sources, tracked);
}

/**
 * Copies every file under `root` that one of `sources` matches into `destination`, at its path
 * relative to `root`. Never the root's `sous.index.json`, a `.git` folder or a symbolic link. With
 * `only`, a file must also be one of those paths (posix, relative): the files git tracks. Returns
 * the paths copied, in bytewise order.
 *
 * ```ts
 * await copyMatchedFiles("/repo", "/tmp/out", [{ include: ["docs/**\/*"] }]);
 * // -> ["docs/a.md", "docs/guides/install.md"]
 * ```
 */
export async function copyMatchedFiles(root: string, destination: string, sources: readonly CopySource[], only?: ReadonlySet<string>): Promise<string[]> {
    const copied: string[] = [];

    await mkdir(destination, { recursive: true });

    for (const file of await listFiles(root)) {
        if (file === INDEX_FILE_NAME || (only !== undefined && !only.has(file)) || !sources.some((source) => copySourceMatches(source, file))) {
            continue;
        }

        const target = path.join(destination, ...file.split("/"));

        await mkdir(path.dirname(target), { recursive: true });
        await copyFile(path.join(root, ...file.split("/")), target);
        copied.push(file);
    }

    return copied;
}

/** The repository's index file, which a copy never takes from the root. */
const INDEX_FILE_NAME = "sous.index.json";

/** The folder git keeps a repository in, which a copy never takes from. */
const GIT_DIR = ".git";

/** Every regular file under a folder, posix and relative, in bytewise order; `.git` folders and symbolic links left out. */
async function listFiles(root: string): Promise<string[]> {
    const files: string[] = [];
    const walk = async (dir: string, prefix: string): Promise<void> => {
        for (const entry of await readdir(dir, { withFileTypes: true })) {
            const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;

            if (entry.isDirectory() && entry.name !== GIT_DIR) {
                await walk(path.join(dir, entry.name), relative);
            } else if (entry.isFile()) {
                files.push(relative);
            }
        }
    };

    await walk(root, "");

    return files.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

/**
 * The sparse folders that hold every file `sources` can match, or `undefined` when one needs the
 * whole tree. A sparse checkout always holds the root's own files, so a pattern that names only
 * files in the root (`README.md`, `*.md`) needs no folder; one that starts at the root and reaches
 * below it (`**\/*.md`, `*\/README.md`) needs the whole tree. Every other pattern needs the folder
 * it starts in: its static base, or its own folder when it has no wildcard.
 *
 * ```ts
 * copySparseFolders([{ include: ["docs/**\/*", "README.md"] }, { include: ["shared/partials/*.md"] }]);
 * // -> ["docs", "shared/partials"]
 * copySparseFolders([{ include: ["**\/*.md"] }]);   // -> undefined
 * ```
 */
export function copySparseFolders(sources: readonly CopySource[]): string[] | undefined {
    const folders = new Set<string>();

    for (const pattern of sources.flatMap((source) => source.include)) {
        const base = hasGlob(pattern) ? staticBase(pattern) : path.posix.dirname(pattern);

        if (base !== "/" && base !== "." && base !== "") {
            folders.add(base.replace(/\/+$/, ""));
        } else if (hasGlob(pattern) && (pattern.includes("/") || pattern.includes("**"))) {
            return undefined;
        }
    }

    return [...folders].sort();
}

/**
 * Clones the tag into a work folder beside `destination`, trying each URL until one clones,
 * `first` first, and hands the checkout to `use`. `sparsePaths` is `undefined` for the whole tree.
 * The work folder is removed afterwards, whatever happens. Returns the URL that cloned.
 */
async function withCheckout(
    request: CloneSource,
    sparsePaths: readonly string[] | undefined,
    destination: string,
    ctx: RepositoryHostContext,
    failure: string,
    use: (checkout: string, url: string) => Promise<void>,
): Promise<RecipeTreeFetched> {
    const git = ctx.services.get("git.runner");
    const parent = path.dirname(destination);

    await mkdir(parent, { recursive: true });

    const work = await mkdtemp(path.join(parent, ".sous-fetch-"));

    try {
        const attempts: RecipeDownloadAttempt[] = [];

        for (const [index, url] of inOrder(request.urls, request.first).entries()) {
            const checkout = path.join(work, `checkout-${index}`);
            const env = tokenEnvironment(url, request.token, request.tokenUser ?? "oauth2", ctx.env);
            const clone = (withEnv: typeof env, into: string) =>
                git.clone(url, into, {
                    branch: request.tag,
                    depth: 1,
                    ...(sparsePaths === undefined ? {} : { sparsePaths }),
                    ...(withEnv === undefined ? {} : { env: withEnv }),
                    ...(ctx.signal === undefined ? {} : { signal: ctx.signal }),
                });

            try {
                await clone(env, checkout);
            } catch (error) {
                attempts.push(cloneAttempt(url, error));

                if (env === undefined) {
                    continue;
                }

                // A token the host refuses must not stop git's own credentials, which worked before
                // sous handed it one: the same URL is tried once more without the token.
                try {
                    await rm(checkout, { recursive: true, force: true });
                    await clone(undefined, checkout);
                } catch (retryError) {
                    attempts.push(cloneAttempt(url, retryError));
                    continue;
                }
            }

            await use(checkout, url);

            return { url };
        }

        throw new RecipeDownloadError(failure, attempts);
    } finally {
        await rm(work, { recursive: true, force: true });
    }
}

/**
 * A recipe that no clone URL could fetch. `details` holds one line per URL with git's reason, and
 * `attempts` says what kind of failure each was, so the caller can suggest a fix that fits.
 */
export class RecipeDownloadError extends ConfigError {
    readonly attempts: readonly RecipeDownloadAttempt[];

    constructor(message: string, attempts: readonly RecipeDownloadAttempt[]) {
        super(message, { details: attempts.map((attempt) => `${attempt.url}: ${attempt.reason}`) });
        this.attempts = attempts;
    }
}

/** Lines git prints that say nothing about why it failed. */
const GIT_NOISE = [/^Cloning into /, /^warning: /i, /^Please make sure you have the correct access rights/, /^and the repository exists\.?$/];

/**
 * Why one clone failed, from the error `git.runner` threw: git's own words in one line, and what
 * kind of failure they describe.
 *
 * ```ts
 * cloneAttempt("https://gitlab.com/acme/recipes.git", gitError);
 * // { url, host: "gitlab.com", problem: "credentials",
 * //   reason: "could not read Username for 'https://gitlab.com': terminal prompts disabled" }
 * ```
 */
export function cloneAttempt(url: string, error: unknown): RecipeDownloadAttempt {
    const host = hostOf(url);
    const { exitCode, stderr, timedOut } = gitOutcome(error);

    if (exitCode === GIT_NOT_FOUND_EXIT_CODE) {
        return { url, host, problem: "git-missing", reason: "git is not installed, or is not on your PATH" };
    }

    if (timedOut) {
        return { url, host, problem: "timeout", reason: "git did not finish in time and was stopped" };
    }

    const said = (stderr ?? "")
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && !GIT_NOISE.some((noise) => noise.test(line)))
        .map((line) => line.replace(/^(fatal|error): /i, "").replace(/\.$/, ""));
    const reason = said.length > 0 ? said.join("; ") : firstLine(error);

    return { url, host, problem: problemOf(reason), reason };
}

/** The exit code a command that could not start gets (`sous-plugin-host`'s `NOT_FOUND_EXIT_CODE`). */
const GIT_NOT_FOUND_EXIT_CODE = 127;

/** What a `git.runner` error holds, read without depending on its class. */
function gitOutcome(error: unknown): { exitCode?: number; stderr?: string; timedOut: boolean } {
    const shaped = error as { result?: { exitCode?: unknown; stderr?: unknown }; timedOut?: unknown } | null;
    const result = typeof shaped === "object" && shaped !== null ? shaped.result : undefined;

    return {
        ...(typeof result?.exitCode === "number" ? { exitCode: result.exitCode } : {}),
        ...(typeof result?.stderr === "string" ? { stderr: result.stderr } : {}),
        timedOut: shaped?.timedOut === true,
    };
}

/** What kind of failure git's words describe. */
function problemOf(reason: string): RecipeDownloadProblem {
    if (/Remote branch .* not found|couldn't find remote ref|Could not find remote branch/i.test(reason)) {
        return "missing-tag";
    }

    if (/Could not resolve host|Connection refused|Connection timed out|Network is unreachable|Failed to connect|Operation timed out|Connection reset|No route to host|SSL/i.test(reason)) {
        return "network";
    }

    if (/could not read (Username|Password)|terminal prompts disabled|Authentication failed|Access denied|Permission denied|Host key verification failed|Repository not found|returned error: 40[13]|could not read from remote repository/i.test(reason)) {
        return "credentials";
    }

    return "other";
}

/** The host of an HTTPS or SSH clone URL: `https://gitlab.com/a/b.git` and `git@gitlab.com:a/b.git` give `gitlab.com`. */
function hostOf(url: string): string | undefined {
    const scp = /^[^/@]+@([^:/]+):/.exec(url);

    if (scp) {
        return scp[1];
    }

    try {
        return new URL(url).hostname || undefined;
    } catch {
        return undefined;
    }
}

/** Copies a folder out of a working tree, for a repository with no tag to clone. */
export async function copyRecipeTree(source: string, destination: string): Promise<void> {
    await rm(destination, { recursive: true, force: true });
    await mkdir(path.dirname(destination), { recursive: true });
    await cp(source, destination, { recursive: true });
}

/** Whether a path is a directory. */
export async function isDirectory(candidate: string): Promise<boolean> {
    try {
        return (await stat(candidate)).isDirectory();
    } catch {
        return false;
    }
}

/** Moves a directory, copying when it crosses file systems. */
async function move(source: string, destination: string): Promise<void> {
    try {
        await rename(source, destination);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EXDEV") {
            throw error;
        }

        await cp(source, destination, { recursive: true });
        await rm(source, { recursive: true, force: true });
    }
}
