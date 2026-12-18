#!/usr/bin/env bash
# Arma las apps de tele de TicoVibes a partir del lanzador común.
#   ./tv-apps/armar.sh          -> deja las carpetas listas en tv-apps/build/samsung y tv-apps/build/lg
#   ./tv-apps/armar.sh lg       -> además empaqueta la de LG (TicoVibes-LG.ipk) con las herramientas de webOS (npm)
#   ./tv-apps/armar.sh samsung PERFIL -> además empaqueta la de Samsung (TicoVibes.wgt) con la CLI de Tizen Studio
#                                     y el perfil de certificados de Samsung (Certificate Manager).
set -euo pipefail
cd "$(dirname "$0")"
rm -rf build && mkdir -p build/samsung build/lg
cp comun/index.html comun/fondo.jpg build/samsung/
cp samsung/config.xml samsung/icon.png build/samsung/
cp comun/index.html comun/fondo.jpg build/lg/
cp lg/appinfo.json lg/icon.png lg/largeIcon.png lg/splash.jpg build/lg/
echo "Carpetas listas: tv-apps/build/samsung y tv-apps/build/lg"

if [[ "${1:-}" == "lg" ]]; then
  npx --yes -p @webos-tools/cli ares-package build/lg -o build
  mv build/com.ticovibes.tele_*_all.ipk build/TicoVibes-LG.ipk
  echo "Listo: tv-apps/build/TicoVibes-LG.ipk"
fi
if [[ "${1:-}" == "samsung" ]]; then
  TIZEN="${TIZEN_CLI:-$HOME/tizen-studio/tools/ide/bin/tizen}"
  "$TIZEN" package -t wgt -s "${2:?Falta el nombre del perfil de certificados}" -- build/samsung
  mv build/samsung/*.wgt build/TicoVibes.wgt
  echo "Listo: tv-apps/build/TicoVibes.wgt"
fi
