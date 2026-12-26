#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ $GITHUB_REPOSITORY == tusx/agent-task-coordinator && $GITHUB_REF == refs/heads/main &&
   $GITHUB_ACTOR == tusx && $GITHUB_TRIGGERING_ACTOR == tusx &&
   $GITHUB_EVENT_NAME == workflow_dispatch && $VERSION =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && $VERSION != 1.2.0 ]]
source_dir=$PWD
case ${FINALIZE_LATEST:-false} in
    true) [[ ${PUBLISH_REQUESTED:-false} == true ]] ;;
    false) : ;;
    *) exit 1 ;;
esac
cd "$1"
sha256sum -c bundle.sha256
sha256sum -c SHA256SUMS
repo="repos/$GITHUB_REPOSITORY"
tag=v$VERSION
[[ $(gh api "$repo/commits/main" --jq .sha) == "$GITHUB_SHA" &&
   $(gh api "$repo/commits/$tag" --jq .sha) == "$GITHUB_SHA" ]]
tags=$(gh api --paginate "$repo/releases?per_page=100" --jq '.[].tag_name')
if grep -Fxq "$tag" <<< "$tags"; then echo 'Existing release preserved' >&2; exit 1; fi
out=$PWD
(cd "$source_dir" && python3 -I packaging/release_notes.py prepare "$out")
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
for name in "${images[@]}"; do
    image="ghcr.io/tusx/atc-$name"
    skopeo copy --authfile "$auth/config" --digestfile "$auth/digest" \
        "docker-archive:$name.tar" "docker://$image:$tag"
    digest=$(cat "$auth/digest")
    [[ $digest =~ ^sha256:[a-f0-9]{64}$ ]]
    skopeo inspect --authfile "$auth/config" --raw "docker://$image:$tag" > "$auth/manifest"
    [[ $digest == "sha256:$(sha256sum < "$auth/manifest" | cut -d' ' -f1)" ]]
    cp "$auth/digest" "$name.digest"
done
python3 -I "$source_dir/packaging/release_notes.py" finish "$out"
if [[ ${FINALIZE_LATEST:-false} == true ]]; then
    # Match only the fresh draft from this run, even if a concurrent edit replaces it.
    printf '\n<!-- atc-publication %s/%s/%s -->\n' "$GITHUB_RUN_ID" "$GITHUB_RUN_ATTEMPT" "$GITHUB_SHA" >> notes
fi
gh release create "$tag" --repo "$GITHUB_REPOSITORY" --draft --verify-tag --title "ATC $tag" \
    --notes-file notes atc-device-linux-amd64 install-runner.sh SHA256SUMS
if [[ ${FINALIZE_LATEST:-false} == true ]]; then
    python3 -I "$source_dir/packaging/finalize.py"
fi
