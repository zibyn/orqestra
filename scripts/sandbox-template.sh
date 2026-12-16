#!/usr/bin/env bash
# Builds sandbox/Dockerfile as a new version of an Orrery Template, waits for it, and prints the Template's name
# for /console/sandbox. Needs curl and jq.
#   ORRERY_URL=https://orrery.example.com ORRERY_TOKEN=orr_... scripts/sandbox-template.sh
# TEMPLATE (default orqestra) names the Template, created if missing; BASE (default ubuntu-24.04) is the platform Template to build on.
set -euo pipefail
: "${ORRERY_URL:?the Orrery address, without /api/v1}" "${ORRERY_TOKEN:?an Orrery API Token with user scope}"
TEMPLATE="${TEMPLATE:-orqestra}"
BASE="${BASE:-ubuntu-24.04}"
DOCKERFILE="$(dirname "$0")/../sandbox/Dockerfile"

api() {
	local out
	out=$(curl -sS --fail-with-body -H "Authorization: Bearer $ORRERY_TOKEN" -H 'Content-Type: application/json' "$@") ||
		{ printf '%s\n' "$out" >&2; return 1; }
	printf '%s\n' "$out"
}

id="" cursor=""
while :; do
	page=$(api -G "$ORRERY_URL/api/v1/templates" --data limit=200 ${cursor:+--data-urlencode "cursor=$cursor"})
	id=$(jq -r --arg n "$TEMPLATE" 'first(.items[] | select(.owner_id != null and .name == $n) | .id) // empty' <<<"$page")
	cursor=$(jq -r '.next_cursor // empty' <<<"$page")
	if [ -n "$id" ] || [ -z "$cursor" ]; then break; fi
done
if [ -z "$id" ]; then
	id=$(jq -n --arg n "$TEMPLATE" '{name: $n}' | api -X POST "$ORRERY_URL/api/v1/templates" -d @- | jq -r .id)
fi

version=$(jq -n --rawfile d "$DOCKERFILE" --arg b "$BASE" '{build: {dockerfile: $d, base: $b}}' |
	api -X POST "$ORRERY_URL/api/v1/templates/$id/versions" -d @-)
vid=$(jq -r .id <<<"$version")
echo "building $TEMPLATE version $vid, log in Exec $(jq -r .build_exec_id <<<"$version")" >&2

while state=$(api "$ORRERY_URL/api/v1/templates/$id/versions/$vid" | jq -r '.state + " " + (.cause // "")') &&
	[ "${state%% *}" = building ]; do
	sleep 5
done
if [ "${state%% *}" != ready ]; then
	echo "build ended $state" >&2
	exit 1
fi
echo "$TEMPLATE"
