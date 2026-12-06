#!/usr/bin/env bash
#
# Vérifie le projet NewsApp :
#   1. cohérence du port (backend / proxy Angular)
#   2. typecheck + tests unitaires + build
#   3. smoke test de l'API compilée (health, profile, sources, digest)
#   4. avec --dev : smoke test du front Angular et de son proxy /api
#
# Usage :
#   ./test.sh          # vérifications + smoke test API
#   ./test.sh --dev    # ajoute le test du proxy Angular (4200 -> backend)
#   ./test.sh --help
#
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

WITH_DEV=0
PASS=0
FAIL=0

usage() {
  cat <<'EOF'
Vérifie le projet NewsApp.

Usage :
  ./test.sh          # typecheck + tests + build + smoke test API
  ./test.sh --dev    # ajoute le test du proxy Angular (4200 -> backend)
  ./test.sh --help

Codes de sortie : 0 = tout est OK, 1 = au moins un échec.
EOF
}

for arg in "$@"; do
  case "$arg" in
    --dev) WITH_DEV=1 ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      echo "Option inconnue : $arg (voir --help)" >&2
      exit 2
      ;;
  esac
done

pass() {
  printf '  ✅ %s\n' "$1"
  PASS=$((PASS + 1))
}

fail() {
  printf '  ❌ %s\n' "$1"
  FAIL=$((FAIL + 1))
}

env_value() {
  local key="$1" fallback="$2" line value
  line="$(grep -E "^[[:space:]]*${key}[[:space:]]*=" "$ROOT/.env" | tail -n 1 || true)"
  value="${line#*=}"
  value="${value%%#*}"
  value="${value#"${value%%[![:space:]]*}"}"
  value="${value%"${value##*[![:space:]]}"}"
  value="${value%\"}"
  value="${value#\"}"
  value="${value%\'}"
  value="${value#\'}"
  printf '%s' "${value:-$fallback}"
}

run_step() {
  local name="$1"
  shift
  local log
  log="$(mktemp "${TMPDIR:-/tmp}/newsapp-test.XXXXXX")"
  if "$@" >"$log" 2>&1; then
    pass "$name"
    rm -f "$log"
    return 0
  else
    fail "$name"
    echo "     --- dernières lignes ---"
    tail -30 "$log" | sed 's/^/     /'
    rm -f "$log"
    return 1
  fi
}

http_status() {
  node -e '
    fetch(process.argv[1], { signal: AbortSignal.timeout(5000) })
      .then((r) => console.log(r.status))
      .catch(() => console.log("000"));
  ' "$1"
}

check_status() {
  local name="$1"
  local url="$2"
  shift 2
  local code expected
  code="$(http_status "$url")"
  for expected in "$@"; do
    if [[ "$code" == "$expected" ]]; then
      pass "$name (HTTP $code)"
      return 0
    fi
  done
  fail "$name (attendu: $*, reçu: $code) -> $url"
  return 0
}

wait_url() {
  local url="$1"
  local timeout="${2:-40}"
  local started=$SECONDS
  while ((SECONDS - started < timeout)); do
    if node -e '
      fetch(process.argv[1], { signal: AbortSignal.timeout(2000) })
        .then((r) => process.exit(r.status < 500 ? 0 : 1))
        .catch(() => process.exit(1));
    ' "$url" 2>/dev/null; then
      return 0
    fi
    sleep 0.5
  done
  return 1
}

port_busy() {
  node -e '
    const net = require("node:net");
    const socket = net.connect({ host: "127.0.0.1", port: Number(process.argv[1]) });
    const done = (busy) => { socket.destroy(); process.exit(busy ? 0 : 1); };
    socket.setTimeout(1000, () => done(false));
    socket.on("connect", () => done(true));
    socket.on("error", () => done(false));
  ' "$1"
}

API_PID=""
DEV_PID=""
DEV_GROUP=0
cleanup() {
  trap - EXIT INT TERM
  if [[ -n "$DEV_PID" ]] && kill -0 "$DEV_PID" 2>/dev/null; then
    if [[ "$DEV_GROUP" == 1 ]]; then
      kill -- -"$DEV_PID" 2>/dev/null || true
    else
      kill "$DEV_PID" 2>/dev/null || true
    fi
    wait "$DEV_PID" 2>/dev/null || true
  fi
  if [[ -n "$API_PID" ]] && kill -0 "$API_PID" 2>/dev/null; then
    kill "$API_PID" 2>/dev/null || true
    wait "$API_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

echo "🧪 NewsApp — vérifications"
echo

if ! command -v node >/dev/null 2>&1; then
  echo "❌ Node.js introuvable. Installe Node.js >= 24." >&2
  exit 1
fi

if [[ ! -f "$ROOT/.env" ]]; then
  echo "ℹ️  .env absent : copie de .env.example"
  cp "$ROOT/.env.example" "$ROOT/.env"
fi

if [[ ! -d "$ROOT/Backend/node_modules" || ! -d "$ROOT/NewsApp/node_modules" ]]; then
  echo "ℹ️  Dépendances manquantes : installation (npm run setup)..."
  npm run setup
fi

PORT="$(env_value PORT 8035)"

echo "== Cohérence de configuration =="
PROXY_PORT="$(node -e '
  try {
    const conf = require("./NewsApp/proxy.conf.json");
    console.log(new URL(conf["/api"].target).port || "80");
  } catch {
    console.log("?");
  }
')"
if [[ "$PROXY_PORT" == "$PORT" ]]; then
  pass "proxy Angular aligné sur le port backend ($PORT)"
else
  fail "proxy Angular sur $PROXY_PORT alors que l'API écoute sur $PORT"
fi

if grep -qE '^[[:space:]]*PORT[[:space:]]*=[[:space:]]*8035' "$ROOT/.env"; then
  pass ".env utilise PORT=8035"
else
  fail ".env n'utilise pas PORT=8035 (valeur actuelle : $PORT)"
fi

echo
echo "== Vérifications statiques =="
run_step "TypeScript (typecheck)" npm run typecheck || true
run_step "Tests unitaires (Vitest)" npm test || true
BUILD_OK=0
if run_step "Build backend + front" npm run build; then
  BUILD_OK=1
fi

echo
echo "== Smoke test API (build compilé) =="
if ((BUILD_OK == 0)); then
  fail "smoke test API ignoré : le build a échoué"
else
  STARTED_API=0
  API_LOG=""
  if port_busy "$PORT"; then
    echo "  ℹ️  Port $PORT déjà occupé : tests contre l'instance en cours."
  else
    API_LOG="$(mktemp "${TMPDIR:-/tmp}/newsapp-api.XXXXXX")"
    node "$ROOT/Backend/dist/index.js" >"$API_LOG" 2>&1 &
    API_PID=$!
    STARTED_API=1
  fi

  if wait_url "http://127.0.0.1:${PORT}/health" 20; then
    pass "API joignable sur http://127.0.0.1:${PORT}"
    check_status "GET /health" "http://127.0.0.1:${PORT}/health" 200
    check_status "GET /api/v1/health" "http://127.0.0.1:${PORT}/api/v1/health" 200
    check_status "GET /api/v1/profile" "http://127.0.0.1:${PORT}/api/v1/profile" 200
    check_status "GET /api/v1/sources" "http://127.0.0.1:${PORT}/api/v1/sources" 200
    check_status "GET /api/v1/digest/today (short)" \
      "http://127.0.0.1:${PORT}/api/v1/digest/today?budget=short" 200 404
    echo "     ℹ️  404 sur le digest = normal si ./pipeline.sh n'a pas encore tourné."
  else
    fail "API injoignable sur http://127.0.0.1:${PORT}"
    if [[ -n "$API_LOG" ]]; then
      tail -30 "$API_LOG" | sed 's/^/     /'
    fi
  fi

  if ((STARTED_API == 1)); then
    kill "$API_PID" 2>/dev/null || true
    wait "$API_PID" 2>/dev/null || true
    API_PID=""
    sleep 0.5
  fi
fi

if ((WITH_DEV == 1)); then
  echo
  echo "== Smoke test front dev (Angular 4200 -> API $PORT) =="
  if ((BUILD_OK == 0)); then
    fail "test front ignoré : le build a échoué"
  elif port_busy "$PORT"; then
    fail "test front ignoré : le port $PORT est encore occupé"
  else
    DEV_LOG="$(mktemp "${TMPDIR:-/tmp}/newsapp-dev.XXXXXX")"
    if command -v setsid >/dev/null 2>&1; then
      setsid npm run dev >"$DEV_LOG" 2>&1 &
      DEV_PID=$!
      DEV_GROUP=1
    else
      npm run dev >"$DEV_LOG" 2>&1 &
      DEV_PID=$!
      DEV_GROUP=0
    fi

    if wait_url "http://localhost:4200/" 60; then
      pass "front Angular accessible sur http://localhost:4200"
      if wait_url "http://localhost:4200/api/v1/profile" 60; then
        pass "proxy Angular -> API opérationnel"
        check_status "GET /api/v1/profile via proxy" \
          "http://localhost:4200/api/v1/profile" 200
        check_status "GET /api/v1/digest/today via proxy" \
          "http://localhost:4200/api/v1/digest/today?budget=short" 200 404
      else
        fail "proxy Angular -> API KO (vérifie proxy.conf.json et le port $PORT)"
      fi
    else
      fail "front Angular injoignable sur http://localhost:4200"
    fi

    if [[ -n "$DEV_PID" ]] && kill -0 "$DEV_PID" 2>/dev/null; then
      if [[ "$DEV_GROUP" == 1 ]]; then
        kill -- -"$DEV_PID" 2>/dev/null || true
      else
        kill "$DEV_PID" 2>/dev/null || true
      fi
      wait "$DEV_PID" 2>/dev/null || true
      DEV_PID=""
    fi

    if [[ -s "$DEV_LOG" ]] && ((FAIL > 0)); then
      tail -30 "$DEV_LOG" | sed 's/^/     /'
    fi
    rm -f "$DEV_LOG"
  fi
fi

echo
if ((FAIL == 0)); then
  echo "✅ Tout est OK ($PASS vérification(s) réussie(s))."
  exit 0
else
  echo "❌ $FAIL échec(s), $PASS réussite(s)."
  exit 1
fi
