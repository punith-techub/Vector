#!/usr/bin/env bash
set -euo pipefail

MODE="docker"
PROD=0
for arg in "$@"; do
  case "$arg" in
    --mode=guarded|guarded) MODE="guarded" ;;
    --mode=docker|docker) MODE="docker" ;;
    --prod) PROD=1 ;;
    *) echo "Usage: $0 [--mode=docker|guarded] [--prod]"; exit 2 ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

command -v python3 >/dev/null 2>&1 || { echo "Error: python3 (3.11+) is required."; exit 1; }
command -v node >/dev/null 2>&1 || { echo "Error: Node.js (22+/24+) is required."; exit 1; }
command -v npm >/dev/null 2>&1 || { echo "Error: npm is required."; exit 1; }

if [[ "$MODE" == "docker" ]]; then
  command -v docker >/dev/null 2>&1 || { echo "Error: docker CLI not found. Use --mode=guarded or install Docker."; exit 1; }
  docker info --format '{{.ServerVersion}}' >/dev/null 2>&1 || { echo "Error: Docker daemon is not running. Use --mode=guarded."; exit 1; }
  docker image inspect vector-sandbox:phase1 >/dev/null 2>&1 || {
    echo "Error: Image vector-sandbox:phase1 not found. Build it: docker build -t vector-sandbox:phase1 -f docker/Dockerfile.sandbox ."
    exit 1
  }
  probe_out="$(docker run --rm --network=none --cap-drop=ALL --security-opt=no-new-privileges:true --user 1001:1001 --memory=128m --memory-swap=128m --cpus=0.5 --pids-limit=64 --read-only --tmpfs /tmp:rw,noexec,nosuid,nodev,size=16m vector-sandbox:phase1 -I -c "import sys; sys.stdout.write('vector-ready')" 2>/dev/null || true)"
  if [[ "$probe_out" != "vector-ready" ]]; then
    echo "Error: Docker sandbox container startup check failed. Use --mode=guarded or inspect Docker daemon permissions."
    exit 1
  fi
  echo "[OK] Docker daemon, vector-sandbox:phase1, and hardened container startup verified."
else
  echo "[INFO] Guarded mode: Python execution remains fail-closed; static analysis, C VM, AI & exports active."
fi

export NO_PROXY="127.0.0.1,localhost"
(
  cd "$REPO_ROOT/backend"
  python3 -m uvicorn app.main:app --host 127.0.0.1 --port 8000
) &
BACK_PID=$!
trap 'kill "$BACK_PID" 2>/dev/null || true' EXIT

cd "$REPO_ROOT/frontend"
if [[ "$PROD" -eq 1 ]]; then
  npm run build
  npm run preview -- --host 127.0.0.1 --port 5173
else
  npm run dev
fi
