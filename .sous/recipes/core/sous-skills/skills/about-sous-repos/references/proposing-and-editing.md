# Proposing and Editing a Change

Three commands work on a repository from a project: `sous repo link` points the project at a
working copy, `sous repo unlink` goes back to the published versions, and `sous repo contribute`
chains link, submit and unlink. `sous repo submit` proposes the change, from the repository's own
checkout or from a project that links it.

## Contributing From a Project

`sous repo contribute <ref>` is the default way to change a recipe a project uses. `<ref>` (or
`--ref`) names a repository the project trusts, or a namespace or recipe one publishes, in which
case the repository that publishes it is used; when the ref matches several, a terminal asks which,
and `--accept-first` takes the first one listed.

Starting runs `sous repo link <repo> --latest` on a new branch, named
`sous/edit-<date>-<time>` by default (`--generate-branch` says so explicitly). `--create-branch
<name>` names the new branch, `--from <branch>` starts it from a branch other than the default
one, and `--branch <name>` works on an existing branch instead. `--latest` makes that branch match
upstream's first, listing any local work it would discard and asking (`--yes` answers). `--global`
uses the machine-wide link and its shared checkout rather than this project's.

Finishing (`--finish`) looks for work no proposal carries yet (uncommitted changes, commits the
default branch lacks, commits not pushed), asks "Submit it before finishing?", runs
`sous repo submit` when the answer is yes, then runs `sous repo unlink <repo> --update`. The
flags that only apply when finishing:

- `--submit` submits without asking; `--no-submit` finishes without submitting, leaving the work in
  the checkout.
- `--title`, `--body`, `--draft` and `--commit` pass to `sous repo submit`.
- `--remove` deletes the checkout when unlinking, if sous cloned it.

`--dry-run` prints each step as the command it would run, and runs none. A failed step says which
steps had completed.

Without a terminal (an agent's shell, CI), pass `--yes` with `--finish`: it answers both "Submit it
before finishing?" and the pin update's "Update the lockfile?". `--submit` alone answers only the
first, so the contribution stops after the proposal is open, leaving the pins where they were.

```bash
sous repo contribute review/checklist
# edit the recipe in the linked checkout, raise its version, run sous build to see it
sous repo contribute review/checklist --finish --commit --yes \
  --title "Fix a typo in the checklist" --body "Corrects 'recieve' in the review skill."
```

## Linking a Working Copy

`sous repo link <repo>`, run in a project, points that project at a working copy of the
repository, so an edit shows in the project's next build with no release. A linked repository's
recipes are read with no version, lockfile or hash check. A linked recipe's `copies` are read from
the same working copy, taking only the files git tracks, so an edit to a copied doc shows in the
next build too (a new file shows once `git add` tracks it).

- `sous repo link <name-or-url>` clones the repository into `.sous/repos/<owner>/<name>` and links
  the clone; `--global` links it for every project on this machine instead, sharing one checkout
  under the machine-wide sous directory.
- `sous repo link <path>` (or `--path`) links the checkout already at that path, where it is.
- `sous repo link <name-or-url> <path>` links the checkout at that path to that repository, and
  clones nothing.

Naming a URL or a checkout the project does not trust yet runs the trust question of
`sous repo add` first; `--yes` (also `--trust`) answers it.

A link never changes a checkout on its own: every change is a flag, carried out by git.

- `--branch <name>` switches to an existing branch, fetching it from upstream first.
- `--create-branch <name>` creates a new branch from upstream's default branch and switches to it;
  `--generate-branch` does the same with the name `sous/edit-<date>-<time>`.
- `--from <branch>` starts the new branch from that branch instead; it needs `--create-branch` or
  `--generate-branch`.
- `--latest` makes the branch being worked from match upstream's, after listing any local work that
  would be discarded and asking once (`--yes` answers).

Only one of `--branch`, `--create-branch` and `--generate-branch` may be given. Changing the branch
of a `--global` checkout changes what every project linking it builds from, and the command warns
so. `--dry-run` prints what would change without cloning or writing anything.

## Unlinking

`sous repo unlink <repo>` drops the link and goes back to the pinned versions, then rebuilds
(`--no-build` skips the build). Without `--update`, it reports which pins have newer versions their
ranges allow and this sous can use, changing none.

- `--update` also moves the repository's pins to the newest versions their ranges allow and this
  sous can use, as `sous update` would; `--answer <name>=<value>` and `--answers-file <file>` answer the questions a
  new version asks, and `--yes` answers "Update the lockfile?".
- `--remove` deletes the checkout too, but only one sous cloned, inside the folder sous clones
  into. When the checkout holds work that exists nowhere else (uncommitted changes, unpushed
  commits, stashes), it lists the work and asks first; `--yes` answers.
- `--global` removes the machine-wide link rather than this project's.
- `--dry-run` prints what would change without writing anything.

## Submitting a Proposal

`sous repo submit` proposes a change to a repository's maintainers and follows the proposal through
its life. It needs the host's command line tool signed in (`gh` for GitHub, `glab` for GitLab).

It runs in the repository's checkout, or from a project that links it (`sous repo submit <repo>`;
with no argument, the one linked repository, or a choice between several, which `--accept-first`
settles by taking the first). For the branch checked out, or the one `--branch` names:

- no proposal yet: it opens one;
- an open proposal: it pushes what is new, replacing the title or description when new ones are
  given;
- a merged proposal: a merged branch takes no more changes, so it continues on a new branch, asking
  for its name (`--next-branch <name>` names it; `--yes` takes a generated name);
- a proposal closed without merging: it opens a fresh one.

`--status` only reports where the branch's proposal stands. Run on the default branch, it first
creates a branch named `sous/submit-<date>-<time>`; `--branch` names another. `--draft` opens a new
proposal as a draft. `--dry-run` checks everything and prints the plan without writing or sending
anything.

Before sending anything it checks that everything is committed (`--commit` commits it, after
listing the changes and asking once; `--yes` answers), validates the repository, and confirms the
change leaves the published data alone: an index file may not be edited; for embedded data only the
`published:` block is compared, so the rest of `sous.repo.yaml` may change (to list a new recipe);
with `index: tags` there is nothing to check. It pushes through a fork on the contributor's own
account when the contributor cannot push to the repository, and NEVER forces a push. The title and
the description come from the user (`--title` and `--body`, or asked; both are required for a new
proposal); sous never borrows a commit message, and adds a changelog it builds by comparing the
manifests with the default branch. When the host cannot open a proposal for the contributor, it
prints the repo manifest's `contribute` text instead.

## Recipes That Take No Proposals

Either manifest can carry a `submissions` block, for recipes whose files are copied in from
somewhere else; a recipe's own block wins over the repository's:

```yaml
submissions:
  allowed: false
  instead: Propose changes in harbor-labs/tooling, under recipes/review/.
```

`submit` warns, prints the `instead` text and asks "Propose the change anyway?" (`--yes` answers);
`release --check` fails such a pull request. The release itself is never restricted.

A file a recipe's `copies` take from elsewhere in the repository belongs to every recipe that copies
it. A change to it alone is a change to each of those recipes: each needs its version raised (the
changelog `submit` builds lists any that were not), and a recipe that takes no proposals refuses
it as it refuses a change to its own folder.
