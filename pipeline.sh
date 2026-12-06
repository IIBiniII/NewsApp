#!/usr/bin/env bash
#
# Ingestion + déduplication + scoring + génération des digests (short et long).
#
# Usage :
#   ./pipeline.sh                    # heuristique, digests short + long
#   ./pipeline.sh --llm              # tente le LLM configuré (.env)
#   ./pipeline.sh --budget=short     # un seul budget (short|long)
#   ./pipeline.sh --source=LeMonde   # une seule source
#   ./pipeline.sh --limit=3          # limite le nombre de sources
#   ./pipeline.sh --help
#
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

usage() {
  cat <<'EOF'
Ingestion + déduplication + scoring + génération des digests.

Usage :
  ./pipeline.sh                    # heuristique, digests short + long
  ./pipeline.sh --llm              # tente le LLM configuré (.env)
  ./pipeline.sh --budget=short     # un seul budget (short|long)
  ./pipeline.sh --source=LeMonde   # une seule source
  ./pipeline.sh --limit=3          # limite le nombre de sources
  ./pipeline.sh --help

Après le pipeline, l'API lira les digests depuis SQLite. Le serveur n'a pas
besoin d'être lancé pour cette commande.
EOF
}

ARGS=()
for arg in "$@"; do
  case "$arg" in
    --llm) ARGS+=("--llm=true") ;;
    --no-llm) ARGS+=("--llm=false") ;;
    --budget=short | --budget=long | --budget=both) ARGS+=("$arg") ;;
    --source=* | --limit=*) ARGS+=("$arg") ;;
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

if [[ ! -f "$ROOT/.env" ]]; then
  echo "ℹ️  .env absent : copie de .env.example"
  cp "$ROOT/.env.example" "$ROOT/.env"
fi

if [[ ! -d "$ROOT/Backend/node_modules" ]]; then
  echo "ℹ️  Dépendances backend manquantes : installation..."
  npm --prefix Backend install
fi

echo "🔄 Pipeline NewsApp (ingestion -> scoring -> digests)..."
echo

if ((${#ARGS[@]} > 0)); then
  npm --prefix Backend run pipeline -- "${ARGS[@]}"
else
  npm --prefix Backend run pipeline
fi
