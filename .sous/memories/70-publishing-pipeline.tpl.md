Every merge to `main` publishes, through `.github/workflows/publish.yml`: it reads the version,
publishes to npm through trusted publishing, then publishes the matching core recipe from this
repository with `sous repo release --ci --push`, which pushes the tag `core/sous-skills@<version>`.
Read the workflow for how the version is chosen. Never write `[skip ci]` or `chore: release` into an
ordinary commit to `main`: the release job treats those as its own commit and the merge would not
release. Renaming `publish.yml` breaks npm's trusted publishing until the npm setting is changed by
hand.

This repository is the built-in recipe repository `sous` (`.sous/sous.repo.yaml`, tags only); it
publishes only `core/sous-skills`, from `.sous/recipes/core/sous-skills/`, which its own build uses
live. That recipe must have exactly the package's version; `pnpm version:sync` puts them back in step
after a version is set by hand. The package carries a copy at `recipes/core/sous-skills/`, copied in
at pack time (`packages/sous/scripts/pack-files.mjs`).

Before merging, check for a release still running (`gh run list -R sous-io/sous --workflow
publish.yml --limit 3`) and wait for it: its version job pushes a release commit to `main`, and a
merge that lands meanwhile makes that push fail. The general rule for coordinating with other
sessions is in the "Outward Actions" memory.
