import { describe, expect, it } from "vitest";
import type { AuthoringTools } from "../tools.js";
import type { RepoGit } from "./git.js";
import { taggedCopiesHash } from "./copies.js";

/** A recipe with one copy, as a tag carries it. */
const RECIPE = {
    key: "acme/widget",
    path: "recipes/widget",
    manifest: { namespace: "acme", name: "widget", version: "1.0.0", copies: [{ relativeTo: "repo", include: ["docs/**"], destination: "references", verbatim: false }] },
} as never;

describe("taggedCopiesHash()", () => {
    /**
     * The copies hash a tag records is read from its message through `formats.tags`
     * (`tools.tags.parseCopiesHash`), checking nothing out when the message has one.
     *
     * taggedCopiesHash(tools, git, "acme/widget@1.0.0", recipe)
     * // -> what tools.tags.parseCopiesHash(message) gives
     */
    it("should read the hash a tag message records through the tags service", async () => {
        const asked: string[] = [];
        const tools = {
            tags: { parseCopiesHash: (message: string) => (asked.push(message), "sha256-from-the-service") },
            published: { copiesOf: () => Promise.reject(new Error("nothing is checked out")) },
        } as unknown as Pick<AuthoringTools, "published" | "tags">;
        const git = { tagMessage: async () => "Release acme/widget version 1.0.0" } as unknown as RepoGit;

        expect(await taggedCopiesHash(tools, git, "acme/widget@1.0.0", RECIPE)).toBe("sha256-from-the-service");
        expect(asked).toEqual(["Release acme/widget version 1.0.0"]);
    });
});
