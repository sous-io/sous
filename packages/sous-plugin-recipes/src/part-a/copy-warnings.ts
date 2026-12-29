/**
 * The `recipes.copy-warnings` contributor: a build warns, through the reporter the command layer
 * supplies (`config.warn`), about the problems `recipes.copies` reports as data that change what is
 * built: two files at one landing path (with both sources), and an installed recipe built without
 * its copied files, with the reason (an older Sous released it, its host cannot download them, no
 * index on this machine lists it). Copied files no `contents` entry publishes are not a warning,
 * and neither are copied files a command that downloads nothing left in the repository: only a
 * command that reads no recipe files downloads nothing, so nothing is built without them. It adds
 * nothing to the config, and lists nothing when no recipe has copies.
 *
 * ```text
 * warning: recipes.copy-warnings: In the recipe acme/widget, the copied file 'docs/x.md' (copies[0]) replaces the recipe's own file 'references/x.md'.
 * ```
 */

import type { ContributorDefinition, ServiceReader } from "@sous-io/sous-plugin-api";
import type { CopyProblem } from "../types.js";
import { MANIFESTS_CONTRIBUTOR } from "./manifests.js";

/** The contributor's id. */
export const COPY_WARNINGS_CONTRIBUTOR = "recipes.copy-warnings";

/** The `recipes.copy-warnings` contributor. */
export function copyWarningsContributor(services: Pick<ServiceReader, "get">): ContributorDefinition {
    return {
        id: COPY_WARNINGS_CONTRIBUTOR,
        after: [MANIFESTS_CONTRIBUTOR],

        contribute(config) {
            // Copies hold plain values, the same in every harness's build, so the build with no
            // harness warns for all of them.
            if (config.harness.id !== "") {
                return;
            }

            const copies = services.get("recipes.copies");

            for (const problem of copies.problems(config)) {
                if (isWarning(problem)) {
                    config.warn(problem.message);
                }
            }
        },
    };
}

/** Whether a build warns about a problem with copies. */
function isWarning(problem: CopyProblem): boolean {
    return problem.kind !== "unmatched" && !(problem.kind === "copies-unavailable" && problem.unavailable.reason === "not-downloaded");
}
