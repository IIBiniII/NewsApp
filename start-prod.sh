#!/usr/bin/env bash
#
# Compile le backend + le front, puis sert l'application complète depuis le
# backend Express (front compilé inclus) sur http://127.0.0.1:<PORT>.
#
# Usage :
#   ./start-prod.sh            # build + lance
#   ./start-prod.sh --build    # build seul, sans lancer
#   ./start-prod.sh --restart  # arrête l'ancienne instance, build + lance
#   ./start-prod.sh --stop     # arrête l'application et quitte
#   ./start-prod.sh --help
#
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

BUILD_ONLY=0
STOP_FIRST=0

usage() {
  cat <<'EOF'
Compile le backend + le front, puis sert l'application complète depuis le
backend Express (front compilé inclus) sur http://127.0.0.1:<PORT>.

Usage :
  ./start-prod.sh            # build + lance
  ./start-prod.sh --build    # build seul, sans lancer
  ./start-prod.sh --restart  # arrête l'ancienne instance, build + lance
  ./start-prod.sh --stop     # arrête l'application et quitte
  ./start-prod.sh --help
EOF
}

for arg in "$@"; do
  case "$arg" in
    --build) BUILD_ONLY=1 ;;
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

if ((BUILD_ONLY == 0)); then
  if port_busy "$PORT"; then
    if ((STOP_FIRST == 1)); then
      echo "↻ Le port ${PORT} est occupé : arrêt de l'ancienne instance..."
      if ! bash "$ROOT/stop.sh" "$PORT"; then
        echo "❌ Impossible de libérer le port ${PORT}." >&2
        exit 1
      fi
    else
      echo "❌ Le port ${PORT} est déjà utilisé par une autre instance."
      echo
      echo "   → ./stop.sh             # arrêter l'ancienne instance"
      echo "   → ./start-prod.sh --restart  # arrêter puis relancer"
      exit 1
    fi
  fi
fi

if [[ ! -d "$ROOT/Backend/node_modules" || ! -d "$ROOT/NewsApp/node_modules" ]]; then
  echo "ℹ️  Dépendances manquantes : installation (npm run setup)..."
  npm run setup
fi

echo "🔨 Compilation du backend et du front..."
npm run build

if [[ ! -f "$ROOT/NewsApp/dist/NewsApp/browser/index.html" ]]; then
  echo "❌ Build front introuvable : NewsApp/dist/NewsApp/browser/index.html" >&2
  exit 1
fi

if ((BUILD_ONLY == 1)); then
  echo "✅ Build terminé."
  exit 0
fi

# Re-vérifie le port : une autre instance a pu démarrer pendant le build.
if port_busy "$PORT"; then
  if ((STOP_FIRST == 1)); then
    echo "↻ Le port ${PORT} a été repris pendant le build : arrêt..."
    if ! bash "$ROOT/stop.sh" "$PORT"; then
      echo "❌ Impossible de libérer le port ${PORT}." >&2
      exit 1
    fi
  else
    echo "❌ Le port ${PORT} a été occupé pendant le build." >&2
    exit 1
  fi
fi

echo
echo "🚀 NewsApp — mode production locale"
echo "   App    : http://${HOST}:${PORT}"
echo "   Health : http://${HOST}:${PORT}/health"
echo "   (Ctrl+C pour arrêter)"
echo

# Force le backend à servir le front compilé, même si .env contient
# SERVE_FRONTEND=false : la variable d'environnement a priorité sur dotenv.
export SERVE_FRONTEND=true
exec npm start
