/**
 * `repo.init`: scaffolds a new recipe repository, modeled on `sous-io/the-pantry`: a repository
 * manifest, one example recipe with a placeholder skill, a README, a `CONTRIBUTING.md`, and a block
 * in `.gitignore` and one in `.gitattributes` (LF line endings, because recipe files are hashed byte
 * for byte). The CI workflow and any other host files come from the `repository-host` entity
 * (`scaffoldFiles`), so nothing host-specific lives here. No index is written: a new manifest
 * embeds the published data, which the first release writes.
 *
 * It never replaces a file that exists unless `--overwrite` says to: a whole file that exists is
 * skipped, with a note naming it, and a block between sous's marker comments is added to the file
 * or updated in place. `--for-project` writes only the manifest, for a project that publishes its
 * own recipes, and asks about the CI workflow, an example recipe and a `README.md` section.
 *
 * Then it runs `init` in the same directory, so the repository is also a sous project: `init`
 * imports any `CLAUDE.md`, `AGENTS.md` and skills already there (or, with nothing to import, writes a
 * memory saying this is a sous recipe repository), and compiles the agent instructions from
 * `.sous/`. A directory that already holds a sous config keeps it, and `init` is not run.
 *
 * The scaffold is planned in memory, written, and the files it wrote read back with the very
 * parsers sous reads a real repository with; a scaffold sous cannot read is reported against the
 * file it just wrote.
 */

import fs from "node:fs";
import path from "node:path";
import { ConfigError, IntentOutput, IntentOutputs, ReportEntryStyle, Table, VariableSet, type Context } from "@sous-io/sous-plugin-api";
import type { RepositoryHostEntity, ScaffoldFile } from "@sous-io/sous-plugin-recipes/types";
import type { RepoInitInput, RepoInitResult } from "../types.js";
import { outputsOf, textOutput, toolsFrom, type AuthoringTools } from "../tools.js";
import { commentStyleForPath, parseLines } from "@sous-io/sous-lib-documents";
import { locateRepoManifest, SOUS_DIRNAME } from "@sous-io/sous-plugin-formats";
import { RECIPE_MANIFEST_FILE, REPO_MANIFEST_FILE, toPosix } from "../shared/repository.js";
import { hostForUrl } from "../submit/submit.js";
import {
    buildContributing,
    buildExampleSkill,
    buildProjectRepoManifest,
    buildReadme,
    buildRecipeManifest,
    buildRepoManifest,
    exampleRecipePath,
    gitattributesLines,
    gitignoreLines,
    readmeSectionLines,
    SCAFFOLD_BLOCK,
    type ScaffoldContext,
} from "./templates.js";

/** The one example recipe every scaffold writes. */
export const EXAMPLE_RECIPE_NAME = "example";

/** Where and when a scaffold runs: the chain's working directory (`ctx.cwd`), or a test's. */
export interface ScaffoldOptions {
    readonly cwd: string;
    readonly now?: Date;
}

/**
 * The intent's handler: the scaffold, then `init` in the same directory. With `--for-project`, the
 * directory defaults to the project's root, and `init` is not run: the project is set up already,
 * or is the user's to set up.
 */
export async function handleInit(input: RepoInitInput, ctx: Context): Promise<IntentOutputs<RepoInitResult>> {
    const tools = toolsFrom(ctx);
    const forProject = input.forProject === true;
    const cwd = forProject && input.directory === undefined ? (ctx.project?.root ?? ctx.cwd) : ctx.cwd;
    const result = await scaffoldRepo(tools, input, { cwd });
    const scaffolded = outputsOf(tools, result);

    if (forProject) {
        return scaffolded;
    }
    const configured = ctx.services.get("config-files.loader").findMain(path.join(result.directory, ".sous"));

    if (configured !== undefined) {
        return new IntentOutputs<RepoInitResult>([
            ...scaffolded.toArray().slice(0, -1),
            textOutput(`${configured} already exists, so the repository keeps its sous config and 'sous init' was not run.`, ReportEntryStyle.Note),
            ...scaffolded.toArray().slice(-1),
        ]);
    }

    const initialized = await ctx.run("init", {
        directory: result.directory,
        name: result.name,
        yes: input.yes === true,
        dryRun: result.dryRun,
        ...(input.moveIncludes === undefined ? {} : { moveIncludes: input.moveIncludes }),
        ...(input.copyIncludes === undefined ? {} : { copyIncludes: input.copyIncludes }),
        ...(input.leaveIncludes === undefined ? {} : { leaveIncludes: input.leaveIncludes }),
        ...(input.noBuild === undefined ? {} : { noBuild: input.noBuild }),
        ...(input.hooks === undefined ? {} : { hooks: input.hooks }),
        ...(input.pullHooks === undefined ? {} : { pullHooks: input.pullHooks }),
        ...(input.install === undefined ? {} : { install: input.install }),
    });

    // init's outputs go before the closing output that carries the result.
    const outputs = scaffolded.toArray();

    return new IntentOutputs<RepoInitResult>([
        ...outputs.slice(0, -1),
        ...initialized.toArray().map((output) => new IntentOutput({ ...output, data: undefined })),
        ...outputs.slice(-1),
    ]);
}

/** How a file the scaffold plans is written. */
type PlannedFile =
    /** A whole file: written when missing, skipped when present, replaced under `--overwrite`. */
    | (ScaffoldFile & { readonly kind: "file" })
    /** A block of lines between sous's marker comments, added to the file or updated in place. */
    | { readonly kind: "block"; readonly path: string; readonly lines: readonly string[] };

/** What happened to one planned file. */
type FileOutcome = "written" | "overwritten" | "edited" | "unchanged" | "skipped";

/** The words the result table uses for each outcome, done and in a dry run. */
const OUTCOME_WORDS: Readonly<Record<FileOutcome, readonly [done: string, dryRun: string]>> = {
    written: ["written", "would write"],
    overwritten: ["overwritten", "would overwrite"],
    edited: ["edited", "would edit"],
    unchanged: ["already up to date", "already up to date"],
    skipped: ["skipped, it already exists", "would skip, it already exists"],
};

/** What `--for-project` adds besides `sous.repo.yaml`; a full scaffold adds all three. */
interface Additions {
    readonly workflow: boolean;
    readonly example: boolean;
    readonly readme: boolean;
}

/** Creates a recipe repository in a directory, or makes a project one. */
export async function scaffoldRepo(tools: AuthoringTools, input: RepoInitInput, options: ScaffoldOptions): Promise<RepoInitResult> {
    const forProject = input.forProject === true;
    const directory = path.resolve(options.cwd, input.directory ?? ".");
    const name = normalizeName(input.name ?? path.basename(directory), "--name");
    const namespace = normalizeName(input.namespace ?? name, "--namespace");
    const dryRun = input.dryRun === true;
    const overwrite = input.overwrite === true;

    assertProjectSwitches(input);

    tools.results.push(
        tools.commandVariables({
            Directory: directory,
            Name: input.name ?? "(from the directory name)",
            Namespace: input.namespace ?? "(same as the repository name)",
        }),
    );

    const existing = fs.existsSync(directory) ? locateRepoManifest(directory) : undefined;
    const keptManifest = existing !== undefined && !overwrite;
    const manifestPath = keptManifest
        ? toPosix(path.relative(directory, existing.path))
        : input.inSousDirectory === true
          ? `${SOUS_DIRNAME}/${REPO_MANIFEST_FILE}`
          : REPO_MANIFEST_FILE;
    const wanted: Additions = forProject ? await askWhatToAdd(tools, input) : { workflow: true, example: true, readme: true };
    const host = wanted.workflow ? await chooseHost(tools, directory, input.host) : undefined;
    const hostFiles = host?.scaffoldFiles?.({ name, namespace, sousVersion: tools.sousVersion }) ?? [];
    const workflow = hostFiles.find((file) => /workflow|ci/i.test(file.path))?.path ?? hostFiles[0]?.path;
    const context: ScaffoldContext = {
        name,
        namespace,
        recipe: EXAMPLE_RECIPE_NAME,
        ...(forProject ? { recipeDir: `${SOUS_DIRNAME}/recipes/${EXAMPLE_RECIPE_NAME}` } : {}),
        sousVersion: tools.sousVersion,
        ...(workflow === undefined ? {} : { workflow }),
        ...(host?.proposalNoun === undefined ? {} : { proposalNoun: host.proposalNoun }),
    };
    // A full scaffold's example recipe beside a manifest sous keeps would be one the manifest does not list.
    const exampleDropped = keptManifest && !forProject;
    const example = wanted.example && !exampleDropped;
    const manifest = forProject ? buildProjectRepoManifest(context) : buildRepoManifest(context);
    const planned: PlannedFile[] = [
        { kind: "file", path: manifestPath, content: tools.repoManifest.stringify(manifest) },
        ...(example ? exampleFiles(context) : []),
        ...(forProject ? projectFiles(wanted) : repositoryFiles(context)),
        ...hostFiles.map((file): PlannedFile => ({ ...file, kind: "file" })),
    ];
    const outcomes = planned.map((file) => ({ file, outcome: settle(directory, file, overwrite, dryRun) }));
    const wrote = (relative: string): boolean => outcomes.some(({ file, outcome }) => file.path === relative && (outcome === "written" || outcome === "overwritten"));

    if (!dryRun) {
        const recipeManifest = `${exampleRecipePath(context)}/${RECIPE_MANIFEST_FILE}`;

        await verifyScaffold(tools, directory, context, {
            manifest: wrote(manifestPath) ? manifestPath : undefined,
            recipe: example && wrote(recipeManifest) ? exampleRecipePath(context) : undefined,
            namespaces: !forProject,
        });
    }

    for (const { file, outcome } of outcomes) {
        if (file.kind === "file" && file.warning !== undefined && outcome !== "skipped") {
            tools.reporter.warning(file.warning);
        }
    }

    const skipped = outcomes.filter(({ outcome }) => outcome === "skipped").map(({ file }) => file.path);

    tools.results.push(
        new IntentOutput({
            title: forProject ? "Making this project a recipe repository" : "Creating a recipe repository",
            result: new Table(
                [
                    { key: "action", header: "Action" },
                    { key: "file", header: "File", kind: "path" },
                ],
                outcomes.map(({ file, outcome }) => ({ action: OUTCOME_WORDS[outcome][dryRun ? 1 : 0], file: path.join(directory, file.path) })),
            ),
            style: ReportEntryStyle.Table,
        }),
    );

    if (skipped.length > 0) {
        tools.results.push(
            textOutput(
                skipped.length === 1
                    ? `${skipped[0]} already exists, so sous left it as it was. Pass --overwrite to replace it with the scaffold's.`
                    : `${skipped.length} files already exist, so sous left them as they were: ${skipped.join(", ")}. Pass --overwrite to replace them with the scaffold's.`,
                ReportEntryStyle.Note,
            ),
        );
    }

    if (exampleDropped) {
        tools.results.push(textOutput(`No example recipe was written, because the existing ${manifestPath} would not list it.`, ReportEntryStyle.Note));
    }

    if (wanted.workflow && host === undefined) {
        tools.results.push(
            textOutput(
                "No repository host was named or found from a git remote, and no plugin adds GitHub's, so no CI workflow was " +
                    "written. Pass '--host <id>' (such as 'gitlab') to add the one your host runs.",
                ReportEntryStyle.Note,
            ),
        );
    }

    return {
        directory,
        name,
        namespace,
        ...(host === undefined ? {} : { host: host.id }),
        files: outcomes.filter(({ outcome }) => outcome !== "skipped" && outcome !== "unchanged").map(({ file }) => file.path),
        skipped,
        manifest: manifestPath,
        dryRun,
    };
}

/** Refuses `--workflow`, `--example` and `--readme` (or their `--no-` forms) without `--for-project`. */
function assertProjectSwitches(input: RepoInitInput): void {
    if (input.forProject === true) {
        return;
    }

    for (const [flag, value] of [
        ["workflow", input.workflow],
        ["example", input.example],
        ["readme", input.readme],
    ] as const) {
        if (value !== undefined) {
            throw new ConfigError(`--${value ? "" : "no-"}${flag} only applies with --for-project.`, {
                details: ["Without --for-project, 'sous repo init' writes the whole scaffold: the CI workflow, the example recipe and a README."],
            });
        }
    }
}

/** The example recipe: its manifest and its placeholder skill. */
function exampleFiles(context: ScaffoldContext): PlannedFile[] {
    const recipeDir = exampleRecipePath(context);

    return [
        { kind: "file", path: `${recipeDir}/${RECIPE_MANIFEST_FILE}`, content: buildRecipeManifest(context) },
        { kind: "file", path: `${recipeDir}/skills/example-skill/SKILL.tpl.md`, content: buildExampleSkill(context) },
    ];
}

/** The files only a full scaffold writes: a README, `CONTRIBUTING.md`, and its blocks in `.gitignore` and `.gitattributes`. */
function repositoryFiles(context: ScaffoldContext): PlannedFile[] {
    return [
        { kind: "file", path: "README.md", content: buildReadme(context) },
        { kind: "file", path: "CONTRIBUTING.md", content: buildContributing(context) },
        { kind: "block", path: ".gitignore", lines: gitignoreLines() },
        { kind: "block", path: ".gitattributes", lines: gitattributesLines() },
    ];
}

/** The files `--for-project` writes besides the manifest and the example: the `README.md` section, when wanted. */
function projectFiles(wanted: Additions): PlannedFile[] {
    return wanted.readme ? [{ kind: "block", path: "README.md", lines: readmeSectionLines() }] : [];
}

/**
 * What `--for-project` adds besides `sous.repo.yaml`: each answered by its switch, else asked one
 * at a time. Without a terminal, or under `--yes`, a question no switch answers takes its default,
 * which adds nothing.
 */
async function askWhatToAdd(tools: AuthoringTools, input: RepoInitInput): Promise<Additions> {
    const ask = async (answer: boolean | undefined, message: string, flag: string): Promise<boolean> => {
        if (answer !== undefined) {
            return answer;
        }

        if (input.yes === true || !tools.prompter.interactive) {
            return false;
        }

        return tools.prompter.confirm({ message, answeredBy: `--${flag} or --no-${flag}`, default: false });
    };

    const workflow = await ask(input.workflow, "Add a CI workflow that checks recipe changes and releases them after a merge?", "workflow");
    const example = await ask(input.example, `Add an example recipe in ${SOUS_DIRNAME}/recipes/${EXAMPLE_RECIPE_NAME}?`, "example");
    const readme = await ask(input.readme, "Add a section about this project's recipes to README.md?", "readme");

    return { workflow, example, readme };
}

/** Writes one planned file as its kind says, and says what happened; a dry run only says. */
function settle(directory: string, file: PlannedFile, overwrite: boolean, dryRun: boolean): FileOutcome {
    const target = path.join(directory, file.path);
    const exists = fs.existsSync(target);

    if (file.kind === "block") {
        const document = parseLines(exists ? fs.readFileSync(target, "utf8") : "", { comment: commentStyleForPath(target), label: target });

        document.setBlock(SCAFFOLD_BLOCK, file.lines);

        if (exists && !document.changed()) {
            return "unchanged";
        }

        if (!dryRun) {
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, exists ? document.toString() : ensureFinalNewline(document.toString()), "utf8");
        }

        return exists ? "edited" : "written";
    }

    if (exists && !overwrite) {
        return "skipped";
    }

    if (!dryRun) {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, file.content, "utf8");

        if (file.executable === true) {
            fs.chmodSync(target, 0o755);
        }
    }

    return exists ? "overwritten" : "written";
}

/** A new file's text with a line break at its end. */
function ensureFinalNewline(text: string): string {
    return text === "" || text.endsWith("\n") ? text : `${text}\n`;
}

/** The host a scaffold writes CI for when none is named or found: today's command always wrote GitHub's. */
const DEFAULT_HOST = "github";

/**
 * The host whose files the scaffold gets: the one named, else the one reading the directory's
 * `origin` remote, else GitHub when a plugin adds it, else none.
 */
async function chooseHost(tools: AuthoringTools, directory: string, named: string | undefined): Promise<RepositoryHostEntity | undefined> {
    if (named !== undefined) {
        const host = tools.entities.get("repository-host", named);

        if (host === undefined) {
            const known = tools.entities.list("repository-host").map((entry) => entry.id);

            throw new ConfigError(
                `No repository host is called '${named}'.\n  ${known.length === 0 ? "No plugin adds a repository host." : `The hosts are: ${known.join(", ")}.`}`,
            );
        }

        return host;
    }

    const url = fs.existsSync(directory) ? await tools.git.remoteUrl(directory, "origin").catch(() => undefined) : undefined;
    const found = url === undefined ? undefined : hostForUrl(tools, url);

    return found ?? tools.entities.get("repository-host", DEFAULT_HOST);
}

/**
 * Reads back every file the scaffold wrote that has to parse, with the parsers that read a
 * published repository: the manifest, and the example recipe's manifest, whose namespace a full
 * scaffold's manifest declares.
 */
async function verifyScaffold(
    tools: AuthoringTools,
    directory: string,
    context: ScaffoldContext,
    written: { manifest: string | undefined; recipe: string | undefined; namespaces: boolean },
): Promise<void> {
    const manifestPath = written.manifest === undefined ? undefined : path.join(directory, written.manifest);
    const manifest = manifestPath === undefined ? undefined : tools.repoManifest.parse(await tools.manifests.readFile(manifestPath), manifestPath);

    if (written.recipe !== undefined) {
        const recipeManifestPath = path.join(directory, written.recipe, RECIPE_MANIFEST_FILE);
        const recipe = tools.recipeManifest.parse(await tools.manifests.readFile(recipeManifestPath), recipeManifestPath);

        if (written.namespaces && manifest !== undefined && (recipe.namespace === undefined || !Object.hasOwn(manifest.namespaces ?? {}, recipe.namespace))) {
            throw new ConfigError(
                `The scaffold in ${directory} is inconsistent.\n` +
                    `  The recipe at ${written.recipe} declares the namespace '${recipe.namespace}', which ${written.manifest} does not declare.\n` +
                    `  This is a bug in sous; please report it.`,
            );
        }
    }

    if (manifest !== undefined && manifest.name !== context.name) {
        throw new ConfigError(
            `The scaffold in ${directory} is inconsistent: the repo manifest names it '${manifest.name}' rather than '${context.name}'.\n` +
                `  This is a bug in sous; please report it.`,
        );
    }
}

/**
 * A name the manifests accept: lowercase kebab case. Lower-cases first, so a directory called
 * `My-Recipes` gives `my-recipes`.
 */
export function normalizeName(value: string, flagName: string): string {
    const normalized = value.trim().toLowerCase();

    if (!/^[a-z][a-z0-9-]*$/.test(normalized)) {
        throw new ConfigError(
            `'${value}' cannot be used as a name here.\n` +
                `  A repository name and a namespace name are lowercase kebab-case: a letter, then letters, digits or ` +
                `hyphens (for example 'the-pantry').\n` +
                `  Pass ${flagName} to choose one, or run the command in a directory whose own name fits.`,
        );
    }

    return normalized;
}
