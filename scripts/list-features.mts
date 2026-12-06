/**
 * Prints, as JSON on stdout, every feature sous has that a user can see or
 * set, so an audit can check the documentation against the code: every
 * command with its words, one-sentence help, arguments and flags (name, type,
 * default, help, whether required), every config key with its description,
 * and every flag all commands accept (`--debug` and the like).
 *
 * Nothing here is hand-listed. The script starts a sous engine with the
 * built-in plugins and no project, the same set the published bin loads, and
 * reads what the plugins registered: the command tree the CLI itself is made
 * from (`cli.commands`, which `sous-plugin-cli` builds from the intent
 * registry, so flags are parsed by the CLI's own code), the MCP tool each
 * command also is (`mcp.tools`), the `config-key` entities and the
 * `cli-global-argument` entities. Environment variables are not listed: no
 * plugin registers them, they follow from the config key and variable names.
 *
 * Run it from the repository root:
 *
 *     pnpm features:list > features.json
 *
 * Output is sorted (commands by their words, flags by name, keys by path), so
 * two runs on two commits differ only where a feature changed. Problems go to
 * stderr; stdout holds only the JSON.
 *
 * It reads the workspace packages from their TypeScript source, so nothing has
 * to be built first (see `lib/from-source.mts`). The engine runs in an empty
 * temporary directory, with HOME pointing there too, so neither this checkout's
 * own `.sous/` nor the machine's user config can add plugins or keys.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runFromSource } from "./lib/from-source.mts";

runFromSource(import.meta.url);

const { createEngine } = await import("../packages/sous-lib-core/src/index.js");
const { BUILT_IN_PLUGINS, sousVersion } = await import("../packages/sous/src/index.js");
const { toJsonSchema } = await import("../packages/sous-plugin-api/src/index.js");
const { globalSpecs } = await import("../packages/sous-plugin-cli/src/index.js");
type FlagSpec = import("../packages/sous-plugin-cli/src/index.js").FlagSpec;
type Command = import("../packages/sous-plugin-cli/src/index.js").Command;

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Drops keys whose value is undefined, so the JSON only carries what is known. */
function defined<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, inner]) => inner !== undefined)) as T;
}

function describeFlag(flag: FlagSpec) {
  return defined({
    name: flag.name,
    aliases: [...flag.aliases].sort(byText),
    short: flag.short,
    type: flag.kind,
    multiple: flag.multiple,
    default: flag.defaultValue,
    choices: flag.choices,
    required: flag.required,
    hidden: flag.hidden,
    help: flag.description,
  });
}

const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "sous-features-"));

try {
  const engine = createEngine({
    env: { HOME: emptyDir },
    cwd: emptyDir,
    app: { name: "sous", version: sousVersion() },
    builtIns: BUILT_IN_PLUGINS,
  });
  const built = await engine.buildConfig();

  const tree = built.services.get("cli.commands");
  for (const warning of tree.warnings) console.error(`warning: ${warning}`);

  const mcpTools = new Map(built.services.get("mcp.tools").list().map((tool) => [tool.intent, tool.name]));

  const commands = tree
    .commands()
    .map((command: Command) => {
      const definition = command.info.definition;
      return defined({
        command: command.path.join(" "),
        intent: command.intent,
        plugin: command.plugin,
        aliases: tree
          .aliasesOf(command)
          .map((words: readonly string[]) => words.join(" "))
          .sort(byText),
        hidden: command.hidden,
        summary: definition.summary,
        description: definition.description,
        mcpTool: mcpTools.get(command.intent),
        arguments: command.positionals.map((positional) =>
          defined({
            name: positional.name,
            type: positional.kind,
            variadic: positional.variadic,
            required: positional.required,
            help: positional.description,
          })
        ),
        flags: command.flags.map(describeFlag).sort((a, b) => byText(a.name, b.name)),
      });
    })
    .sort((a, b) => byText(a.command, b.command));

  const configKeys = built.entities
    .list("config-key")
    .map((key) => defined({ path: key.id, description: key.description, schema: toJsonSchema(key.schema) }))
    .sort((a, b) => byText(a.path, b.path));

  const globalFlags = globalSpecs(built.entities.list("cli-global-argument"))
    .map((spec) => defined({ ...describeFlag(spec), valueName: spec.valueName }))
    .sort((a, b) => byText(a.name, b.name));

  const commandGroups = built.entities
    .list("cli-group")
    .map((group) =>
      defined({ command: group.command.join(" "), summary: group.summary, description: group.description, hidden: group.hidden })
    )
    .sort((a, b) => byText(a.command, b.command));

  const output = { version: sousVersion(), commands, commandGroups, globalFlags, configKeys };
  process.stdout.write(JSON.stringify(output, null, 2) + "\n");
} finally {
  fs.rmSync(emptyDir, { recursive: true, force: true });
}
