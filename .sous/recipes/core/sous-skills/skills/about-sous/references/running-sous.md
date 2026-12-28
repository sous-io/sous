# Running Sous as an Agent

The flags every command takes, and the commands that help run sous itself. `sous --help` lists the
global flags under their own heading; the installed sous's `docs/markdown/commands.md` holds every
detail.

## Arguments as Flags

Every argument a command takes may also be given as a flag of the same name, so `sous tool enable codex`
and `sous tool enable --tool codex` are the same, and so are `sous vars map TEAM_API_URL misc/stuff/apiUrl` and
`sous vars map --env-name TEAM_API_URL --target misc/stuff/apiUrl`. `sous <command> --help` names each argument.

## Global Flags

These work on every command:

- `--non-interactive` never asks a question; a run that would have asked fails instead, naming the
  question and the flag that answers it. Sous already behaves this way without a terminal (a pipe,
  a file, CI, an agent's shell), so pass it to make that certain.
- `--json` prints the result as JSON on standard output, on the commands that print a listing or a
  report. Progress and messages stay on standard error, so the JSON stays clean to parse.
- `--log-level <level>` shows messages at that level and above: `debug`, `info`, `notice`,
  `warning`, `error`, `critical`, `alert` or `emergency`. `--debug` (also `--verbose`) is
  `--log-level debug`, which also shows every unchanged file of a build, each step that went over
  its time budget, and the keys sous ignored in files it wrote or someone else published.
- `--timings` prints how long each step of the run took, when the command finishes.
- `-y, --yes` (also `--force`) runs the migrations waiting in the project without asking, taking each
  question's default. A command with a `--yes` of its own reads it as its own flag too: on `build`,
  `--yes` needs `--update`.
- `--skip-failed-migrations` runs the command even when a waiting migration fails or cannot be
  answered; that migration is tried again next time.
- `--skip-sous-version-checks` (or `SOUS_SKIP_SOUS_VERSION_CHECKS=1`) runs past every check that
  this sous meets a `requires.sous` (the project's or a recipe's); `--skip-plugin-checks` (or
  `SOUS_SKIP_PLUGIN_CHECKS=1`) runs past every `requires.plugins` check. Each prints one warning per
  run, such as `Warning: --skip-sous-version-checks is on. Sous is not checking whether this version
  of Sous meets the project's or its recipes' requirements, which can produce wrong output or damage
  the project's Sous files.` Pass one only when the user asks; the fix is `sous upgrade` or
  `sous plugin install`. Neither gets past a file in a newer format version.
- `-c, --config <path>` (also `--sous-config`), `--sous-dir <path>` and `--sous-confd <path>` point
  sous at a config file, a `.sous/` directory or a `conf.d/` directory instead of the ones it finds by
  walking up from the working directory. YOU MUST load `about-sous-configuration` before using them.

`sous --help` and `sous --version` run even when the config cannot be built, printing the problem
first.

A command exits `0` on success, `2` when sous could not parse the command line, and `1` on any other
failure. `SOUS_DEBUG=1` prints the stack trace under a failure.

## Finding Out What Sous Can Do

- `sous help [COMMAND...]` prints the help for sous, a topic or one command, exactly as
  `sous <command> --help` does; it works in any directory. A misspelled command gets a suggestion.
- `sous version` (also `sous --version`) prints the version serving this project; `--verbose` adds
  the package, where it is installed, the platform and the Node build. A project that installs its
  own sous runs that copy, so this is the version to quote in a bug report.
- `sous completion <bash|zsh|fish>` prints a shell completion script for the user to add to their
  shell, for example `eval "$(sous completion bash)"`.

## `sous mcp`

Serves the project to an agent tool over MCP, on standard input and output (`--transport stdio`,
the only one). Every command is a tool, its messages arrive as MCP log messages, and its questions
as MCP elicitation. It keeps serving the project it started in. An agent tool runs it from its MCP
settings:

```json
{
    "mcpServers": {
        "sous": { "command": "npx", "args": ["sous", "mcp"] }
    }
}
```

## `sous timings show`

Prints every timing of its own run (loading plugins, building the config, each contributor and
intent), slowest first, with each one's time budget. Use it, or `--timings` on the slow command, to
find what makes sous slow. `--category <name>` shows one category, such as `contributor` or
`intent`; `--over-budget` shows only the entries that went over their budget. The `budgets` config
key changes a budget.
