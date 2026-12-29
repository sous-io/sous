# Providers

A **provider** is everything sous knows about one kind of repository host. It is the only place
a host-specific fact is allowed to live, so every command above it (add, subscribe, build,
release, submit) talks about repositories in the same terms whatever host they live on.

Sous ships three providers, `github`, `gitlab` and `local`, and a sous plugin can add another. This
page covers how a provider is chosen for a URL, what a URL becomes once a provider has taken it apart, how private repositories authenticate,
what each provider can do when you propose a change, and what adding another one involves.

## What a provider answers

Every provider answers the **read path**, which is deliberately small:

- recognize a repository URL as its own;
- take that URL apart into a host, an owner and a name;
- hand back one file of the repository at `HEAD`, which is how sous reads its `sous.repo.yaml` and the
  index it leads to ([How a project reads a repository](repositories-file-formats.md#how-a-project-reads-a-repository));
- list the repository's tags and fetch what a reader asks for at them, for a repository that publishes
  through its tags alone;
- fetch **one** recipe's subtree at one tag.

Nothing there clones a whole repository. A provider that can also carry a contribution answers
the **write path**: report whether its command line tool is installed and signed in, say whether
you may push to the repository itself, fork it onto your account, and open the proposal.

A provider may also answer the **proposals** path, which is what lets a submission follow a proposal
after it is opened: find the proposal a branch was pushed for, report where it stands, and replace its
title or body.

Each provider declares which of the three features, `fetch`, `submit` and `proposals`, it genuinely
answers, and sous consults that declaration rather than a provider's name. Asking for something outside a
provider's features is refused with a sentence naming it and what it cannot do, never a crash.

## How a URL is matched

When you name a repository, sous tries each provider in turn (`github`, then `gitlab`, then
`local`) and the first one that recognizes the URL handles it.

| Provider | Recognizes |
|---|---|
| `github` | any URL whose host is `github.com` |
| `gitlab` | any URL whose host is `gitlab.com`, or whose host begins with `gitlab.` |
| `local` | an absolute filesystem path, or the same path in `file:///...` form |

Three spellings of a hosted URL are all understood, because all three are what people paste:

```text
https://github.com/sous-io/the-pantry
git@github.com:sous-io/the-pantry.git
ssh://git@github.com/sous-io/the-pantry
```

A trailing slash and a trailing `.git` are dropped before anything else happens, and the scheme
and the host are lowercased. Everything between the host and the last segment is the owner, so
a GitLab group path of any depth (`group/subgroup/project`) is carried whole.

`local` is tried last and matches only a path, so it can never intercept a hosted URL. A path
you type relative (`../my-recipes`, `~/recipes`, `.`) is expanded and resolved against your
working directory before any provider sees it, and the absolute form is what gets stored; a
repository on this machine is machine-specific either way. In a config file that same relative path
is refused outright, because an entry is read from a file that several working directories may run
against; see
[A local repository named by a relative path](repositories-troubleshooting.md#a-local-repository-named-by-a-relative-path).

### Naming a provider explicitly

`sous repo add --provider <id>` (and the `provider:` key on a repository entry) names the
provider outright. That is what a self-hosted instance behind an unfamiliar host name needs:

```bash
sous repo add https://git.example.com/team/recipes --provider gitlab
```

A named provider is honored for any host nobody recognizes. It is refused only when a
**different** provider plainly owns the URL, because that is a contradiction rather than a hint:

```text
Error: The gitlab provider does not handle https://github.com/sous-io/the-pantry; that is a
  github URL, which the github provider handles.
  Drop '--provider' and let sous work it out, or name 'github'.
```

With no provider named and nothing recognizing the host, sous says so and points at the flag:

```text
Error: Sous does not recognize the host in the repository URL
  https://git.example.com/team/recipes.
  Sous ships these providers: github, gitlab, local. For a self-hosted instance, name the
    provider that host runs on the repository entry, as in 'sous repo add
    https://git.example.com/team/recipes --provider <provider>'.
```

`sous repo list` shows which provider each trusted repository resolved to:

```text
Repository  Provider  Origin    Linked      Recipes  URL
----------  --------  --------  ------  -----------  ---------------------------------------
qa-recipes  local     user      no                0  /home/me/Projects/qa-recipes
sous        github    built in  no      not fetched  https://github.com/sous-io/sous
the-pantry  github    built in  no      not fetched  https://github.com/sous-io/the-pantry
```

## Repository identity

Canonicalizing a URL produces the repository's **identity**, `<host>/<owner path>/<name>`,
lowercased and with any `.git` suffix gone:

```text
github.com/sous-io/the-pantry
gitlab.example.com/group/subgroup/project
localhost/home/me/projects/my-recipes
```

A local repository's identity uses the host `localhost` and the directory's parent path as its
owner, so a path on disk keys exactly the way a hosted repository does. Identity is then what
every machine-wide thing keys by:

| Keyed by identity | Looks like |
|---|---|
| the store entry | `~/.sous/cache/github.com/sous-io/the-pantry/<namespace>/<recipe>/<version>/` |
| the cached index | `~/.sous/cache/_indexes/github.com/sous-io/the-pantry.json` |
| the index sidecar | `~/.sous/cache/_indexes/github.com/sous-io/the-pantry.meta.json` |
| the tags of a repository that publishes through them | `~/.sous/cache/_tags/github.com/sous-io/the-pantry.git` and `.json` |
| the lockfile's `identity` field | `github.com/sous-io/the-pantry` |

A repository's **short name** (`the-pantry`) is something your project chose, and it keys
nothing shared: two projects may call one repository different things, and two may use one name
for different repositories. Keying by identity is what lets them share one cached copy without
colliding. See [The store on disk](repositories-file-formats.md#the-store-on-disk).

Canonicalizing also produces the two clone URLs sous hands to git, `https://<host>/<owner>/<name>.git`
and `git@<host>:<owner>/<name>.git`. A port in an HTTPS URL stays in the HTTPS URL and never reaches
the SSH one; an SSH port comes only from an SSH URL that names one (`ssh://git@<host>:2222/...`). For
the `local` provider the HTTPS slot carries the absolute directory, because that is what git is given
when a recipe is fetched.

?> A published manifest names a dependency in another repository by location, such as a locator
whose scheme is the provider's identifier: `github://sous-io/the-pantry/workflow/sat@^1.1`. A
first segment containing a dot is read as the host, so `gitlab://gitlab.example.com/group/project/-/ns/recipe`
addresses a self-hosted instance; without one, the provider's public host is assumed. Where a
repository path ends, and what a browser URL's path looks like, is each provider's own rule, so a URL
copied from either host's file view works too. `local://` is refused,
because a path on your disk is not a published location. Every form is in
[Ref forms](repositories-file-formats.md#ref-forms).

## Private repositories

Sous reads a repository in two very different ways, and they authenticate differently.

**What a repository publishes** (its `sous.repo.yaml`, then the index it leads to) is read by trying three
ways in order, so reading works with whatever access you have.
Neither `gh` nor `glab` is ever required to read a repository; they are needed only for
`sous repo contribute` and `sous repo submit`.

```text
Reading a file a repository publishes
  1. HTTP with a token     if a token is found (see below)
  2. HTTP with no token    public repositories
  3. git                   a shallow, sparse fetch of the one file, using your own git
                           credentials (SSH keys, credential helpers)
```

For GitLab, the HTTP requests use the API address, with the whole project path encoded, so a nested
group's `/` becomes `%2F`:

```text
https://raw.githubusercontent.com/<owner>/<name>/HEAD/sous.repo.yaml
https://<gitlab host>/api/v4/projects/<owner>%2F<name>/repository/files/sous.repo.yaml/raw?ref=HEAD
```

The first file read walks those ways in order. A way that reached the repository and found a file missing
(a `404`, or git's "does not exist") reads the rest of the files for that read, and the other places a
manifest may be are read together, so a repository whose manifest is in `.sous/` costs a few small extra
requests. A file is missing, which is an answer rather than a failure, when git (or, for a local
repository, its working tree) reached the repository and found no such file, or when a way answered `404`
and no other failed to connect or was refused (a `404` alone may also mean a private repository). Sous then
moves on to the next file, and the error, if any, is the one under
[How a project reads a repository](repositories-file-formats.md#how-a-project-reads-a-repository).

GitHub's raw host can answer with a copy it cached for up to five minutes. When sous must see the
current index (a `--latest` read, or a recipe missing from its cached copy, which is how a recipe
released moments ago looks), it reads GitHub's contents API without a token instead
(`https://api.github.com/repos/<owner>/<name>/contents/<path>`), and tries the raw host only
if nothing else answers. GitHub allows 60 such requests an hour from one address, so ordinary reads
never use it. GitLab's API always answers with the current file.

A token is looked for in these places, in this order, and a missing one is skipped:

1. the environment: `GITHUB_TOKEN` for GitHub, `GITLAB_TOKEN` for GitLab;
2. `git credential fill`, the credential git already stores for `https://<host>`;
3. the host's own command line tool, only when it is installed: `gh` for GitHub, and
   `glab config get token --host <host>` for GitLab.

A command's output counts as a token only when the command exits `0` and prints exactly one non-empty
line holding no whitespace.

When the host refuses a token (a `401` or `403`), sous sends the next place's token instead, and
passes over a token it was already refused (glab hands back `GITLAB_TOKEN` when that is set). When the
read then works some other way, sous warns once per command, naming where the refused token came from
and how to fix it:

```text
GITLAB_TOKEN holds a token gitlab.com refused (401: the token was refused), so sous read
gitlab.com/acme/private-recipes with HTTP with token, using the token from git credential fill.
Replace the token in GITLAB_TOKEN with one that can read the repository (export GITLAB_TOKEN=<a
token with read_repository>), or unset GITLAB_TOKEN.
```

Sous remembers, per repository, which way worked, in `$SOUS_HOME/cache/read-strategies.json`, and tries it
first for the next seven days, counted from when it became first. After that, the better-ranked ways are
tried first again, so a repository read through git while its token was broken goes back to HTTP once the
token works. `store.strategyMemorySeconds` sets the time (`604800`, seven days, by default; `0` always
tries the usual order first). After a failure sous forgets the remembered way and walks the whole list
again; a missing file is not a failure, so it keeps the way that found it missing. When every way fails, one error lists each attempt and why it failed, then names the fixes:

```text
Error: could not read gitlab.com/acme/private-recipes.
  HTTP with token      no token found (GITLAB_TOKEN unset; git has no stored credential for gitlab.com)
  HTTP without token   302 to sign-in page: the repository is private
  git                  Permission denied (publickey)
Fix one of these:
  export GITLAB_TOKEN=<a token with read_repository>
  set up git access to gitlab.com (an SSH key, or a credential helper)
```

The fixes depend on what the attempts said:

- Every attempt could not connect (DNS, a refused connection, a timeout): the only fix is to check
  that the machine can reach the host, or to set `HTTPS_PROXY`. No token is offered.
- git reached the repository and said the file is not there: the fix is to check the URL. No token is
  offered, since the repository is not private.
- A token was found and refused: the attempt and the fix name where it came from (`GITLAB_TOKEN`,
  `git credential fill`, `glab`) instead of asking you to set it.
- `gh` or `glab` is installed but printed no token: the fixes include `gh auth login` or
  `glab auth login` for the host.

When a build needs several recipes from a repository whose index cannot be read, the index is read
once, and the error is told once, naming every recipe it stopped.

The HTTP reads honor `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY` (or their lowercase spellings), as
git does.

A cached index is checked again once its freshness window lapses, by reading the manifest again and the
file the copy came from. GitHub answers that check with "not modified" through the file's `ETag`, which
sous sends only when it reads the same file the copy came from. GitLab sends no `ETag` for a file, so sous keeps the
`X-Gitlab-Content-Sha256` header GitLab sends instead, asks for that header alone with one `HEAD`
request, and downloads the index again only when the hash changed.

**A repository that publishes through its tags** (`index: tags`) is read with git too: `git ls-remote`
lists the tags, and fetches bring only the commits, trees and manifests a reader needs, as
[A repository that publishes through its tags](repositories-file-formats.md#a-repository-that-publishes-through-its-tags)
describes. These commands use the same credentials, clone URLs and token as a recipe's files, below.

**A recipe's files** come from git itself: a shallow, blobless, sparse clone at the version's
tag, fetching only the blobs inside that one recipe folder. That means git's own credentials
apply, exactly as they would for a manual clone: credential helpers, the SSH agent, proxies and
`insteadOf` rewrites are all inherited from your git configuration. Cloning a working copy with
`sous repo link` works the same way.

**The files a recipe copies** from elsewhere in its repository (its manifest's `copies`) come the same way,
in one more clone at the same tag: sparse to the folder each copy's `include` patterns start in (the whole
tree for a pattern such as `**/*.md`, which starts at the root and reaches below it), keeping only the files
the patterns match and no `exclude` pattern does, then checked against the hash the index records for them.
A local repository with no such tag has them copied from its working tree instead, taking only the files git
tracks.
Downloading copied files is an optional method of a repository host (`fetchCopiedFiles` on the
`repository-host` entity, beside `fetchRecipeTree`); the GitHub, GitLab and local hosts built into Sous have it. A
build reading a repository through a host plugin that lacks it builds the recipe without its copied files and
warns, naming the host (see
[A recipe built without its copied files](repositories-troubleshooting.md#a-recipe-built-without-its-copied-files)).

Sous adds one thing: the token it found for the index (from the environment or the host's command
line tool) is handed to the HTTPS clone, so a machine with only a token can build. The token travels
as an `Authorization` header set through git's environment for that one clone
(`GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_<n>` and `GIT_CONFIG_VALUE_<n>`, for
`http.https://<host>/.extraHeader`); it is never put in a URL, so git never prints it and never writes
it into the clone's `.git/config`. A token from `git credential fill` is not handed over, because git
sends that one itself. When the clone with the token fails, the same URL is tried once more without
it, so a refused token never stops credentials git already had.

The clone tries the HTTPS URL, then the SSH URL. The one that worked is remembered beside the read
strategy in `read-strategies.json` and tried first for the same seven days (`store.strategyMemorySeconds`),
so a repository only SSH can reach stops trying HTTPS for every recipe.

?> For a private repository, either git access (a credential helper or an SSH key) or a token covers
both the index and the recipe files.

## Proposing a change

[`sous repo submit`](repositories-authoring.md#contribute-to-someone-elses-repository) validates
your repository, then hands the host-specific mechanics to the provider that owns its `origin`
remote. Providers differ, and sous says so rather than pretending otherwise:

| Provider | Tool | Push permission | Forking | Proposal | Following it up |
|---|---|---|---|---|---|
| `github` | `gh` | read from GitHub, so a contributor without it is forked automatically | `gh repo fork`, with a `fork` remote added for you | pull request | `gh pr list`, `gh pr view` and `gh pr edit`, matching a fork's pull request by its owner |
| `gitlab` | `glab` | sous cannot tell, so it pushes to `origin` and says so | not done for you | merge request | `glab mr list`, `glab mr view` and `glab mr update`, matching a fork's merge request by its author |
| `local` | none | not applicable | not applicable | not applicable | not applicable |

**GitLab follows a merge request up as GitHub does a pull request.** It declares `proposals`, so a
submission finds the merge request already open for the branch and updates it instead of opening a
second, and `sous repo submit --status` reports its state, its pipeline and whether it can be merged.

**GitLab reports "cannot tell" rather than guessing.** Sous has no cheap, reliable way to ask
whether you may push, and a wrong guess would send you down a fork path this provider cannot
finish. So the submission announces that it could not tell and pushes to `origin` as it stands. If
that push is refused, the command stops at the push step and reports git's own error alongside
everything it had already done; forking the project and pushing there is then a manual route.

**A local repository never submits.** It declares `fetch` only, so `sous repo submit` stops before
anything is written and prints the repository's own contribution route instead:

```text
Error: The 'local' provider cannot propose a change on your behalf.
  This repository asks that changes be sent this way:
    https://github.com/sous-io/the-pantry/blob/main/CONTRIBUTING.md
```

That second line is the `contribute` field from the repository's `sous.repo.yaml`; sous prints it
whenever a provider cannot carry the proposal, so a contributor is never left without a route. A
manifest that sets none gets "This repository's manifest does not say where to send a change, so
send it the way its maintainers prefer." Set the field in your own repository for the same reason;
see [the repository manifest](repositories-file-formats.md#sousrepoyaml-the-repository-manifest).

## Self-hosted GitLab

A self-hosted instance needs no special configuration beyond being recognized. A host that
begins with `gitlab.` is matched automatically; any other host name is matched by naming the
provider once, on the repository entry:

```jsonc
{
  "repos": {
    "team-recipes": {
      "url": "https://git.example.com/platform/recipes",
      "provider": "gitlab"
    }
  }
}
```

That block goes at the top level of your primary config or of a `conf.d/` file of your own; sous
writes its own entries to the `conf.d/500-repos.jsonc` file it manages. Every key is listed under
[configuration keys](repositories-file-formats.md#configuration-keys).

Everything downstream then works normally: the index is read from that host's API address, a token
comes from the sources above, and the identity is `git.example.com/platform/recipes`. Group paths of
any depth are preserved, so `group/subgroup/project` stays one repository rather than being mistaken
for a namespace.

The GitLab plugin's `hosts` option names more hosts that are GitLab, so their URLs are recognized
without a `provider` on each entry. An entry matches a URL with or without a port, and may name the
HTTPS port and the sub-path GitLab is installed under:

```jsonc
{
  "plugins": {
    "options": {
      "@sous-io/sous-plugin-gitlab": { "hosts": ["git.example.com:8443/gitlab"] }
    }
  }
}
```

**A port.** For `https://git.example.com:8443/platform/recipes`, the port stays in the HTTPS clone
URL and the API address (`https://git.example.com:8443/api/v4/...`), and the SSH URL is
`git@git.example.com:platform/recipes.git`. An SSH URL with its own port,
`ssh://git@git.example.com:2222/platform/recipes`, keeps that port in the SSH URL alone; its HTTPS
address takes the port a `hosts` entry names, or none.

**A sub-path.** A URL alone cannot tell GitLab installed under `/gitlab` from a group named `gitlab`.
For a path with room for one, sous asks the server once where its API answers
(`https://<host>/api/v4/version`, then `https://<host>/gitlab/api/v4/version`, and so on), remembers
the answer for the host in `$SOUS_HOME/cache/gitlab-instances.json`, and says what it found:

```text
GitLab on git.example.com is installed under a sub-path
  Host           : git.example.com
  Installed under: /gitlab
  API address    : https://git.example.com/gitlab/api/v4
  SSH clone URL  : git@git.example.com:platform/recipes.git
  Remembered in  : /home/me/.sous/cache/gitlab-instances.json
```

The API address and the SSH URL then leave `/gitlab` out of the project path, and the HTTPS clone URL
keeps it. A sub-path named in a `hosts` entry (`git.example.com/gitlab`) is used as given, and the
server is never asked. The identity keeps the whole path either way:
`git.example.com/gitlab/platform/recipes`.

`sous repo submit` is the exception: it runs inside the repository checkout and never reads a
project's config, so it picks the provider from the `origin` remote URL alone. A host that does not
begin with `gitlab.` goes unrecognized there, and sous prints the repository's `contribute` pointer.

## The local provider

A repository on this machine is an ordinary directory holding a `sous.repo.yaml`, read through
the `local` provider:

```term
$ sous repo add ../my-recipes --name my-recipes --trust
// sous resolves the path, reads the index and records the absolute form
▶ Adding a repository:
    Repository: my-recipes
    Location  : /home/me/Projects/my-recipes
    Provider  : local
// the namespace and recipe rows are left out here
```

It exists for local development and for tests: authoring a repository, trying a recipe before
publishing it, or running a whole workflow with no network at all. Two details make it behave
like a host rather than like a shortcut.

- Each file sous reads (the manifest, then the index it leads to) is read from the **working tree** when
  it is there, so an index you are still writing is picked up without a commit, and from
  `git show HEAD:<path>` otherwise. A repository that publishes through its tags has them read through
  its `file://` URL, the way git reads any remote.
- A recipe's files come from a clone of the local repository at the version's **tag**, exactly as
  a hosted repository would be fetched, so a version really is the version its tag points at. A
  directory that is not a git repository, or one missing that tag, has no versions to honor, so
  its working tree is copied instead.

!> A local path is added, and therefore trusted, through the same ceremony as a hosted
repository, because its recipes still run on this machine. See [Trust](repositories.md#trust).

A path that is not a repository is explained as a path mistake rather than as a provider
failure, naming what you typed, what sous resolved it to, and what it expected to find:

```text
Error: There is no directory at './nope'.
  Sous read that as the path /home/me/Projects/my-project/nope, and nothing is there.
  A repository on this machine is a directory holding a 'sous.repo.yaml' file at its root.
  Check the path, or create one with 'sous repo init'.
```

For editing a repository you already subscribe to, reach for
[`sous repo link`](repositories-authoring.md#edit-a-repository-in-place) instead; it redirects
one repository's resolution at a working copy without changing what your project subscribes to.

## Adding a provider

A provider is a sous plugin. It holds everything specific to its host: recognizing and taking apart the
host's URLs, the ways it reads an index and where it finds a token, and, when it supports them, proposing
changes and the CI workflow `sous repo init` writes. Nothing else in sous knows a host's name. A plugin can
also add a way of reading to an existing provider, for example for a host with its own sign-in.

?> The exact interface a provider plugin implements is not published yet; it is settled as sous 1.0
lands.

## Where to go next

- [Repositories](repositories.md): the model, trust, and the lockfile
- [Consuming recipes](repositories-consuming.md): adding, subscribing and building
- [Authoring a repository](repositories-authoring.md): releasing and contributing
- [Repository file formats](repositories-file-formats.md): every manifest, index and lockfile
  schema
- [Troubleshooting](repositories-troubleshooting.md): what the errors mean and how to clear them
- [Command reference](commands.md): every command and flag
