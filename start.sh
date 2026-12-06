#!/usr/bin/env bash
#
# Lance l'application en mode développement :
#   - API backend   : http://127.0.0.1:<PORT>   (8035 par défaut)
#   - Front Angular : http://localhost:4200     (proxy /api -> backend)
#
# Usage :
#   ./start.sh                 # lance l'API + le front
#   ./start.sh --restart       # arrête l'ancienne instance puis lance
#   ./start.sh --pipeline      # génère d'abord ingest + digests, puis lance
#   ./start.sh --stop          # arrête l'application et quitte
#   ./start.sh --help
#
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

RUN_PIPELINE=0
STOP_FIRST=0

usage() {
  cat <<'EOF'
Lance l'application en mode développement :
  - API backend   : http://127.0.0.1:<PORT>   (8035 par défaut)
  - Front Angular : http://localhost:4200     (proxy /api -> backend)

Usage :
  ./start.sh                 # lance l'API + le front
  ./start.sh --restart       # arrête l'ancienne instance puis lance
  ./start.sh --pipeline      # génère d'abord ingest + digests, puis lance
  ./start.sh --stop          # arrête l'application et quitte
  ./start.sh --help

Si les ports 8035 ou 4200 sont occupés, le script s'arrête avec la marche à
suivre (utilise --restart pour arrêter l'ancienne instance automatiquement).
EOF
}

for arg in "$@"; do
  case "$arg" in
    --pipeline) RUN_PIPELINE=1 ;;
    --restart | --force) STOP_FIRST=1 ;;
    --stop)
      exec "$ROOT/stop.sh"
      ;;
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

env_value() {
  local key="$1" fallback="$2" line value
  line="$(grep -E "^[[:space:]]*${key}[[:space:]]*=" "$ROOT/.env" 2>/dev/null | tail -n 1 || true)"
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

port_busy() {
  local port="$1"
  node -e '
    const net = require("node:net");
    const port = Number(process.argv[1]);
    const hosts = ["127.0.0.1", "::1"];
    let remaining = hosts.length;
    let busy = false;
    const finish = () => { if (--remaining === 0) process.exit(busy ? 0 : 1); };
    for (const host of hosts) {
      const socket = net.connect({ host, port });
      let settled = false;
      const settle = (isBusy) => {
        if (settled) return;
        settled = true;
        if (isBusy) busy = true;
        socket.destroy();
        finish();
      };
      socket.setTimeout(800, () => settle(false));
      socket.on("connect", () => settle(true));
      socket.on("error", () => settle(false));
    }
  ' "$port" 2>/dev/null
}

if ! command -v node >/dev/null 2>&1; then
  echo "❌ Node.js introuvable. Installe Node.js >= 24." >&2
  exit 1
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if ((NODE_MAJOR < 24)); then
  echo "❌ Node.js >= 24 requis (version actuelle : $(node -v))." >&2
  exit 1
fi

if [[ ! -f "$ROOT/.env" ]]; then
  echo "ℹ️  .env absent : copie de .env.example"
  cp "$ROOT/.env.example" "$ROOT/.env"
fi

PORT="$(env_value PORT 8035)"
HOST="$(env_value HOST 127.0.0.1)"
FRONT_PORT=4200

BUSY_PORTS=()
for port in "$PORT" "$FRONT_PORT"; do
  if port_busy "$port"; then BUSY_PORTS+=("$port"); fi
done

if ((${#BUSY_PORTS[@]} > 0)); then
  if ((STOP_FIRST == 1)); then
    echo "↻ Ancienne instance détectée sur ${BUSY_PORTS[*]} : arrêt..."
    if ! bash "$ROOT/stop.sh" "${BUSY_PORTS[@]}"; then
      echo "❌ Impossible de libérer les ports ${BUSY_PORTS[*]}." >&2
      exit 1
    fi

    BUSY_PORTS=()
    for port in "$PORT" "$FRONT_PORT"; do
      if port_busy "$port"; then BUSY_PORTS+=("$port"); fi
    done
    if ((${#BUSY_PORTS[@]} > 0)); then
      echo "❌ Les ports ${BUSY_PORTS[*]} sont toujours occupés." >&2
      exit 1
    fi
  else
    echo "❌ Port(s) déjà utilisé(s) : ${BUSY_PORTS[*]}"
    echo "   Une ancienne instance de NewsApp tourne probablement encore."
    echo
    echo "   → ./stop.sh             # arrêter l'ancienne instance"
    echo "   → ./start.sh --restart  # arrêter puis relancer"
    exit 1
  fi
fi

if [[ ! -d "$ROOT/node_modules/concurrently" ||
  ! -d "$ROOT/Backend/node_modules" ||
  ! -d "$ROOT/NewsApp/node_modules" ]]; then
  echo "ℹ️  Dépendances manquantes : installation (npm run setup)..."
  npm run setup
fi

if ((RUN_PIPELINE == 1)); then
  echo "ℹ️  Génération des données (ingest + digests)..."
  bash "$ROOT/pipeline.sh"
fi

echo
echo "🚀 NewsApp — mode développement"
echo "   API    : http://${HOST}:${PORT}"
echo "   Health : http://${HOST}:${PORT}/health"
echo "   Front  : http://localhost:${FRONT_PORT}"
echo "   (Ctrl+C pour arrêter)"
echo

exec npm run dev
