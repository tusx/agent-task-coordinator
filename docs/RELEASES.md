# ATC packages and maintenance

The public baseline is v1.2.0. Keep the device and coordinator on exactly the same version. Use the existing [source setup](OPERATIONS.md) for other architectures, existing source installs, or a coordinator with the host browser and vault integration.

## Worker

Use a dedicated Linux amd64 account. The README pins both the installer revision and its SHA-256. The script pins the v1.2.0 binary. No Go installation, system service, root login or package manager is required. Run the verified script in an interactive terminal. The dry run prints the unit without downloading a binary, pairing or contacting systemd.

~~~bash
bash scripts/install-runner.sh --dry-run
~~~

The first install pairs locally and enables atc-device.service in the user manager. It leaves lingering and all provider credentials unchanged. Check the unit and the device identity in ATC. Only approve the intended profile and version. Codex, Claude and other third-party CLIs and their sign-ins are separate operator choices. Install the chosen CLI in a directory on the service PATH. For a different PATH use a private mode 0600 ~/.config/atc/device.env before installation. Never paste secrets into commands or GitHub logs.

~~~bash
systemctl --user is-active atc-device.service
~/.local/bin/atc-device version
~/.local/bin/atc-device fetch
~~~

The final command interactively reviews profiles. Enter a fresh authenticator code only when requested locally. If initial activation was interrupted, verify pairing and service state first. Re-running the installer leaves a managed unit alone. If setup stopped before unit creation, rerun the identical command to resume. A saved config is never paired again. An unmanaged unit, binary, config tree, unsafe link or drop-in requires review. Do not remove a device identity to force setup.

## Maintenance and rollback

Pause new assignments and verify no pending, running or resumable work would be interrupted. Back up the server, configuration and encryption key using the operator procedure. Keep previous images by digest, installer and matching worker release. Check data format compatibility before a downgrade. Preserve all newer records and revocations. Never attach two active servers to the same data.

For an idle package-managed worker, disable and stop the unit yourself only during the maintenance window. From the reviewed checkout use the desired release number without the v prefix and its published binary SHA-256. Verify those values independently.

~~~bash
systemctl --user disable --now atc-device.service
bash scripts/install-runner.sh --upgrade "$VERSION" "$DEVICE_SHA256"
~/.local/bin/atc-device version
~~~

If the new dependency is bad, select the previous checksum-verified binary while still disabled and inactive.

~~~bash
bash scripts/install-runner.sh --rollback
~~~

Both operations leave the service stopped and retain pairing, profiles and journal. Confirm the matching server and data compatibility, then run the following and verify the original device and loaded profiles in ATC.

~~~bash
systemctl --user enable --now atc-device.service
systemctl --user is-active atc-device.service
~~~

For a bad server image, stop the new instance only when idle. Keep its volumes intact. Recreate the container using the previous reviewed digest, original mounts and security options if compatible. Otherwise keep the service offline for a reviewed recovery. Revert bad dependency changes through a tested PR and ship a new version. Never move an existing release tag.

## Coordinator only

Use this example only after the owner publishes the image and you can read its GHCR package. Copy the exact coordinator digest reference from the reviewed release into ATC_IMAGE. No v1.2.0 image is promised. Run with rootless Podman in a fresh account. Use new dedicated named volumes. The U mount option changes ownership and must never be applied to a home or existing user directory.

~~~bash
(
  set -eu
  [[ $ATC_IMAGE =~ ^ghcr.io/tusx/atc-coordinator@sha256:[a-f0-9]{64}$ ]]
  podman pull "$ATC_IMAGE"
  podman volume create atc-new-data
  podman volume create atc-new-backups
  podman run -d --name atc-new --read-only --cap-drop=all --security-opt no-new-privileges \
    --userns keep-id --user "$(id -u):$(id -g)" --tmpfs /tmp:rw,nosuid,nodev,noexec,mode=1777 \
    -v atc-new-data:/data:U -v atc-new-backups:/backups:U -p 127.0.0.1:8787:8787 "$ATC_IMAGE"
)
curl -fsS http://127.0.0.1:8787/health
podman exec -it atc-new node --experimental-strip-types issue.ts
~~~

Keep the single-use code local. Set up your trusted HTTPS origin before enrolling remote users. The coordinator image excludes the browser, Xvfb and vault. The separate atc-vault image requires private socket and data mounts and no network. Refer to scripts/setup-tools.sh for the host setup and isolation model.

## Owner controls

- Weekly Dependabot PRs cover the two pinned base images, npm locks, Go modules, vault Python dependencies and Actions. Review upstream majors and CLI compatibility manually. To pause version PRs set the relevant open-pull-requests-limit to zero through a reviewed change. Security updates have separate repository controls.
- Require **ATC package checks** from GitHub Actions under **ATC package validation** for main. Require branches to be current, apply rules to admins, require code-owner reviews and dismiss stale approvals. CODEOWNERS covers workflows, installation, release tooling, unit files, image recipes and tests. Keep owner review for these files.
- Optional automatic dependency merging defaults off. Configure repository auto-merge and squash merging, then set the Actions variable ATC_DEPENDENCY_AUTOMERGE to true. Only a same-repository, verified Dependabot PR modifying existing manifests in a single allowed group qualifies. A separate workflow reads metadata from trusted main. It requires protected main at the trusted workflow revision and [active branch rules](https://docs.github.com/en/rest/repos/rules#get-rules-for-a-branch) covering code-owner review, stale approval dismissal and strict checks with ATC package checks from GitHub Actions (integration 15368). Keep bypass actors empty. Classic protection alone cannot satisfy this rules check. It verifies the selected head, clean mergeability and a successful check completed within 30 minutes. It requests a normal squash merge with that exact SHA, without approval or bypass. An explicit false repository auto-merge setting blocks the request. When GitHub hides that field from Actions, the opt-in variable and server-enforced protections govern the normal merge. Missing rules, a failed API request, an outstanding required review or a stale check leave the PR for a human. Disable the variable to suspend automatic merges. A merge never publishes a package or updates an installed host.
- For local validation use a fresh checkout with the Go version from device/go.mod, Node 22.23.4 or later in the 22 line, npm, Python 3, Bash, util-linux, rootless Podman and Skopeo. Run the commands below. The output directory must be new. CI also checks shell scripts with ShellCheck. Tests use disposable data and isolated containers.

~~~bash
bash packaging/build.sh "$(mktemp -d)/out"
~~~

## Editing release notes

[The Markdown template](../.github/RELEASE_TEMPLATE.md) is the shared layout for the owner workflow and manual releases. Edit its headings, wording and order in a reviewed PR. Keep every field in double braces. The workflow checks for missing or unknown fields before uploading either image. [GitHub’s category rules](../.github/release.yml) group PRs by label, with a final group for unmatched changes. Use the labels already listed there when reviewing PRs.

### Workflow draft

In **Actions → ATC package validation → Run workflow**, choose **main**. Leave publication unchecked for build artifacts alone. Only use the publication option when both image pushes are approved. Leave finalize_latest off for an editable draft. Follow the version and tag checks in [Manual release](#manual-release).

The optional **summary** input accepts Markdown about the problem addressed, who should upgrade, and any compatibility impact. When empty, the generator looks for an exact `## X.Y.Z` or `## vX.Y.Z` heading in CHANGELOG.md, then falls back to recent commit titles. It adds change counts and affected areas. Review the highlights before publishing, especially if the fallback was used.

The workflow verifies the preceding stable tag from the version check against a published, non-prerelease GitHub release. It requests [categorized PR notes](https://docs.github.com/en/repositories/releasing-projects-on-github/automatically-generated-release-notes) for those two tags. It also lists up to 25 first-parent non-merge commits, omitting conventional squash subjects when the corresponding PR link is already present. Check the full comparison for rebases, unusual merge styles and longer histories. If the prior release, generation or layout check fails, fix the cause before trying again. The registry pushes still precede draft creation.

Open **Releases**, edit the draft and check the source, test run, package digests, download names and worker command. Add any manual test results, limitations, breaking changes or migrations. The owner decides when to publish.

### Manual GitHub draft

1. Open **Releases → Draft a new release**. Select the reviewed tag and explicitly choose the preceding published stable version under **Previous tag**.
2. Choose **Generate release notes**. Copy the generated categories before replacing the description with the raw Markdown from the template. GitHub uses release.yml for grouping. The Markdown layout must be pasted manually in this flow.
3. Replace `{{changes}}` with the generated categories. Fill in the summary and compare both tags to identify direct commits for `{{direct}}`. Confirm the tag, numeric version without the v, previous tag, repository URL and full source SHA.
4. Record the checks actually run, their links and known gaps. Copy the verified registry digests including `sha256:` and the two file hashes without that prefix. Attach the matching worker, installer and SHA256SUMS. Omit unavailable packages, instructions and claims for source-only releases.
5. Preview the Markdown. Remove unused placeholders and editorial comments. Save a draft for review. If the workflow already made a draft, edit that draft instead of creating a second release.

## Managing automatic dependency merges

These controls apply only to **ATC dependency merge**. Keep **ATC package validation** enabled so the required check remains available. Dependabot suggestions are configured separately.

- **Pause new merges.** Under **Settings → Secrets and variables → Actions → Variables**, set `ATC_DEPENDENCY_AUTOMERGE` to `false` or delete that variable. Also check queued and running jobs.
- **Disable the workflow.** Open **Actions → ATC dependency merge**, then **… → Disable workflow**. This keeps the YAML for later use. [GitHub workflow controls](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/disable-and-enable-workflows)
- **Cancel a run.** Open each queued or running entry and choose **Cancel workflow**. Check the PR afterward. Cancellation cannot reverse a merge GitHub already accepted. [Cancel a workflow run](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/cancel-a-workflow-run)
- **Re-enable.** Verify the branch protections in [Owner controls](#owner-controls), open the disabled workflow and choose **Enable workflow**. Set the variable to `true` only when ready. Require fresh checks on the current PR head.
- **Delete a run record.** From the runs list choose **… → Delete workflow run** for an eligible completed entry. Preserve any needed evidence first. This removes run history and leaves the automation in place. [Delete a workflow run](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/delete-a-workflow-run)
- **Remove the automation permanently.** Pause, cancel and disable first. Remove only `.github/workflows/dependency-merge.yml` through an owner-reviewed PR to main and remove the opt-in variable. To restore it later, revert that removal through review and recheck the controls above.

## Optional automatic Latest release

Use **Actions → ATC package validation → Run workflow** on the reviewed **main** commit. Follow the tag and version steps under [Manual release](#manual-release). The owner must start the run and any rerun. Both publishing options default to off.

| Publish images (`publish`) | Finalize (`finalize_latest`) | Result |
| --- | --- | --- |
| Off | Off | Build and validate only |
| On | Off | Push both versioned images and create an editable GitHub draft |
| On | On | Push images, create a fresh draft, then publish and verify a full Latest release |
| Off | On | Reject the request before publication |

Only select both options after approving the release text and artifacts for public distribution. Supply final highlights in the summary field or matching changelog entry. There is no editing pause in automatic mode. Ordinary dependency PRs, merges and tag pushes cannot start publication. Existing drafts, prereleases and previews are never selected for promotion.

### What the check verifies

1. The existing package checks and version rules must pass. The same serialized publication job uses its existing workflow token. Both GHCR images must allow anonymous pulls by digest, and both version tags must match the verified manifests. Package visibility never changes automatically.
2. The new draft must match this run, release tag, description, three asset sizes and SHA-256 digests. The main tip and tag must still identify the tested commit. GitHub Latest and all other published full versions must be older by numeric version. An unrecognized full version blocks automatic promotion.
3. The workflow publishes that exact draft as a full release with Latest disabled. GitHub draft downloads are private. It downloads the worker, installer and SHA256SUMS anonymously over HTTPS and compares all three with the checked artifacts.
4. It checks the main tip, tag, release identity, assets and version ordering again, then requests Latest for that release ID. Both authenticated and public [Latest](https://api.github.com/repos/tusx/agent-task-coordinator/releases/latest) responses must identify that tag and ID as a published full release. The repository sidebar can take time to refresh. This setting applies to GitHub Releases only. GHCR keeps version tags and digests.

### Recovery

Keep manual releases and tag edits outside the automatic run. The GitHub API handles publication and [Latest selection](https://docs.github.com/en/rest/releases/releases#update-a-release) as separate writes. The checks narrow the race window but cannot lock concurrent owner edits.

- If the anonymous image check fails, inspect the draft and GHCR access. The images may already have been pushed.
- If file verification fails after publication, the full release may be public without Latest. Check the existing files, registry references, digests and previous Latest. Do not retry publication over existing tags.
- If a write times out or the final read-back fails, inspect the public Latest endpoint and Releases page first. The change may already have succeeded. The workflow does not automatically undo a newer selection, delete files or retry writes.
- For manual recovery, verify the same files and image digests independently, compare against every newer full release, then edit the intended release and select **Set as latest release** only if it is still the newest eligible version. Verify the public endpoint afterward. For bad artifacts, preserve the evidence and ship a corrected version.


## Manual release

Run **ATC package validation** manually with publication unchecked for build artifacts only. PRs never publish. The release job accepts only the repository owner running the reviewed main revision. Do not grant credentials or write permissions to PR builds.

1. Select the release step from the highest previous stable tag. ATC's own changes increment the major number, upstream updates increment the middle number and hotfixes or security repairs increment the patch. From v1.2.0 those yield v2.0.0, v1.3.0 and v1.2.1 respectively.
2. Review VERSION, coordinator/core.ts application version, coordinator/package.json and lock, device/main.go and change log together. Leave dataVersion alone unless a separate migration is approved. Merge through the normal owner process and create the matching immutable vX.Y.Z tag at main.
3. Only when ready to publish images, dispatch on main with publication enabled and automatic finalization off, the exact tag and step. The workflow checks tag ancestry and version, builds once, runs tests and verifies the worker and archives. It checks both destination tags before pushing versioned GHCR images. There is no floating latest tag. Allow packages write and contents write only for the owner publication job.
4. Verify both registry digests, download and verify the draft files and inspect the generated install command before publishing the GitHub release yourself. For a new highest full version, select **Set as latest release** and verify the public Latest endpoint. GHCR access and visibility are owner-managed. The image pushes precede draft creation and are not atomic. If one succeeds and the next fails, preserve the successful digest, investigate and use a fresh version. Never overwrite an existing package. The README stays pinned to the reviewed baseline until explicitly updated.
