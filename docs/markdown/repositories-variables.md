# Recipe Variables

A recipe that needs a value from your project publishes a **variable definition**: a name, a type, a question
and a set of constraints. You supply an **answer**. A "question" is only the interactive moment: sous asks one
when a recipe needs a variable and nothing in scope answers it, or when what is there no longer fits.

?> This page is about variables that recipes publish. Your project's own `${var}` configuration variables are
a separate, ceremony-free system; see [Variables](config-variables.md). The two meet in one place only, under
[How a template reads an answer](#how-a-template-reads-an-answer).

## What a definition is, and where it lives

A definition ships inside the recipe that needs it, in its manifest's `variables:` array, so it versions,
resolves, pins and trusts like the rest of the recipe; every field it can carry is listed in
[Variable definitions](repositories-file-formats.md#variable-definitions). `sous repo release` also copies
each version's definitions into the repository's index, which is how `sous recipe show` and
`sous subscription add --dry-run` list a recipe's questions before its files are on your machine. The index
holds definitions only, never an answer; answers come from the ladder below and nowhere else.

A definition is in play when your lockfile pins the recipe that declares it, whether you subscribed to that
recipe or a dependency pulled it in. A recipe the store does not hold yet contributes nothing rather than
failing, so a fresh clone lists what it can until `sous build` restores the rest.

A project can also ask questions no recipe publishes: write the same `variables:` array into a YAML or JSON
file of your own and point `--file` at it. Every `sous vars` command takes that flag, and the definitions in
it are attributed to a pseudo-recipe in the `local` namespace named after the file, so an `apiUrl` declared in
`questions.yaml` generates `SOUS_VAR_LOCAL_QUESTIONS_API_URL`, `SOUS_VAR_LOCAL_API_URL` and `SOUS_VAR_API_URL`.

!> A definition's `validate.pattern` is a regular expression published by someone else, so sous runs each
match on a worker under a fixed budget of 100 milliseconds, and a pattern that exceeds it fails validation
naming the pattern and the recipe rather than blaming your answer. See
[A variable pattern that runs out of time](repositories-troubleshooting.md#a-variable-pattern-that-runs-out-of-time).

## Two recipes, one name

Answers are shared by name, so when several recipes, or several versions of one recipe, define a variable of
the same name, sous asks **one** question, built from the strictest combination of every definition:

- secret when any definition is secret, `scope: local` when any is local, and required when any is required;
- an empty answer allowed only when every definition sets `allowEmpty: true`;
- only the values every definition accepts: the `enum` options they share, the highest `min` and `minLength`,
  the lowest `max` and `maxLength`, and every `pattern`;
- the first definition's prompt, description and example, with the question naming the other recipes
  (`workflow/notes, also used by review/checklist`);
- the first `default` that passes the combination; a default that fails it is dropped.

For example, one recipe defines `port` as a number of at least 1000 and another as a secret number of at most
9000: you are asked once, for a secret number from 1000 to 9000, stored locally.

When no answer could satisfy every definition (one says `number` and the other `string`, their `enum` lists
share no option, or one's `min` is above another's `max`), the definitions are not combined. Sous says why,
naming both, and asks each recipe separately, storing each answer under that recipe's
[recipe-scoped name](#how-sous-finds-an-answer-the-ladder) (`SOUS_VAR_<NAMESPACE>_<RECIPE>_<VARIABLE>`).

Two versions of one recipe (a recipe pinned at a different version for some of the recipes that depend on it)
would share that recipe-scoped name, so when their definitions cannot be combined, sous asks only one of them:
the version the lockfile shares, or else the first version the lockfile lists. The other version gets no
answer, not even its default, and the variable renders empty where that version is used. `sous vars ask`,
`sous vars list` and `sous vars show`, a build, and the question preview of `sous subscription add --dry-run`
and `sous recipe show` warn about it, naming both versions, the recipes that use each, and why the definitions
cannot be combined.

A recipe that only reads another recipe's variable, by listing that recipe under `depends` and using the
name in its templates, does not define it, so it adds nothing to the combination.

## Answer the questions

Subscribing and updating ask what a recipe needs, so in normal use you rarely run `sous vars ask` yourself;
reach for it to choose your own value for a variable a default answered, after editing an env file by hand,
after an upgrade tightened a constraint, or to re-answer with `--all`.

### Which questions subscribing and updating ask

`sous subscription add` and `sous update` ask a variable only when nothing answers it yet and its
definition's `priority` says to:

| The variable | `priority: standard` (or none) | `priority: high` |
|--------------|--------------------------------|------------------|
| Has a default that fits | Not asked; the default is used | Asked, offering the default |
| Has no default, and is required | Asked | Asked |
| Has no default, and is optional (`required: false`) | Not asked; left unanswered | Asked; Enter with nothing typed leaves it unanswered |

A default used this way is not stored as an answer: the build reads the definition's default, so a later
version of the recipe may change it. The run lists every default it used, and how to choose your own value:

```text
▶ Defaults used:
    taskDir  : docs/tasks
    reviewDir: docs/reviews
  A default is not stored as an answer, so a later version of its recipe may change it. To choose your own value, run 'sous vars ask <name>'.
```

Under `--json`, and through MCP, the same list is `defaulted: [{ variable, value }]`. When several recipes
define one name, the variable is `high` when any of their definitions says so.

`sous vars ask` itself ignores `priority`: run with no name it asks every required variable nothing answers,
offering its default, and every variable whose answer no longer fits; with a name or `--all` it asks every
variable it covers. Without a terminal,
see [Answer without a terminal](#answer-without-a-terminal).

### What a question looks like

Every trust decision is settled first: a subscribe resolves the dependency closure and runs the trust
ceremony for each new repository before the first question prints. Questions then run one recipe at a time,
the one you asked for and then each recipe it depends on, with a lead-in and per-recipe counts:

```text
workflow/task-files needs 4 answers, and workflow/sub-agent-delegation, which it depends on, needs 2.

workflow/task-files needs 4 answers before it can be used.
```

Each question prints its header, the publisher's description wrapped to your terminal, and the facts about
the answer: the example, the recipe that asks it, the file the answer is stored in and the environment
variable it is stored as. The prompt shows the value Enter alone accepts in parentheses: the definition's
default, or the value already in scope.

```text
  Question 1 of 4: taskFileRoot

  This recipe mandates the creation of task files that are stored locally and, in
  general, should not be committed. The default stores them in the project's .sous
  directory; any local path works, relative to the project root or absolute.

    Example  : ~/my-task-files
    Recipe   : workflow/task-files
    Stored in: /home/you/project/.sous/.env
    Stored as: SOUS_VAR_TASK_FILE_ROOT

Where should task files be stored? (.sous/tasks)
```

Enter with nothing typed on a question with no default and no value in scope depends on the definition:
`allowEmpty: true` stores an empty answer (`NAME=""`); otherwise an optional question is skipped and nothing
is saved, and a required one is asked again. See [Empty answers](#empty-answers).

An `enum` question lists its options by number and takes the number of the one you pick; a `boolean`
question takes yes or no, in any of the [yes-or-no spellings](commands.md#yes-or-no-values), with the
default capitalized in `[Y/n]` or `[y/N]`. An answer that does not fit
the definition is refused with the reason, and the question is asked again.

An answer goes where its definition's `scope` says: `.sous/.env` for a shared variable, or the env
[override](config-overrides.md) for this project on this machine for a machine-specific variable or a secret
(see [Where answers are stored](#where-answers-are-stored)). An override flag sends every answer of a run to
one place instead. Sending a secret, or a variable the publisher declared machine-specific, to the committed
file is allowed; sous says what that means and asks you to confirm, which is informed consent rather than a
locked door:

```text
workflow/task-files declared this variable a secret, and .sous/.env is committed to git. An answer
stored there enters your project's git history, is pushed with every clone, and is visible to everyone
who can read the repository.

Store this answer in .sous/.env anyway? [y/N]
```

When an answer is entered, two lines say what was stored and where; a secret is never printed:

```text
    Answer  : SOUS_VAR_TASK_FILE_ROOT=.sous/tasks
    Saved to: /home/you/project/.sous/.env
```

Every run ends with a report in up to four parts: `Answers already in scope:`, `Answers stored:`,
`Left unanswered:` and `Defaults used:`. A name several recipes share is reported once, naming the recipes.
When optional variables are left unanswered, the report ends with how to answer them: `sous vars ask <name>`,
or `sous vars ask --all`.

## Empty answers

An empty answer is `NAME=` or `NAME=""` in an env file, `--answer name=`, an empty value in an answers file,
or a value of only spaces. It is a valid answer only when the definition sets `allowEmpty: true`, for an
optional and a required variable alike; without it, sous treats an empty value as no answer at all:

- Given up front (`--answer`, `--answers-file`), it is refused before anything is written, naming the
  variable.
- At a prompt, Enter with nothing typed skips an optional question and saves nothing.
- Already stored, it is passed over as if the name were not set: a less specific name on
  [the ladder](#how-sous-finds-an-answer-the-ladder) may answer instead, else the default applies, else the
  variable is unanswered. A build warns about it and carries on:

```text
1 recipe variable is set to an empty value, which it does not allow, so sous treats it as unanswered:
  - teamName (asked by acme/jira), set empty by the shared scope name SOUS_VAR_TEAM_NAME, from the .env file
Run 'sous vars ask teamName' to answer it, or remove the empty value.
```

`sous vars list` shows such a variable as unanswered (or using its default), naming the empty name, and the
ladder table of `sous vars show` marks that name as ignored. A template tells "not answered" from "empty"
with `== blank`, which is true for both; a variable that allows an empty answer and needs to tell them apart
compares with `== nil` (unanswered) and `== ""` (answered empty).

## Where answers are stored

Answers live in env files:

| File | Committed | Holds by default |
|------|-----------|-------|
| `.sous/.env` | yes | Shared answers (`scope: shared`), the team's defaults |
| `$SOUS_HOME/overrides/projects/<name>/.env` | no, outside the project | Machine-specific answers (`scope: local`) and every secret, for this project in every checkout and worktree |
| `.sous/.env.local` | no, gitignored | Answers stored with `--for-this-checkout`, for this checkout alone |

`sous vars ask` takes the [override flags](config-overrides.md#writing-overrides-from-the-command-line), which
send every answer of the run to one place:

| Flag | Stores every answer in |
|------|------------------------|
| `--for-everyone` | `.sous/.env`; the default for shared variables |
| `--for-me` | the env override for this project, `$SOUS_HOME/overrides/projects/<name>/.env`; the default for local variables and secrets |
| `--for-me-everywhere` | the env override for every project on this machine, `$SOUS_HOME/overrides/everywhere/.env` |
| `--for-this-checkout` | `.sous/.env.local` |

The first answer stored in an override folder lists its `.env` in `$SOUS_HOME/global.config.jsonc`, so every
later command reads it. A project with no `name` keeps its `--for-me` answers under its main checkout's folder
instead, and the command says so. `--save-shared` and `--save-locally`, the older spellings of
`--for-everyone` and `--for-this-checkout`, still work.

Sous edits them the way a careful person would: exactly one value line is rewritten or appended, and
comments, blank lines, ordering and quoting survive untouched. A new entry gets a generated header comment:

```bash
# Set by sous for workflow/qa-variables: Where should a review keep its working files?
# A run writes partial output, logs and diffs somewhere before it assembles the note.
# Edit freely; sous only rewrites the value line.
SOUS_VAR_QA_SCRATCH_DIR=/var/tmp/qa-review
```

Comments are output only; sous never reads one back, and editing the value line changes the answer.

## How sous finds an answer: the ladder

For each variable, sous tries these names in order; the first one holding a value wins. An empty value
counts only for a variable with `allowEmpty: true` (see [Empty answers](#empty-answers)).

| Rung | Name | Example | When it applies |
|------|------|---------|-----------------|
| 1. mapping record | whatever the record names | `TEAM_TOKEN` | Only when a record exists for this variable |
| 2. recipe scope | `SOUS_VAR_<NAMESPACE>_<RECIPE>_<VARIABLE>` | `SOUS_VAR_WORKFLOW_QA_VARIABLES_QA_SERVICE_TOKEN` | Answers this one recipe's variable and nothing else |
| 3. namespace scope | `SOUS_VAR_<NAMESPACE>_<VARIABLE>` | `SOUS_VAR_WORKFLOW_QA_SERVICE_TOKEN` | Answers every recipe in the namespace at once |
| 4. shared scope | `SOUS_VAR_<VARIABLE>` | `SOUS_VAR_QA_SERVICE_TOKEN` | Answers every recipe that declares that variable name |
| 5. declared name | the definition's own `env` field | `QA_SERVICE_TOKEN` | How a recipe binds a value the environment already carries |

Read from the bottom up, the ladder is a story about sharing. One `SOUS_VAR_API_URL` answers every recipe
that wants an `apiUrl`, which is what you want most of the time; when two recipes want the same name and
mean different things, move one answer up a rung and the more specific name wins for that recipe alone.

Each rung is looked up in four places, in this order: the real shell environment, then `.sous/.env.local`,
then the env [override](config-overrides.md) files, then `.sous/.env`. So `SOUS_VAR_API_URL=... sous build`
beats every file, and a machine-specific answer beats the team's committed default; see
[Discovery and location flags](config-discovery.md). `sous vars show` says which of the four gave an answer.

!> Candidate names are only ever GENERATED and looked up, never parsed back into scopes. The underscore is
both the delimiter and a legal identifier character, so no parse would be trustworthy.

`sous vars show` prints the whole ladder, which is the fastest way to see why an answer did or did not take
effect. Here `qaServiceToken` declared `env: QA_SERVICE_TOKEN`, so the bottom rung is that name:

```term
$ sous vars show qaServiceToken
➔ Environment variables sous looks at, most specific first:

  Environment variable                             Rung             Status
  -----------------------------------------------  ---------------  -------------
  SOUS_VAR_WORKFLOW_QA_VARIABLES_QA_SERVICE_TOKEN  recipe scope     not set
  SOUS_VAR_WORKFLOW_QA_SERVICE_TOKEN               namespace scope  not set
  SOUS_VAR_QA_SERVICE_TOKEN                        shared scope     not set
  QA_SERVICE_TOKEN                                 declared name    not set
```

## When names collide: mapping records

A mapping record binds one environment variable, of any name at all, to one fully qualified variable. It is
the top rung and the universal conflict resolver: two recipes wanting the same name, or a name already in use.

You rarely write one by hand, because sous offers one when the conflict appears: when the name an answer
would use already holds a value that does not fit the definition, you are asked where the answer should go:

```text
? SERVICE_TOKEN already holds a value that does not fit serviceToken. Where should this answer go?
> SOUS_VAR_TOOLING_DEPLOY_SERVICE_TOKEN, with a mapping record (recommended)
  SERVICE_TOKEN, replacing what is there
```

Choosing the record writes both the answer under the scoped name and the record binding it, and the run
reports the pair. Where there is no terminal the record is written, since overwriting a value in use is worse.

Sous writes the records it creates into `.sous/conf.d/520-var-mappings.jsonc`, one at a time, so each name
has exactly one. The record's shape and the rest of the managed layers are under
[Configuration keys](repositories-file-formats.md#configuration-keys) and
[Managed config layers](repositories-file-formats.md#managed-config-layers); hand-write one if you prefer.

## See and answer variables from the command line

`sous vars list` prints every variable in play, what answered it, and where the value came from.

```term
$ sous vars list
  Variable        Recipe                 Answered by              Value           Source
  --------------  ---------------------  -----------------------  --------------  --------------------------------
  qaScratchDir    workflow/qa-variables  SOUS_VAR_QA_SCRATCH_DIR  /var/tmp/qa     shared scope, the .env.local file
  qaServiceToken  workflow/qa-variables                           (unanswered)    nothing yet
  qaTaskRoot      workflow/qa-variables  SOUS_VAR_QA_TASK_ROOT    .sous/qa-notes  shared scope, the .env file
```

A variable nothing answers but whose definition has a default shows that default as its value, with the
source `its default; no answer is stored`, because a build uses the default. `(unanswered)` means there is
no answer and no default.

`sous vars show <name>` prints one variable in full: the question, the publisher's description and example,
the recipe and version that published it, the value in scope and whether it fits, its default, the recipes
that require and define it, the name it is stored as and its constraints, and the ladder table above. `Stored in` names the file the value in scope came from (or
the shell environment), and `Saved to` names the file a new answer goes to; the two differ when, say, a
machine-specific answer was put in `.sous/.env` by hand. A default in use shows as `Value: PROJ- (default)`.
The name may be bare, the full `namespace/recipe.name`, or an environment variable name that answers it,
such as the one `sous vars list` shows under `Answered by`; a name that answers variables of several recipes
lists them and asks which one, and `--accept-first` takes the first.

`sous vars ask [name]` asks the questions the definitions imply and stores the answers.

| Invocation | What it does |
|------------|--------------|
| `sous vars ask` | Asks only what is unanswered, or what no longer fits its definition |
| `sous vars ask <name>` | Asks everything the name covers; see the forms below |
| `sous vars ask --repo <name>` | Asks every variable one repository publishes |
| `sous vars ask --namespace <name>` | Asks every variable one namespace publishes |
| `sous vars ask --var <name>` | Asks one variable; repeat the flag for each one |
| `sous vars ask --all` | Asks every variable again, including the ones already answered |
| `sous vars ask --accept-first` | When the name matches several things, takes the first one listed |
| `sous vars ask --file <path>` | Reads definitions from a standalone definitions file |
| `sous vars ask --for-everyone` | Stores every answer of the run in `.sous/.env` (committed); a secret or machine-specific variable sent there needs a yes (`--yes`) |
| `sous vars ask --for-me` | Stores every answer of the run in the env override for this project on this machine |
| `sous vars ask --for-me-everywhere` | Stores every answer of the run in the env override for every project on this machine |
| `sous vars ask --for-this-checkout` | Stores every answer of the run in `.sous/.env.local` (gitignored, this checkout only). Only one of the four flags may be given |
| `sous vars ask --answer <name>=<value>` | Answers one question ahead of time; repeat it for each answer |
| `sous vars ask --answers-file <path>` | Reads answers from a YAML, JSON, JSONC or `.env` file of `name: value` pairs |
| `sous vars ask --dry-run` | Reports what would be asked and written, without writing anything; with no terminal, it lists the questions it would ask instead of failing |
| `sous vars ask --non-interactive` | Never asks; fails instead, naming the environment variable or flag that would answer each question |

`<name>` is a reference, resolved like any sous ref; anything larger than a variable asks all its questions:

```bash
sous vars ask taskFileRoot                      # one variable, by the name its recipe gave it
sous vars ask SOUS_VAR_TASK_FILE_ROOT           # the same one, by a name in use that answers it
sous vars ask workflow/task-files.taskFileRoot  # the same one, spelled out in full
sous vars ask task-files                        # every question one recipe asks
sous vars ask the-pantry                      # every question that repository's recipes ask
sous vars ask https://github.com/sous-io/the-pantry/tree/main/recipes/workflow/task-files
                                                # the same recipe, as a URL copied from the browser
```

A repository, namespace or recipe may be written in any form in
[Ref forms](repositories-file-formats.md#ref-forms), including a location: it is matched to the
trusted repository at it and settled through that repository's cached index, then narrowed to the
variables it covers. `--repo` and `--namespace` accept a location the same way.

Matching tries the exact spelling first, then ignores case; a name that still matches several things is a
question. An environment variable name resolves when a definition declares it or an env file sets it. `--repo`, `--namespace` and `--var` say which kind is meant, each narrowing what the one
before left, so `sous vars ask --namespace workflow apiUrl` asks about that namespace's `apiUrl` alone. When
a name matches several things, sous lists them and asks; `--accept-first` takes the first, and a run with no
terminal fails naming it.

?> Bare `sous vars` is shorthand for `vars list`, and `sous vars <name>` for `vars show <name>`, which prints
the same report; `sous var list`, `sous var show` and
`sous var ask` work too. A variable named `list`, `show` or `ask` collides with the subcommand, so reach it
the long way: `sous vars show ask`.

### Answering ahead of the questions

`--answer <name>=<value>` answers a question before it is asked and repeats as often as needed, and
`--answers-file <path>` reads the same pairs from a YAML, JSON, JSONC or `.env` file; an `--answer` wins over the same name in the
file. Pair either with `--dry-run` first, as in
`sous vars ask --var qaScratchDir --answer qaScratchDir=/var/tmp/qa-review --dry-run`. Both work the same way
on `sous subscription add`; see [Answer the questions](repositories-consuming.md#answer-the-questions).

Every supplied answer is checked before anything is written, so a value that does not fit fails the run
naming the constraint, and an unknown name fails naming every variable in play. An answer replacing a stored
one is written where that answer lives, and a value the shell supplies is never rewritten:

```text
  Answers stored:
      qaParallelAgents: 4 SOUS_VAR_QA_PARALLEL_AGENTS in .env
                        replaced the answer already there: 99
                        SOUS_VAR_QA_PARALLEL_AGENTS is set in your shell environment and answers
                          this variable first; unset it for the stored answer to take effect
```

## Answer without a terminal

Sous never hangs waiting on a prompt it cannot show; what counts as "no terminal" is listed under
[Run sous in CI, or from an agent](repositories-consuming.md#run-sous-in-ci-or-from-an-agent). In such a run,
an unanswered variable is settled without a question:

- one with a default that fits takes that default, whatever its `priority`, as a build does, and the run
  lists it under `Defaults used:`;
- an optional one with no default is left unanswered;
- a required one with no default fails the run.

A variable named on the command line, or covered by `--all`, needs an answer of its own, so its default does
not answer it. The failure names every environment variable that would satisfy each variable:

```text
  Error: 1 variable still needs an answer, and there is no terminal to ask on.

  Set one of the environment variables listed under each variable, or run
  'sous vars ask' from a terminal.

    qaTaskRoot (workflow/qa-variables): Where should the review notes be stored?
      SOUS_VAR_WORKFLOW_QA_VARIABLES_QA_TASK_ROOT (recipe scope)
      SOUS_VAR_WORKFLOW_QA_TASK_ROOT (namespace scope)
      SOUS_VAR_QA_TASK_ROOT (shared scope)
```

Set one of those names in your pipeline and the build proceeds. For an answer the whole team shares, and
nothing about it sensitive, committing it to `.sous/.env` is simpler: a fresh clone needs no pipeline setup.

## How a template reads an answer

A build lays the answers into the template scope itself. For every variable a subscribed recipe publishes,
the build walks the ladder above, takes the first value it finds, and adds it to the scope under the
variable's own name. So once `taskFileRoot` is answered, `{{ taskFileRoot }}` renders in the recipe's own
skills and in any template this project compiles, and `${taskFileRoot}` works in `_vars` and every other
config value. Nothing has to be mapped by hand.

The answers sit under your config, not over it. The scope a template renders with is assembled in this
order, each layer overriding the one before:

1. The auto-injected `sous*` variables.
2. The recipe answers, found through the ladder.
3. Your `_env` block.
4. Your `_vars` block.

So a project that already carries an answer in `_vars`, or maps one through `_env`, keeps rendering exactly
what it did; the answer in the env files is simply shadowed, and `sous vars list` still reports it.

When no rung answers, the definition's own `default` is what renders, because the description a publisher
writes promises what the default does. A required variable with no answer and no default renders as an
empty string, and the build says so before it compiles, naming each such variable, the recipe that asks for
it, and `sous vars ask` as the way to answer. The build still succeeds; an unanswered question is
something to tell you about, not a reason to refuse the rest of the project.

A variable declared only by recipes that are not built on this machine, because their subscription is
switched off, is neither asked by `sous vars ask` nor required by the build.

?> Two recipes may ask the same question. Their shared answer renders in both, and in your own templates.
When the recipe-scoped name gives one of them a different answer, that recipe's own files render its own
answer while everything else, your templates included, renders the first definition's; `sous vars show`
tells you which names are in play.

An answer is laid in exactly as it is stored: a path stays the string you typed, relative or absolute, and a
number stays text. A `path` answer, or default, that starts with `~` is the one change: a lone `~` or a leading
`~/` becomes your home directory, because the file tools agents use do not expand `~`, so `taskFileRoot=~/notes/tasks`
renders as `/home/you/notes/tasks` and one shared answer in `.sous/.env` works on every machine. A `boolean` is
the other exception: its answer is `true` or `false` whatever word stored it
(`yes`, `off`, `1`, `enabled`; see [Yes-or-no values](commands.md#yes-or-no-values)), and a template or a config condition sees a real boolean, so `{% if jiraEnabled %}` and
`$if: jiraEnabled` take the false branch for an answer, or a default, of `false`. `${jiraEnabled}` still gives
the text `false`. Compare a boolean with `true`, not with the text `"true"`. A template that needs an absolute path from a relative answer composes one under another
name in `_vars`, for instance `taskFileDir: "${projectRoot}/${taskFileRoot}"`. `projectRoot` is set by sous
(the directory holding `.sous/`); setting it in any `_vars` is an error.

The `_env` block is still the way to reach any environment variable no recipe asks about.

### Secrets stay out of scope dumps

A secret renders only where a template names it, as in `{{ apiToken }}`. The two tags that print the whole
scope leave secrets out: `{% showVars %}` prints `(hidden)` in place of the value, and
`{% exportScalarVarsJs %}` drops the variable, because runtime code importing the module would read a mask
as a real value. Both treat a variable as a secret when either holds:

- A recipe declares it `secret: true`.
- It very probably is one, by a thin check that needs no declaration: a name whose last words say so
  (`githubToken`, `OPENAI_API_KEY`, `dbPassword`, `clientSecret`) holding more than a number or a switch, or
  a value in a widely used token format (a GitHub or GitLab token, an AWS access key id, a private key block,
  a JSON Web Token, a URL carrying a password).

So `serviceApiKey: "abc123"` in `_vars` is hidden from a dump, while `maxTokens: "4096"` and
`requireToken: "true"` still show.

## Where to go next

- [Consuming recipes](repositories-consuming.md): subscribing, building, and what lands where
- [Authoring a repository](repositories-authoring.md): declaring the definitions this page resolves
- [Troubleshooting](repositories-troubleshooting.md): a question sous cannot ask, a pattern that runs out of time
- [Command reference](commands.md): every command and flag
