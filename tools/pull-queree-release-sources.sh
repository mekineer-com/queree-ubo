#!/usr/bin/env bash

set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
LOCK="$ROOT/tools/queree-release-sources.lock"
DES="$ROOT/dist/build/queree-release-sources"

. "$LOCK"

checkout_commit() {
    repository=$1
    commit=$2
    destination=$3
    if [ -d "$destination/.git" ]; then
        actual=$(git -C "$destination" rev-parse HEAD)
        [ "$actual" = "$commit" ] || {
            echo "Wrong cached revision in $destination" >&2
            exit 1
        }
        [ -z "$(git -C "$destination" status --porcelain --untracked-files=all --ignored)" ] || {
            echo "Modified source cache: $destination; preserve changes and use a clean checkout" >&2
            exit 1
        }
        return
    fi
    [ ! -e "$destination" ] || {
        echo "Refusing non-Git source cache: $destination" >&2
        exit 1
    }
    git init -q "$destination"
    git -C "$destination" remote add origin "$repository"
    git -C "$destination" fetch -q --depth 1 origin "$commit"
    git -C "$destination" checkout -q --detach FETCH_HEAD
}

mkdir -p "$DES"
checkout_commit \
    "$OPENTECHALYZER_REPOSITORY" "$OPENTECHALYZER_COMMIT" \
    "$DES/opentechalyzer"
checkout_commit \
    "$WEBAPPANALYZER_REPOSITORY" "$WEBAPPANALYZER_COMMIT" \
    "$DES/webappanalyzer"

echo "Pinned release sources are ready in $DES"
