#!/usr/bin/env node
/**
 * Prints every visible command, command flag, global flag and top-level config key that no file
 * of the core recipe (`.sous/recipes/core/`) names, so `/audit-core` starts from the gaps instead
 * of having agents search for them.
 *
 * A command counts as named when `sous <command>` appears in a recipe file, a flag when
 * `--<flag>` does (a flag that only repeats one of the command's arguments is skipped), and a
 * config key when its path does. Naming is not describing: an empty list
 * means every feature is mentioned somewhere, not that each is described well.
 *
 * Run it from anywhere inside the repository:
 *
 *     node .sous/skills/audit-core/scripts/unnamed-features.mjs
 *
 * It exits 0 when nothing is missing and 1 otherwise.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const repoRoot = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const recipeRoot = path.join(repoRoot, ".sous", "recipes", "core");

/** The text of every file under a directory, joined. */
function readAllText(directory) {
    return fs
        .readdirSync(directory, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => fs.readFileSync(path.join(entry.parentPath, entry.name), "utf8"))
        .join("\n");
}

const features = JSON.parse(
    execFileSync("pnpm", ["-s", "features:list"], { cwd: repoRoot, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }),
);
const recipeText = readAllText(recipeRoot);
const named = (text) => recipeText.includes(text);

/**
 * Whether a flag only repeats one of the command's arguments (`sous launch --tool` for
 * `sous launch <tool>`). The recipe covers those with one rule, that every argument may be given
 * as a flag, so they are not listed one by one.
 */
const isArgument = (command, flag) => command.arguments.some((argument) => argument.name === flag.name);

const visibleCommands = features.commands.filter((command) => !command.hidden);
const missing = {
    commands: visibleCommands.filter((command) => !named(`sous ${command.command}`)).map((command) => `sous ${command.command}`),
    flags: visibleCommands.flatMap((command) =>
        command.flags.filter((flag) => !flag.hidden && !isArgument(command, flag) && !named(`--${flag.name}`)).map((flag) => `sous ${command.command} --${flag.name}`),
    ),
    globalFlags: features.globalFlags.filter((flag) => !flag.hidden && !named(`--${flag.name}`)).map((flag) => `--${flag.name}`),
    configKeys: features.configKeys.filter((key) => !named(key.path)).map((key) => key.path),
};

let total = 0;

for (const [kind, items] of Object.entries(missing)) {
    total += items.length;
    console.log(`${kind} not named in the core recipe: ${items.length}`);

    for (const item of items) {
        console.log(`  ${item}`);
    }
}

process.exitCode = total === 0 ? 0 : 1;
