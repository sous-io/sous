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
    { kind: "unmatched", recipe: "acme/widget", copy: 0, files: ["d/x.md"], whole: true, message: "acme/widget publishes nothing of copies[0]." },
    { kind: "copies-unavailable", recipe: "acme/hosted", version: "1.0.0", unavailable: { reason: "host-cannot-fetch", host: "gitlab" }, message: "gitlab cannot download them." },
    { kind: "copies-unavailable", recipe: "acme/unknown", version: "1.0.0", unavailable: { reason: "index-unknown" }, message: "no index lists acme/unknown." },
    { kind: "copies-unavailable", recipe: "acme/later", version: "1.0.0", unavailable: { reason: "not-downloaded" }, message: "this command downloads nothing." },
];

/** Services holding a copies service that reports the problems. */
const services = { get: () => ({ problems: () => PROBLEMS }) } as never;

describe("copyWarningsContributor()", () => {
    /**
     * The build warns about collisions and recipes built without their copied files, each with its
     * reason; an unmatched copy, and copied files a command that downloads nothing left behind
     * (such a command builds nothing), are data only.
     */
    it("should warn about collisions and recipes built without their copied files, but not unmatched or merely not downloaded copies", () => {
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
