#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ $GITHUB_REPOSITORY == tusx/agent-task-coordinator && $GITHUB_REF == refs/heads/main &&
   $GITHUB_ACTOR == tusx && $GITHUB_TRIGGERING_ACTOR == tusx &&
   $GITHUB_EVENT_NAME == workflow_dispatch && $VERSION =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && $VERSION != 1.2.0 ]]
cd "$1"
sha256sum -c bundle.sha256
sha256sum -c SHA256SUMS
repo="repos/$GITHUB_REPOSITORY"
tag=v$VERSION
[[ $(gh api "$repo/commits/main" --jq .sha) == "$GITHUB_SHA" &&
   $(gh api "$repo/commits/$tag" --jq .sha) == "$GITHUB_SHA" ]]
tags=$(gh api --paginate "$repo/releases?per_page=100" --jq '.[].tag_name')
if grep -Fxq "$tag" <<< "$tags"; then echo 'Existing release preserved' >&2; exit 1; fi
auth=$(mktemp -d)
trap 'rm -rf -- "$auth"' EXIT
printf '%s' "$GH_TOKEN" | skopeo login --authfile "$auth/config" --username "$GITHUB_ACTOR" --password-stdin ghcr.io
images=(coordinator vault)
for name in "${images[@]}"; do
    dest="docker://ghcr.io/tusx/atc-$name:$tag"
    if skopeo inspect --authfile "$auth/config" --raw "$dest" >/dev/null 2>"$auth/err"; then
        echo "Existing $name tag preserved" >&2; exit 1
    fi
    grep -Eiq 'manifest unknown|name unknown|manifest_unknown|name_unknown|status code: 404' "$auth/err" ||
        { echo 'Unable to verify unused package tag' >&2; exit 1; }
done
echo "ATC $tag · Linux amd64" > notes
for name in "${images[@]}"; do
    image="ghcr.io/tusx/atc-$name"
    skopeo copy --authfile "$auth/config" --digestfile "$auth/digest" \
        "docker-archive:$name.tar" "docker://$image:$tag"
    digest=$(cat "$auth/digest")
    [[ $digest =~ ^sha256:[a-f0-9]{64}$ ]]
    skopeo inspect --authfile "$auth/config" --raw "docker://$image:$tag" > "$auth/manifest"
    [[ $digest == "sha256:$(sha256sum < "$auth/manifest" | cut -d' ' -f1)" ]]
    printf '\n- %s@%s\n' "$image" "$digest" >> notes
done
installer=$(sha256sum < install-runner.sh | cut -d' ' -f1)
worker=$(sha256sum < atc-device-linux-amd64 | cut -d' ' -f1)
{
printf '\nUse matching coordinator and device versions. Read docs/RELEASES.md before installation.\n\n'
printf '%s\n' '~~~bash'
printf "(set -eu; d=\$(mktemp -d); trap 'rm -rf -- \"\$d\"' EXIT; cd \"\$d\"; curl -qfsSL --proto '=https' --proto-redir '=https' https://github.com/%s/releases/download/%s/install-runner.sh -o install-runner.sh; echo '%s  install-runner.sh' | sha256sum -c -; bash install-runner.sh --release %s %s)\n" \
    "$GITHUB_REPOSITORY" "$tag" "$installer" "$VERSION" "$worker"
printf '%s\n' '~~~'
} >> notes
gh release create "$tag" --repo "$GITHUB_REPOSITORY" --draft --verify-tag --title "ATC $tag" \
    --notes-file notes atc-device-linux-amd64 install-runner.sh SHA256SUMS
