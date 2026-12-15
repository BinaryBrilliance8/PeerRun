#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
export COMPOSE_PROJECT_NAME="peerrun-proof-$$-$RANDOM"
unset COMPOSE_FILE COMPOSE_PROFILES 
export COMPOSE_ENV_FILES=/dev/null
export PUBLIC_ORIGIN=http://127.0.0.1:3100 LLM_URL='' LLM_KEY='' LLM_MODEL=auto
export JWT_SECRET="$(openssl rand -hex 32)"
mkdir -p reports/local
cleanup(){
  rc=$?
  if [ "$rc" != 0 ]; then docker compose logs --tail 30 ws1 ws2 executor nginx; fi
  docker compose down --remove-orphans -v
  exit "$rc"
}
trap cleanup EXIT
docker compose up --build -d --wait --wait-timeout 210
docker compose ps
curl -fsS "$PUBLIC_ORIGIN/" -o reports/local/index.html; grep -qi peerrun reports/local/index.html
docker compose exec -T ws1 node tests/sync.mjs | tee reports/local/sync.json
docker compose exec -T ws1 node tests/queue.mjs
docker compose exec -T ws1 node tests/execution.mjs | tee reports/local/execution.json
test -z "$(docker ps -aq --filter label=peerrun.sandbox=v1)"

