/**
 * Reading a repository through git alone, for a repository that publishes through its tags
 * (`index: tags` in `sous.repo.yaml`): one `git ls-remote` lists every tag, and fetches bring only
 * what a reader asks for into a bare repository on this machine. A fetch of tags brings their
 * commits and trees one commit deep, with no file contents; a fetch of objects brings the file
 * contents (blobs) a reader names, all in one request.
 *
 * Each URL is tried in order (the one that worked last time first), with the token sous found handed
 * to git for an HTTPS URL the same way a recipe download hands it (`tokenEnvironment`).
 */

import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ConfigError } from "@sous-io/sous-plugin-api";
import type { Environment } from "@sous-io/sous-plugin-api";
import type { GitRunner, GitRunOptions } from "@sous-io/sous-plugin-git/types";
import type { RecipeTreeOptions, RemoteTag, RemoteTagListing, RepositoryHostContext, RepositoryTagSource, TagFetchRequest } from "@sous-io/sous-plugin-recipes/types";
import type { CanonicalRepository } from "@sous-io/sous-plugin-refs/types";
import { gitFailureReason } from "./git-strategy.js";
import { tokenEnvironment } from "./recipe-tree.js";

/** Where a fetched `HEAD` is kept in the local repository. */
export const FETCHED_HEAD_REF = "refs/sous/head";

/** How a tag source finds its URLs and names its token's user. */
export interface GitTagSourceOptions {
    /** The clone URLs to try, in order. Default: HTTPS, then SSH. */
    readonly urls?: (repository: CanonicalRepository) => string[];
    /** The user name sent with a token over HTTPS (`x-access-token` on GitHub, `oauth2` on GitLab). Default `oauth2`. */
    readonly tokenUser?: string;
}

/**
 * The upload command for a repository on this machine: git serves a local repository through a
 * process of its own, which, unlike a hosting service, refuses partial fetches unless told it may.
 */
const LOCAL_UPLOAD_PACK = "git -c uploadpack.allowFilter=true -c uploadpack.allowAnySHA1InWant=true upload-pack";

/** Whether a URL names a repository on this machine: a `file://` URL or a path. */
export function isLocalGitUrl(url: string): boolean {
    return /^file:\/\//i.test(url) || path.isAbsolute(url);
}

/**
 * Reads the output of `git ls-remote <url> HEAD refs/tags/*`: each tag with the object its ref points
 * at and the commit it names (an annotated tag's `^{}` line), and the commit of `HEAD`.
 *
 * ```ts
 * parseLsRemote("abc\tHEAD\n111\trefs/tags/review/checklist@1.0.0\n222\trefs/tags/review/checklist@1.0.0^{}\n");
 * // -> { head: "abc", tags: [{ name: "review/checklist@1.0.0", object: "111", commit: "222" }] }
 * ```
 */
export function parseLsRemote(output: string): { head?: string; tags: RemoteTag[] } {
    const objects = new Map<string, string>();
    const peeled = new Map<string, string>();
    let head: string | undefined;

    for (const line of output.split("\n")) {
        const match = /^([0-9a-f]+)\t(.+)$/.exec(line.trim());

        if (match === null) {
            continue;
        }

        const [, id, ref] = match as unknown as [string, string, string];

        if (ref === "HEAD") {
            head = id;
        } else if (ref.startsWith("refs/tags/") && ref.endsWith("^{}")) {
            peeled.set(ref.slice("refs/tags/".length, -"^{}".length), id);
        } else if (ref.startsWith("refs/tags/")) {
            objects.set(ref.slice("refs/tags/".length), id);
        }
    }

    const tags = [...objects].map(([name, object]) => ({ name, object, commit: peeled.get(name) ?? object })).sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));

    return { ...(head === undefined ? {} : { head }), tags };
}

/** The URLs in the order to try them: `first` ahead of the rest when it is one of them. */
function inOrder(urls: readonly string[], first: string | undefined): string[] {
    return first !== undefined && urls.includes(first) ? [first, ...urls.filter((url) => url !== first)] : [...urls];
}

/** The environment one URL's git command runs with: the token for an HTTPS URL, nothing else. */
function environmentFor(url: string, options: RecipeTreeOptions, tokenUser: string, env: Environment): Environment | undefined {
    return tokenEnvironment(url, options.token, tokenUser, env);
}

/**
 * A tag source over git, for a `repository-host` entity's `tags`.
 *
 * ```ts
 * const tags = gitTagSource({ tokenUser: "x-access-token" });
 * const listing = await tags.list(repository, ctx);
 * // -> { url: "https://github.com/sous-io/sous.git", head: "4f1c...", tags: [{ name: "core/sous-skills@1.1.12", ... }] }
 * await tags.fetch(repository, "/home/me/.sous/cache/_tags/github.com/sous-io/sous.git", { refs: ["core/sous-skills@1.1.12", "HEAD"] }, ctx);
 * ```
 */
export function gitTagSource(options: GitTagSourceOptions = {}): RepositoryTagSource {
    const urlsOf = options.urls ?? ((repository: CanonicalRepository) => [repository.httpsUrl, repository.sshUrl]);
    const tokenUser = options.tokenUser ?? "oauth2";

    return {
        async list(repository, ctx, listOptions = {}) {
            const git = ctx.services.get("git.runner");
            const reasons: string[] = [];

            for (const url of inOrder(urlsOf(repository).filter(Boolean), listOptions.first)) {
                if (url.startsWith("-")) {
                    reasons.push(`${url}: not a repository address`);
                    continue;
                }

                const env = environmentFor(url, listOptions, tokenUser, ctx.env);
                const result = await git
                    .download(["ls-remote", url, "HEAD", "refs/tags/*"], {
                        cwd: os.tmpdir(),
                        reject: false,
                        ...(env === undefined ? {} : { env }),
                        ...(ctx.signal === undefined ? {} : { signal: ctx.signal }),
                    })
                    .catch((error: unknown) => ({ exitCode: 1, stdout: "", stderr: gitFailureReason(error) }));

                if (result.exitCode === 0) {
                    return { url, ...parseLsRemote(result.stdout) } satisfies RemoteTagListing;
                }

                reasons.push(`${url}: ${gitFailureReason(new Error(result.stderr || "git ls-remote failed"))}`);
            }

            throw new ConfigError(`Sous could not list the tags of ${repository.host}/${repository.owner}/${repository.name}.`, { details: reasons });
        },

        async fetch(repository, gitDir, request, ctx, fetchOptions = {}) {
            const git = ctx.services.get("git.runner");
            const reasons: string[] = [];

            await ensureBareRepository(ctx, gitDir);

            for (const url of inOrder(urlsOf(repository).filter(Boolean), fetchOptions.first)) {
                if (url.startsWith("-")) {
                    reasons.push(`${url}: not a repository address`);
                    continue;
                }

                const env = environmentFor(url, fetchOptions, tokenUser, ctx.env);
                const common: GitRunOptions = { cwd: gitDir, reject: false, ...(env === undefined ? {} : { env }), ...(ctx.signal === undefined ? {} : { signal: ctx.signal }) };

                await pointOriginAt(ctx, gitDir, url);

                const failed = await fetchRequest(git, request, common);

                if (failed === undefined) {
                    return { url };
                }

                reasons.push(`${url}: ${failed}`);
            }

            throw new ConfigError(`Sous could not fetch the tags of ${repository.host}/${repository.owner}/${repository.name}.`, { details: reasons });
        },
    };
}

/** Runs the request's fetches; the reason the first one failed, or `undefined` when all worked. */
async function fetchRequest(git: GitRunner, request: TagFetchRequest, common: GitRunOptions): Promise<string | undefined> {
    const refspecs = (request.refs ?? []).map((ref) => (ref === "HEAD" ? `+HEAD:${FETCHED_HEAD_REF}` : `+refs/tags/${ref}:refs/tags/${ref}`));

    if (refspecs.length > 0) {
        // Commits and trees one commit deep: enough to list every file at each tag, and none of their contents.
        const result = await git.download(["fetch", "--quiet", "--depth=1", "--filter=blob:none", "--no-tags", "--no-write-fetch-head", "--stdin", "origin"], {
            ...common,
            input: `${refspecs.join("\n")}\n`,
        });

        if (result.exitCode !== 0) {
            return gitFailureReason(new Error(result.stderr || "git fetch failed"));
        }
    }

    const objects = [...new Set(request.objects ?? [])];

    if (objects.length > 0) {
        // The fetch git itself runs to fill in a partial clone: only the objects named, nothing negotiated.
        const result = await git.download(
            ["-c", "fetch.negotiationAlgorithm=noop", "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--recurse-submodules=no", "--filter=blob:none", "--stdin", "origin"],
            { ...common, input: `${objects.join("\n")}\n` },
        );

        if (result.exitCode !== 0) {
            return gitFailureReason(new Error(result.stderr || "git fetch failed"));
        }
    }

    return undefined;
}

/** Creates the bare repository when it is not there yet. */
async function ensureBareRepository(ctx: RepositoryHostContext, gitDir: string): Promise<void> {
    if (existsSync(path.join(gitDir, "HEAD"))) {
        return;
    }

    await mkdir(gitDir, { recursive: true });
    await ctx.services.get("git.runner").run(["init", "--quiet", "--bare", gitDir], { cwd: gitDir });
}

/**
 * Points `origin` at a URL, as a partial clone's remote, so git can also fill in a missing object
 * later; a repository on this machine is served with partial fetches allowed.
 */
async function pointOriginAt(ctx: RepositoryHostContext, gitDir: string, url: string): Promise<void> {
    const git = ctx.services.get("git.runner");
    const set = (key: string, value: string) => git.run(["config", key, value], { cwd: gitDir });

    await set("remote.origin.url", url);
    await set("remote.origin.promisor", "true");
    await set("remote.origin.partialclonefilter", "blob:none");

    if (isLocalGitUrl(url)) {
        await set("remote.origin.uploadpack", LOCAL_UPLOAD_PACK);
    } else {
        await git.run(["config", "--unset-all", "remote.origin.uploadpack"], { cwd: gitDir, reject: false });
    }
}
