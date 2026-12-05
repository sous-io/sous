import { describe, expect, it } from "vitest";
import type { RunningIntent, Sous } from "@sous-io/sous-plugin-api";
import { makeEngine, nothing, plugin } from "./helpers.js";

describe("sous.intents.running()", () => {
    /**
     * Code an intent runs sees the intents it runs inside, outermost first; outside any intent the
     * list is empty. A nested intent's input is the one it was given.
     *
     * update { dryRun: true } runs build {} // inside build: [update, build]
     */
    it("should list the intents the calling code runs inside, outermost first", async () => {
        let api: Sous | undefined;
        const seen: Array<Array<{ intent: string; input: unknown }>> = [];
        const { engine } = makeEngine([
            plugin("p", (sous) => {
                api = sous;
                sous.intents.add({
                    intent: "update",
                    handle: async (_input, ctx) => {
                        seen.push(sous.intents.running().map((run) => ({ intent: run.intent, input: run.input })));
                        await ctx.run("build", { quick: true });

                        return nothing();
                    },
                });
                sous.intents.add({
                    intent: "build",
                    handle: () => {
                        seen.push(sous.intents.running().map((run) => ({ intent: run.intent, input: run.input })));

                        return nothing();
                    },
                });
            }),
        ]);

        await engine.buildConfig();
        await engine.submit({ intent: "update", input: { dryRun: true } });

        expect(seen).toEqual([
            [{ intent: "update", input: { dryRun: true } }],
            [
                { intent: "update", input: { dryRun: true } },
                { intent: "build", input: { quick: true } },
            ],
        ]);
        expect(api!.intents.running()).toEqual([]);
    });

    /**
     * One run is one object, the same in its `.before` and `.after` listeners, so a plugin can key
     * a WeakMap by it.
     *
     * build.before and build.after // -> the same object
     */
    it("should hand out the same object for one run in every listener", async () => {
        const runs: RunningIntent[] = [];
        const { engine } = makeEngine([
            plugin("p", (sous) => {
                sous.intents.add({ intent: "build", handle: () => nothing() });
                sous.on("build.before", () => void runs.push(sous.intents.running().at(-1)!));
                sous.on("build.after", () => void runs.push(sous.intents.running().at(-1)!));
            }),
        ]);

        await engine.buildConfig();
        await engine.submit({ intent: "build" });

        expect(runs).toHaveLength(2);
        expect(runs[0]).toBe(runs[1]);
    });

    /**
     * Two chains running at once each see only their own intents, never the other's.
     *
     * slow { name: "a" } and slow { name: "b" }, parallel // -> each sees itself alone
     */
    it("should keep chains running at once apart", async () => {
        const seen: string[] = [];
        let release: () => void = () => {};
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const { engine } = makeEngine([
            plugin("p", (sous) => {
                sous.intents.add({
                    intent: "slow",
                    handle: async (raw: unknown) => {
                        const input = raw as { name: string };
                        if (input.name === "a") {
                            await gate;
                        } else {
                            release();
                        }

                        seen.push(`${input.name}: ${sous.intents.running().map((run) => (run.input as { name: string }).name).join(", ")}`);

                        return nothing();
                    },
                });
            }),
        ]);

        await engine.buildConfig();
        await Promise.all([engine.submit({ intent: "slow", input: { name: "a" } }, { parallel: true }), engine.submit({ intent: "slow", input: { name: "b" } }, { parallel: true })]);

        expect(seen.sort()).toEqual(["a: a", "b: b"]);
    });

    /**
     * A chain submitted from inside another intent is a chain of its own, not nested in it.
     *
     * outer submits inner // inside inner: [inner]
     */
    it("should start a submitted chain on its own", async () => {
        const seen: string[][] = [];
        const { engine } = makeEngine([
            plugin("p", (sous) => {
                sous.intents.add({
                    intent: "outer",
                    handle: async (_input, ctx) => {
                        await ctx.engine.submit({ intent: "inner" }, { parallel: true });

                        return nothing();
                    },
                });
                sous.intents.add({
                    intent: "inner",
                    handle: () => {
                        seen.push(sous.intents.running().map((run) => run.intent));

                        return nothing();
                    },
                });
            }),
        ]);

        await engine.buildConfig();
        await engine.submit({ intent: "outer" }, { parallel: true });

        expect(seen).toEqual([["inner"]]);
    });
});
