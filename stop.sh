#!/usr/bin/env bash
#
# Arrête proprement les processus NewsApp qui écoutent sur les ports de l'app.
# Par défaut : le port backend (.env PORT, 8035) et le port Angular (4200).
#
# Usage :
#   ./stop.sh                 # arrête 8035 et 4200
#   ./stop.sh 8035            # arrête uniquement 8035
#   ./stop.sh --dry-run       # affiche les PID sans rien tuer
#   ./stop.sh --force         # SIGKILL direct (sans attendre SIGTERM)
#   ./stop.sh --help
#
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

DRY_RUN=0
FORCE=0
ARGS_PORTS=()

usage() {
  cat <<'EOF'
Arrête proprement les processus NewsApp qui écoutent sur les ports de l'app.
Par défaut : le port backend (.env PORT, 8035) et le port Angular (4200).

Usage :
  ./stop.sh                 # arrête 8035 et 4200
  ./stop.sh 8035            # arrête uniquement 8035
  ./stop.sh --dry-run       # affiche les PID sans rien tuer
  ./stop.sh --force         # SIGKILL direct (sans attendre SIGTERM)
  ./stop.sh --help
EOF
}

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --force) FORCE=1 ;;
    -h | --help)
      usage
      exit 0
      ;;
    [0-9]*)
      if [[ "$arg" =~ ^[0-9]+$ ]]; then
        ARGS_PORTS+=("$arg")
      else
        echo "Port invalide : $arg" >&2
        exit 2
      fi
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

# PID(s) qui écoutent sur un port TCP.
# Ordre : /proc (Linux, sans dépendance) -> lsof (macOS) -> ss -> fuser.
pids_for_port() {
  local port="$1"

  if [[ -r /proc/net/tcp ]]; then
    node -e '
      const fs = require("node:fs");
      const port = Number(process.argv[1]);
      function inodesFor(file) {
        let text = "";
        try { text = fs.readFileSync(file, "utf8"); } catch { return []; }
        const result = [];
        for (const line of text.split("\n").slice(1)) {
          const cols = line.trim().split(/\s+/);
          if (cols.length < 10 || cols[3] !== "0A") continue;
          const localPort = parseInt(cols[1].split(":")[1], 16);
          if (localPort === port) result.push(cols[9]);
        }
        return result;
      }
      const inodes = new Set([...inodesFor("/proc/net/tcp"), ...inodesFor("/proc/net/tcp6")]);
      if (inodes.size === 0) process.exit(0);
      const pids = new Set();
      for (const entry of fs.readdirSync("/proc")) {
        if (!/^\d+$/.test(entry)) continue;
        let fds;
        try { fds = fs.readdirSync(`/proc/${entry}/fd`); } catch { continue; }
        for (const fd of fds) {
          let link;
          try { link = fs.readlinkSync(`/proc/${entry}/fd/${fd}`); } catch { continue; }
          const match = /^socket:\[(\d+)\]$/.exec(link);
          if (match && inodes.has(match[1])) { pids.add(entry); break; }
        }
      }
      if (pids.size > 0) process.stdout.write([...pids].join("\n") + "\n");
    ' "$port" 2>/dev/null || true
    return 0
  fi

  if command -v lsof >/dev/null 2>&1; then
    lsof -nP -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null || true
    return 0
  fi

  if command -v ss >/dev/null 2>&1; then
    ss -ltnp 2>/dev/null |
      awk -v p=":${port}$" '$4 ~ p { print }' |
      grep -oE 'pid=[0-9]+' |
      cut -d= -f2 || true
    return 0
  fi

  if command -v fuser >/dev/null 2>&1; then
    fuser -n tcp "$port" 2>&1 | tr -s ' ' '\n' | grep -E '^[0-9]+$' || true
    return 0
  fi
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

PORT="$(env_value PORT 8035)"
PORTS=()
if ((${#ARGS_PORTS[@]} > 0)); then
  PORTS=("${ARGS_PORTS[@]}")
else
  PORTS=("$PORT" 4200)
fi

# Déduplique les ports en gardant l'ordre.
UNIQUE_PORTS=()
for port in "${PORTS[@]}"; do
  already=0
  for seen in "${UNIQUE_PORTS[@]:-}"; do
    if [[ "$seen" == "$port" ]]; then already=1; fi
  done
  if ((already == 0)); then UNIQUE_PORTS+=("$port"); fi
done
PORTS=("${UNIQUE_PORTS[@]}")

echo "🛑 NewsApp — arrêt des ports : ${PORTS[*]}"
FOUND=0
for port in "${PORTS[@]}"; do
  pids="$(pids_for_port "$port" | sort -u | tr '\n' ' ')"
  if [[ -z "${pids// /}" ]]; then
    echo "   port ${port} : libre"
    continue
  fi
  FOUND=1
  echo "   port ${port} : PID ${pids}"
  for pid in $pids; do
    info="$(ps -o pid=,comm= -p "$pid" 2>/dev/null | sed 's/^[[:space:]]*//' || true)"
    echo "      → ${info:-PID $pid}"
  done
done

if ((DRY_RUN == 1)); then
  echo
  echo "ℹ️  --dry-run : aucun processus n'a été arrêté."
  exit 0
fi

if ((FOUND == 0)); then
  echo "✅ Rien à arrêter."
  exit 0
fi

if ((FORCE == 1)); then
  echo "⚡ SIGKILL (--force)..."
else
  echo "→ SIGTERM..."
fi

for port in "${PORTS[@]}"; do
  for pid in $(pids_for_port "$port" | sort -u); do
    if ((FORCE == 1)); then
      kill -KILL "$pid" 2>/dev/null || true
    else
      kill -TERM "$pid" 2>/dev/null || true
    fi
  done
done

if ((FORCE == 0)); then
  # Laisse 5 s aux processus pour s'arrêter proprement.
  for ((i = 0; i < 20; i++)); do
    busy=0
    for port in "${PORTS[@]}"; do
      if port_busy "$port"; then busy=1; fi
    done
    if ((busy == 0)); then break; fi
    sleep 0.25
  done
fi

# Dernier passage : SIGKILL sur ce qui écoute encore.
STILL_BUSY=0
for port in "${PORTS[@]}"; do
  remaining_pids="$(pids_for_port "$port" | sort -u | tr '\n' ' ')"
  if [[ -n "${remaining_pids// /}" ]]; then
    STILL_BUSY=1
    echo "→ SIGKILL port ${port} : PID ${remaining_pids}"
    for pid in $remaining_pids; do
      kill -KILL "$pid" 2>/dev/null || true
    done
  fi
done

if ((STILL_BUSY == 1)); then sleep 0.5; fi

FAILED=0
for port in "${PORTS[@]}"; do
  if port_busy "$port"; then
    echo "❌ Le port ${port} est toujours occupé."
    FAILED=1
  else
    echo "✅ Port ${port} libéré."
  fi
done

if ((FAILED == 1)); then
  echo
  echo "Vérifie manuellement : ss -ltnp | grep -E '${PORTS[*]// /|}'"
  exit 1
fi

echo "✅ Arrêt terminé."
