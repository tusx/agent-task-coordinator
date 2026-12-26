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
- Optional automatic dependency merging defaults off. The owner must enable repository auto-merge and squash merging, then set the Actions variable ATC_DEPENDENCY_AUTOMERGE to true. Only a same-repository, verified Dependabot PR modifying existing manifests in a single allowed group qualifies. A separate workflow reads metadata from trusted main. It checks classic branch protection, selected head, clean mergeability and a successful check completed within 30 minutes. It requests a normal squash merge with that exact SHA, without approval or bypass. Any missing permission, ruleset without a readable classic rule, outstanding required review or stale check leaves the PR for a human. Disable the variable to suspend automatic merges. A merge never publishes a package or updates an installed host.
- For local validation use a fresh checkout with the Go version from device/go.mod, Node 22.23.4 or later in the 22 line, npm, Python 3, Bash, util-linux, rootless Podman and Skopeo. Run the commands below. The output directory must be new. CI also checks shell scripts with ShellCheck. Tests use disposable data and isolated containers.

~~~bash
bash packaging/build.sh "$(mktemp -d)/out"
~~~

## Manual release

Run **ATC package validation** manually with publication unchecked for build artifacts only. PRs never publish. The release job accepts only the repository owner running the reviewed main revision. Do not grant credentials or write permissions to PR builds.

1. Select the release step from the highest previous stable tag. ATC's own changes increment the major number, upstream updates increment the middle number and hotfixes or security repairs increment the patch. From v1.2.0 those yield v2.0.0, v1.3.0 and v1.2.1 respectively.
2. Review VERSION, coordinator/core.ts application version, coordinator/package.json and lock, device/main.go and change log together. Leave dataVersion alone unless a separate migration is approved. Merge through the normal owner process and create the matching immutable vX.Y.Z tag at main.
3. Only when ready to publish images, dispatch on main with publication enabled, the exact tag and step. The workflow checks tag ancestry and version, builds once, runs tests and verifies the worker and archives. It checks both destination tags before pushing versioned GHCR images. There is no floating latest tag. Allow packages write and contents write only for the owner publication job.
4. Verify both registry digests, download and verify the draft files and inspect the generated install command before publishing the GitHub release yourself. GHCR access and visibility are owner-managed. The image pushes precede draft creation and are not atomic. If one succeeds and the next fails, preserve the successful digest, investigate and use a fresh version. Never overwrite an existing package. The README stays pinned to the reviewed baseline until explicitly updated.
