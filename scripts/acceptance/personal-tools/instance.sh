#!/usr/bin/env bash
# Isolated acceptance instance for the personal-tools two-User drill: a throwaway database on the PostgreSQL server
# TEST_DATABASE_URL points at (never the dev database), a throwaway RustFS container, the acceptance api with three
# distinct local identities (admin, alice, bob), the real worker and the real web app.
# Usage: TEST_DATABASE_URL=... scripts/acceptance/personal-tools/instance.sh up | doctor | down | psql [args] | evidence <name>
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
STATE="${XDG_CACHE_HOME:-$HOME/.cache}/orqestra-acceptance"
RUN="$STATE/run"
EVIDENCE="$STATE/evidence"
S3=orqestra-acceptance-rustfs
S3_PORT=59001
PG_CONTAINER="${PG_CONTAINER:-orqestra-pg}"
TEST_DATABASE_URL="${TEST_DATABASE_URL:-}"

require_test_url() {
	[ -n "$TEST_DATABASE_URL" ] || { echo "TEST_DATABASE_URL is required" >&2; exit 1; }
}

load_env() {
	require_test_url
	export DATABASE_URL="$(cat "$RUN/db-url")"
	export S3_ENDPOINT="http://127.0.0.1:$S3_PORT" S3_BUCKET=orqestra
	export S3_ACCESS_KEY_ID=orqestra S3_SECRET_ACCESS_KEY=orqestra-secret S3_REGION=us-east-1
	export ORQESTRA_URL=http://localhost:3000 API_URL=http://localhost:3001
	export ORQESTRA_ENCRYPTION_KEY="$(cat "$RUN/encryption-key")"
	PG_USER="$(node -e 'console.log(decodeURIComponent(new URL(process.argv[1]).username))' "$TEST_DATABASE_URL")"
	export PG_USER
}

port_free() { ! ss -ltn "sport = :$1" | grep -q LISTEN; }

wait_for() {
	local secs=$1 what=$2
	shift 2
	for _ in $(seq "$secs"); do "$@" >/dev/null 2>&1 && return 0; sleep 1; done
	echo "timed out waiting for $what" >&2
	return 1
}

start() {
	local name=$1 dir=$2
	shift 2
	cd "$dir"
	setsid "$@" >"$RUN/$name.log" 2>&1 </dev/null &
	echo $! >"$RUN/$name.pid"
	cd "$ROOT"
}

up() {
	require_test_url
	if [ -d "$RUN" ]; then echo "an acceptance instance is already up ($RUN); run down first" >&2; exit 1; fi
	if docker inspect "$S3" >/dev/null 2>&1; then echo "container $S3 already exists; remove it first" >&2; exit 1; fi
	for p in 3000 3001 "$S3_PORT"; do
		port_free "$p" || { echo "port $p is taken; refusing to share it" >&2; exit 1; }
	done
	mkdir -p "$RUN" "$EVIDENCE"
	chmod 700 "$RUN"
	DB_NAME="orqestra_acceptance_$$_$(date +%s)"
	export TEST_DATABASE_URL
	bun "$ROOT/scripts/acceptance/personal-tools/instance-db.ts" create "$DB_NAME" "$RUN/db-url"
	echo "$DB_NAME" >"$RUN/dbname"
	openssl rand -base64 32 >"$RUN/encryption-key"
	chmod 600 "$RUN/encryption-key"
	load_env

	docker run -d --name "$S3" -p 127.0.0.1:$S3_PORT:9000 \
		-e RUSTFS_ACCESS_KEY=$S3_ACCESS_KEY_ID -e RUSTFS_SECRET_KEY=$S3_SECRET_ACCESS_KEY rustfs/rustfs:1.0.2 >/dev/null
	wait_for 60 "rustfs bucket" bash -c "curl -sf --max-time 10 --aws-sigv4 aws:amz:us-east-1:s3 --user $S3_ACCESS_KEY_ID:$S3_SECRET_ACCESS_KEY -X PUT $S3_ENDPOINT/$S3_BUCKET \
		|| curl -s --aws-sigv4 aws:amz:us-east-1:s3 --user $S3_ACCESS_KEY_ID:$S3_SECRET_ACCESS_KEY -I $S3_ENDPOINT/$S3_BUCKET | grep -q '^HTTP/[0-9.]* 200'"
	(cd "$ROOT" && pnpm db:migrate) >"$RUN/migrate.log" 2>&1 || { cat "$RUN/migrate.log" >&2; exit 1; }

	start api "$ROOT" bun "$ROOT/scripts/acceptance/personal-tools/acceptance-api.ts"
	start worker "$ROOT/apps/worker" bun src/index.ts
	# 127.0.0.1: this acceptance api replaces Polaris with three local identities
	start web "$ROOT/apps/web" pnpm exec vite dev --host 127.0.0.1 --port 3000 --strictPort
	wait_for 60 api curl -sf --max-time 10 http://127.0.0.1:3001/api/session
	wait_for 60 worker grep -q "worker listening" "$RUN/worker.log"
	wait_for 120 web curl -sf --max-time 10 -o /dev/null http://127.0.0.1:3000/
	echo "up: web http://localhost:3000, api 127.0.0.1:3001, database $DB_NAME, logs $RUN/*.log"
}

doctor() {
	local ok=0
	check() { if "${@:2}" >/dev/null 2>&1; then echo "ok   $1"; else echo "FAIL $1"; ok=1; fi; }
	[ -d "$RUN" ] || { echo "FAIL no acceptance instance ($RUN missing); run up"; exit 1; }
	require_test_url
	load_env
	for n in api worker web; do check "$n process alive" kill -0 "$(cat "$RUN/$n.pid")"; done
	check "database" bash -c "docker exec '$PG_CONTAINER' psql -U '$PG_USER' -d '$(cat "$RUN/dbname")' -c 'select 1'"
	check "migrations applied" bash -c "docker exec '$PG_CONTAINER' psql -U '$PG_USER' -d '$(cat "$RUN/dbname")' -tAc 'select count(*) from drizzle.__drizzle_migrations' | grep -qv '^0\$'"
	check "rustfs container" docker inspect -f '{{.State.Running}}' "$S3"
	check "port 3001 is the acceptance api (admin)" bash -c "curl -sf --max-time 10 http://127.0.0.1:3001/api/session | grep -q acceptance-admin"
	check "port 3000 is web, proxying to the api" bash -c "curl -sf --max-time 10 http://127.0.0.1:3000/api/session | grep -q acceptance-admin"
	check "worker listening" grep -q "worker listening" "$RUN/worker.log"
	exit $ok
}

down() {
	for n in web worker api; do
		[ -f "$RUN/$n.pid" ] && kill -- -"$(cat "$RUN/$n.pid")" 2>/dev/null || true
	done
	docker rm -f "$S3" >/dev/null 2>&1 || true
	if [ -n "$TEST_DATABASE_URL" ] && [ -f "$RUN/dbname" ]; then
		TEST_DATABASE_URL="$TEST_DATABASE_URL" bun "$ROOT/scripts/acceptance/personal-tools/instance-db.ts" drop "$(cat "$RUN/dbname")" || true
	fi
	rm -rf "$RUN"
	echo "down; evidence kept in $EVIDENCE"
}

evidence() {
	local dir="$EVIDENCE/$(date +%Y%m%d-%H%M%S)-${1:?name}"
	mkdir -p "$dir" && echo "$dir"
}

psql_cmd() {
	require_test_url
	PG_USER="$(node -e 'console.log(decodeURIComponent(new URL(process.argv[1]).username))' "$TEST_DATABASE_URL")"
	docker exec -i "$PG_CONTAINER" psql -U "$PG_USER" -d "$(cat "$RUN/dbname")" "$@"
}

case "${1:-}" in
up) up ;;
doctor) doctor ;;
down) down ;;
evidence) evidence "${2:-}" ;;
psql) shift; psql_cmd "$@" ;;
*) echo "usage: instance.sh up | doctor | down | evidence <name> | psql [args]" >&2; exit 2 ;;
esac
