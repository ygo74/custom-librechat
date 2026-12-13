# Contributing to Custom LibreChat

This guide describes how to maintain our Searchbot customizations while regularly
upgrading to official LibreChat releases. It applies to
[ygo74/custom-librechat](https://github.com/ygo74/custom-librechat), not to pull
requests submitted to the official LibreChat repository.

## Branch organization

| Branch | Purpose |
| --- | --- |
| `main` | Reserved for tracking `upstream/main`, without our customizations |
| `custom/stable` | Validated custom version used to build and deploy our instance |
| `feat/<name>` | A new feature or customization |
| `fix/<name>` | A bug fix |
| `upgrade/librechat-vX.Y.Z` | Integration of an official LibreChat release |

**Target `custom/stable` when creating pull requests for this instance.** The
upstream contribution guidance normally targets `dev`; our custom fork uses the
branch workflow described here. Continue following the repository's coding and
verification guidance in [AGENTS.md](AGENTS.md).

Upgrade from official release tags, rather than merging `upstream/dev`. Updating
`main` does not update `custom/stable` automatically.

Set `custom/stable` as the default branch in the GitHub repository settings so
new pull requests normally target it. Always verify the PR base before merging.

## Initial setup

### Create the permanent custom branch

This step has already been completed in our repository. These commands document
how the branch was created; do not repeat them if `custom/stable` already exists.

Our starting point is `feat/searchbot-v0.8.9`, based on the official `v0.8.9` tag
with our five customization commits.

```bash
cd /data/repos/LibreChat-v0.8.9
git status
git switch feat/searchbot-v0.8.9
git switch -c custom/stable
git push -u origin custom/stable
```

`git switch -c` creates a branch at the current commit and switches to it. The
original feature branch remains available.

### Working in a worktree

The directory `/data/repos/LibreChat-v0.8.9` is a Git worktree. Its directory name
does not determine its active branch: it can host `custom/stable`, a feature
branch, or an upgrade branch.

Branches are shared across worktrees, but a branch can be checked out in only one
worktree at a time. If Git reports that a branch is already used by another
worktree, work in that directory or switch that other worktree to a different
branch first.

Check the active branch and worktrees with:

```bash
git status --short --branch
git worktree list
```

### Configure remotes

```bash
git remote -v
```

Expected remotes:

- `origin`: `https://github.com/ygo74/custom-librechat.git`
- `upstream`: `https://github.com/danny-avila/LibreChat.git`

If `upstream` does not exist, add it:

```bash
git remote add upstream https://github.com/danny-avila/LibreChat.git
```

## Develop a customization

Start with a clean working tree and create a branch from the latest custom version:

```bash
cd /data/repos/LibreChat-v0.8.9
git status
git switch custom/stable
git pull --ff-only origin custom/stable
git switch -c feat/my-change
```

Make the changes and run the relevant tests and typechecks required by the
repository guidance. For startup, authentication, configuration, file, or
message-loading changes, also follow the Lighthouse verification guidance in
[e2e/lighthouse/README.md](e2e/lighthouse/README.md).

Build a local test image when the change affects the application or image:

```bash
mkdir -p /data/tmp
TMPDIR=/data/tmp bash utils/docker/acr.sh build test-my-change
```

The script uses Podman when available and builds the local files in the repository
containing the script, including uncommitted changes. The image tag does not
select a Git branch or release. `TMPDIR` only changes the temporary directory.

After validation, stage the intended files, commit, and push:

```bash
git add path/to/changed-file
git commit -m "Describe the change"
git push -u origin feat/my-change
```

Open a pull request targeting `custom/stable`. Describe the resulting behavior,
validation performed, and any checks that could not run. Merge after review and
validation.

## Upgrade to an official LibreChat release

The following example uses `v0.8.10`. Replace it with an actual published release
tag before running the commands.

### Fetch and review the release

```bash
git fetch upstream --tags
```

Read the official release notes and check for required configuration changes or
data migrations. Use a test environment and back up deployment data before any
upgrade that may modify it.

### Merge the release into an upgrade branch

```bash
git switch custom/stable
git pull --ff-only origin custom/stable
git switch -c upgrade/librechat-v0.8.10
git merge --no-ff v0.8.10
```

This merges the official release while preserving our customization history.
If conflicts occur, resolve them and complete the merge:

```bash
git add path/to/resolved-file
git merge --continue
```

### Validate the upgraded instance

Run the checks appropriate to the changes and build a test image:

```bash
TMPDIR=/data/tmp bash utils/docker/acr.sh build test-v0.8.10
```

Verify at least:

- Application startup and Keycloak SSO sign-in, sign-out, and token expiration.
- Terms acceptance persistence and behavior when the terms version changes.
- Themes, logos, form readability, and primary controls.
- Conversations, agents, and MCP servers.
- Mounted volumes and file permissions.

Push the upgrade branch:

```bash
git push -u origin upgrade/librechat-v0.8.10
```

Open a pull request targeting `custom/stable`.

**Merge upgrade pull requests using a merge commit, without squash or rebase.**
Preserving the official tag's ancestry makes subsequent release merges easier.

## Custom version naming

Use the same name for the custom Git tag and container image tag:

```text
v<LibreChat-version>-searchbot.<revision>
```

| Custom tag | Meaning |
| --- | --- |
| `v0.8.9-searchbot.1` | First custom release based on LibreChat `v0.8.9` |
| `v0.8.9-searchbot.2` | Second custom release on the same official base |
| `v0.8.10-searchbot.1` | First custom release after upgrading to LibreChat `v0.8.10` |

Rules:

- Start the revision at `1` for each new official LibreChat version.
- Increment it for every published custom release on that base.
- Use temporary `test-*` image tags during development.
- Reserve plain tags such as `v0.8.9` for official LibreChat releases.
- Never move a published Git tag or overwrite a release image with different content.

This is our custom release naming convention. The `searchbot` suffix identifies
our distribution; it does not mean the official LibreChat base is a prerelease.

## Publish a custom release to ACR

### Tag the validated commit

After the changes have been merged and validated:

```bash
git switch custom/stable
git pull --ff-only origin custom/stable
git status
```

Ensure the working tree is clean. Create and push an annotated tag, using the next
unused revision:

```bash
git tag -a v0.8.9-searchbot.1 \
  -m "Searchbot revision 1 based on LibreChat v0.8.9"
git push origin v0.8.9-searchbot.1
```

### Build the exact tagged version

```bash
git switch --detach v0.8.9-searchbot.1
TMPDIR=/data/tmp bash utils/docker/acr.sh build v0.8.9-searchbot.1
```

The build uses `Dockerfile.ubi9`, targets a single `linux/amd64` platform, and
creates this image locally:

```text
aksbootstrap.azurecr.io/searchbot/librechat:v0.8.9-searchbot.1
```

Building from a clean tagged checkout ties the image to the published source.
The script also records `BUILD_COMMIT`, `BUILD_BRANCH`, and `BUILD_DATE` in the
image. `BUILD_BRANCH` is empty when building from a detached tag; `BUILD_COMMIT`
still identifies the exact source commit.

### Push the validated image

After testing the local image, sign in to Azure and ACR, then push:

```bash
az login
bash utils/docker/acr.sh login
podman push \
  aksbootstrap.azurecr.io/searchbot/librechat:v0.8.9-searchbot.1
```

Your Azure identity needs permission to push to the target ACR repository.

The `login` action obtains an ACR token through Azure CLI and passes it to Podman;
Docker is not required. The `build` action only builds locally. The `publish`
action rebuilds and pushes; use `podman push` to publish the exact image already
built and tested.

Return to the working branch:

```bash
git switch custom/stable
```

Update the deployment to use the explicit release image tag. Keep the previous
image reference and account for data migration compatibility when planning a
rollback.

## Maintain `main` separately

Synchronizing `main` is optional for our release workflow: official tags can be
fetched and merged without updating it.

If `main` contains no custom commits and can be fast-forwarded:

```bash
git fetch upstream
git switch main
git merge --ff-only upstream/main
git push origin main
git switch custom/stable
```

If the fast-forward fails, inspect the divergence before changing history. Do not
reset or force-push automatically.

Do not merge `custom/stable` into `main` if `main` is intended to remain an
upstream mirror. Do not merge `main` into `custom/stable` to upgrade: use the
selected official release tag through an `upgrade/...` branch.

## GitHub Actions and Azure OIDC

Manual Podman builds and pushes require no change to `utils/docker/acr.sh` when
switching to `custom/stable`.

If the GitHub Actions publication workflow runs from `custom/stable`, configure
an Azure federated credential with this subject:

```text
repo:ygo74/custom-librechat:ref:refs/heads/custom/stable
```

Use issuer `https://token.actions.githubusercontent.com` and audience
`api://AzureADTokenExchange`. Configure the repository variables
`AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, and `AZURE_SUBSCRIPTION_ID`, and grant the
identity the required ACR push permissions.

The workflow must be present on the repository's default branch to be available
through `workflow_dispatch`. A workflow running from a Git tag or a GitHub
environment needs the corresponding federated subject instead of the branch
subject above.

See [the Searchbot build guide](branding/searchbot/README.md) for image build,
Satellite repository, registry, and deployment configuration details.
