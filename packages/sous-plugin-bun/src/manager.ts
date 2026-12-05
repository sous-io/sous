/**
 * The `package-manager` entity for Bun: it only describes and plans. sous-plugin-update runs every
 * command it plans, through `host.processes`.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
    AddOptions,
    InstalledPackage,
    InstallScope,
    PackageManagerDetection,
    PlannedCommand,
} from "@sous-io/sous-plugin-update/types";
import type { BunPackageManager } from "./types.js";
import { packageManagerField, packageManagerName, readInstalled, readPackageJson } from "./node-modules.js";

/** Whether a file exists in a directory. */
function has(dir: string, file: string): boolean {
    return fs.existsSync(path.join(dir, file));
}

/**
 * The `node_modules` directory of Bun's global packages. Bun's docs name `install.globalDir`
 * (environment variable `BUN_INSTALL_GLOBAL_DIR`, https://bun.com/docs/runtime/bunfig). Its
 * default, `~/.bun/install/global` (below `BUN_INSTALL` when that is set), is not in the docs this
 * was written from; it is the layout Bun creates. `bun pm bin -g` names the directory of the
 * executables, not of the packages, so it is not used.
 */
function globalModules(): string {
    const dir =
        process.env.BUN_INSTALL_GLOBAL_DIR ?? path.join(process.env.BUN_INSTALL ?? path.join(os.homedir(), ".bun"), "install", "global");

    return path.join(dir, "node_modules");
}

/** The `package-manager` entity for Bun. */
export const bunManager: BunPackageManager = {
    id: "bun",
    description: "Bun, the JavaScript runtime and package manager.",

    async detect(projectRoot): Promise<PackageManagerDetection | undefined> {
        const pkg = readPackageJson(projectRoot);

        if (packageManagerName(pkg) !== "bun" && !has(projectRoot, "bun.lock") && !has(projectRoot, "bun.lockb")) return undefined;

        const version = packageManagerField(pkg, "bun");

        return { id: "bun", detected: true, ...(version === undefined ? {} : { version }) };
    },

    async installed(scope: InstallScope, projectRoot): Promise<InstalledPackage[]> {
        // Bun installs into an npm-style `node_modules`.
        if (scope === "project") {
            if (projectRoot === undefined) return [];

            return readInstalled(path.join(projectRoot, "node_modules"), readPackageJson(projectRoot));
        }

        return readInstalled(globalModules());
    },

    async globalRoot() {
        return globalModules();
    },

    addCommand(specs, options: AddOptions): PlannedCommand {
        // `-E` pins exactly what is named.
        const flags = options.section === "devDependencies" ? ["-d", "-E"] : ["-E"];

        return { command: "bun", args: ["add", ...flags, ...specs], cwd: options.cwd };
    },

    globalInstallCommand(specs): PlannedCommand {
        return { command: "bun", args: ["add", "-g", ...specs] };
    },

    installCommand(options): PlannedCommand {
        // `--frozen-lockfile` is opt-in in Bun, so a plain install may update the lockfile.
        return { command: "bun", args: ["install"], cwd: options.cwd };
    },

    // Bun runs the root package's lifecycle scripts on `bun install`, `prepare` among them. The lifecycle
    // page (https://bun.com/docs/pm/lifecycle) does not name `prepare`, so this follows Bun's behavior.
    afterInstallScript: "prepare",
};
