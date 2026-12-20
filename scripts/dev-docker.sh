#!/bin/sh
set -eu
: "${HARNESS_DB_PASSWORD:?Export a random fixture database password first}"
: "${HARNESS_FIXTURE_IDENTITIES:?Export the fixture JSON mapping first}"
cd "$(dirname "$0")/.."
exec docker compose --project-name local-ai-harness-dev "$@"
