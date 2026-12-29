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
];

/** Services holding a copies service that reports the problems. */
const services = { get: () => ({ problems: () => PROBLEMS }) } as never;

describe("copyWarningsContributor()", () => {
    /**
     * The build warns about collisions and recipes released without their copies; an unmatched copy is data only.
     */
    it("should warn about collisions and recipes released without copies, but not unmatched copies", () => {
        const { config, warnings } = builder();

        copyWarningsContributor(services).contribute(config);

        expect(warnings).toEqual(["acme/old was released by an older Sous.", "acme/widget collides."]);
    });

    /** A harness's own build says nothing: the build with no harness already did. */
    it("should warn only in the build with no harness", () => {
        const { config, warnings } = builder("claude-code");

        copyWarningsContributor(services).contribute(config);

        expect(warnings).toEqual([]);
    });
});
