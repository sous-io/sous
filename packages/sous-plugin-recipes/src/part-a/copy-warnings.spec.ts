import { describe, expect, it } from "vitest";
import type { ConfigBuilder } from "@sous-io/sous-plugin-api";
import type { CopyProblem } from "../types.js";
import { copyWarningsContributor } from "./copy-warnings.js";

/** A builder for one harness's build that records its warnings. */
function builder(harness = ""): { config: ConfigBuilder; warnings: string[] } {
    const warnings: string[] = [];

    return { config: { harness: { id: harness }, warn: (message: string) => warnings.push(message) } as unknown as ConfigBuilder, warnings };
}

const PROBLEMS: CopyProblem[] = [
    { kind: "released-without-copies", recipe: "acme/old", message: "acme/old was released by an older Sous." },
    { kind: "collision", recipe: "acme/widget", collision: { path: "d/x.md", kept: { kind: "copy", copy: 0, repoPath: "docs/x.md" }, replaced: { kind: "recipe", file: "/r/d/x.md" }, message: "m" }, message: "acme/widget collides." },
    { kind: "collision", recipe: "acme/installed", version: "1.0.0", collision: { path: "d/x.md", kept: { kind: "copy", copy: 0, repoPath: "docs/x.md" }, replaced: { kind: "recipe", file: "/s/d/x.md" }, message: "m" }, message: "acme/installed collides." },
    { kind: "unmatched", recipe: "acme/widget", copy: 0, files: ["d/x.md"], whole: true, message: "acme/widget publishes nothing of copies[0]." },
    { kind: "copies-unavailable", recipe: "acme/hosted", version: "1.0.0", unavailable: { reason: "host-cannot-fetch", host: "gitlab" }, message: "gitlab cannot download them." },
    { kind: "copies-unavailable", recipe: "acme/unknown", version: "1.0.0", unavailable: { reason: "index-unknown" }, message: "no index lists acme/unknown." },
    { kind: "copies-unavailable", recipe: "acme/later", version: "1.0.0", unavailable: { reason: "not-downloaded" }, message: "this command downloads nothing." },
];

/** Services holding a copies service that reports the problems; acme/widget is read from a working copy, acme/installed from the store. */
const services = {
    get: () => ({
        problems: () => PROBLEMS,
        entries: () => [
            { recipe: "acme/widget", tracked: true },
            { recipe: "acme/installed", tracked: false },
        ],
    }),
} as never;

describe("copyWarningsContributor()", () => {
    /**
     * The build warns about collisions in recipes read from a working copy and recipes built
     * without their copied files, each with its reason; a collision in an installed recipe (its
     * author's to fix), an unmatched copy, and copied files a command that downloads nothing left
     * behind (such a command builds nothing), are data only.
     *
     * problems: collisions in acme/widget (a working copy) and acme/installed (the store)
     * // -> warns "acme/widget collides.", not "acme/installed collides."
     */
    it("should warn about working-copy collisions and recipes built without their copied files only", () => {
        const { config, warnings } = builder();

        copyWarningsContributor(services).contribute(config);

        expect(warnings).toEqual(["acme/old was released by an older Sous.", "acme/widget collides.", "gitlab cannot download them.", "no index lists acme/unknown."]);
    });

    /** A harness's own build says nothing: the build with no harness already did. */
    it("should warn only in the build with no harness", () => {
        const { config, warnings } = builder("claude-code");

        copyWarningsContributor(services).contribute(config);

        expect(warnings).toEqual([]);
    });
});
