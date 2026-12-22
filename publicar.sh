#!/usr/bin/env bash
# Publica no GitHub Pages o painel de um checkout do Atlas (a branch em teste), sem PR.
# Uso: bash publicar.sh <pasta-do-checkout-do-atlas> ["mensagem"]
set -euo pipefail
ATLAS="${1:?informe a pasta do checkout do Atlas}"
MSG="${2:-painel de $(git -C "$ATLAS" rev-parse --abbrev-ref HEAD)@$(git -C "$ATLAS" rev-parse --short HEAD)}"
AQUI="$(cd "$(dirname "$0")" && pwd)"
PUB="$ATLAS/apps/web/public"
mkdir -p "$AQUI/painel-tv" "$AQUI/brand" "$AQUI/logos"
cp "$PUB/painel-tv/"* "$AQUI/painel-tv/"
cp "$PUB/brand/logo-atlas-branco.png" "$AQUI/brand/"
cp "$PUB/logos/ctc-simbolo.png" "$AQUI/logos/"
# O Pages serve em /atlas-tv-maquete2/: caminho absoluto do painel vira relativo.
for f in "$AQUI"/painel-tv/*.js "$AQUI"/painel-tv/*.css; do
  sed -i -E 's#(["(])/(brand|logos|painel-tv|fontes)/#\1\2/#g' "$f"
done
V=$(date +%s)
sed -i -E "s#\?v=[0-9a-z]+#?v=$V#g" "$AQUI/index.html"
cd "$AQUI"
git add -A
git commit -q -m "$MSG" || { echo "nada mudou"; exit 0; }
git -c credential.helper= -c 'credential.helper=!gh auth git-credential' push -q origin main
echo "publicado: $MSG — https://ctc-tech.github.io/atlas-tv-maquete2/ (~1 min)"
