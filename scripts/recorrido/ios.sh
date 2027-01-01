#!/usr/bin/env bash
# Recorre la app de iPhone en un simulador y compara su arranque con el de otra copia.
#   APP_AHORA=…/TicoVibes.app APP_ANTES=…/TicoVibes.app bash scripts/recorrido/ios.sh
set -euo pipefail
cd "$(dirname "$0")"
OUT="${OUT:-/tmp/recorrido}"; mkdir -p "$OUT/capturas"
export SERVER=http://127.0.0.1:8099
BID=$(plutil -extract CFBundleIdentifier raw -o - "$APP_AHORA/Info.plist")
start() { UN_ANALISIS=1 node servidor.js > "$OUT/servidor.log" 2>&1 & SRV=$!; for _ in $(seq 120); do grep -q "Recorrido listo" "$OUT/servidor.log" && return; sleep 1; done; cat "$OUT/servidor.log"; exit 1; }
SRV=; trap 'kill $SRV 2>/dev/null || true' EXIT
inicio() {
start; cat "$OUT/servidor.log"
LOGIN=$(curl -sf -XPOST $SERVER/api/login -H 'content-type: application/json' -d '{"name":"Recorrido","pin":"246810","device":"Simulador"}')
TOKEN=$(echo "$LOGIN" | python3 -c "import json,sys;print(json.load(sys.stdin)['token'])")
USER_HEX=$(echo "$LOGIN" | python3 -c "import json,sys;print('<'+json.dumps(json.load(sys.stdin)['user']).encode().hex()+'>')")
}

# El iOS más viejo instalado que la app admite (pesa menos en una Mac de 7 GB) y el iPhone más nuevo de ese iOS: no todas
# las Mac de GitHub traen lo mismo. Sin el informador de fallas de macOS, que ocupaba más de un núcleo.
xcrun simctl list runtimes | grep iOS || true
if [ -n "${GITHUB_ACTIONS:-}" ]; then # nunca en la Mac de una persona
  for a in com.apple.ReportCrash com.apple.ReportCrash.Root; do launchctl bootout "gui/$(id -u)/$a" 2>/dev/null || true; sudo -n launchctl bootout "system/$a" 2>/dev/null || true; done
fi
MINIMO=$(plutil -extract MinimumOSVersion raw -o - "$APP_AHORA/Info.plist")
read -r RUNTIME TYPE < <(xcrun simctl list runtimes -j | python3 -c "
import json,sys,re
r=[x for x in json.load(sys.stdin)['runtimes'] if x['platform']=='iOS' and x['isAvailable']]
r.sort(key=lambda x:[int(n) for n in x['version'].split('.')])
for x in r:
    if [int(n) for n in x['version'].split('.')]<[int(n) for n in '$MINIMO'.split('.')]: continue
    t=[d for d in x.get('supportedDeviceTypes',[]) if re.fullmatch(r'iPhone \\d+',d['name'])]
    if t: print(x['identifier'],max(t,key=lambda d:int(d['name'].split()[1]))['identifier']); break")
[ -n "${TYPE:-}" ] || { xcrun simctl list runtimes; exit 1; }
UDID=$(xcrun simctl create Recorrido "$TYPE" "$RUNTIME"); echo "Simulador: $TYPE, $RUNTIME"
xcrun simctl boot "$UDID"; xcrun simctl bootstatus "$UDID" -b > /dev/null
(cd ios && xcodegen generate -q && xcodebuild build-for-testing -project Recorrido.xcodeproj -scheme Recorrido -destination "id=$UDID" -derivedDataPath "$OUT/dd" > "$OUT/compilar.log" 2>&1) || { tail -40 "$OUT/compilar.log"; exit 1; }
# Un simulador recién creado pasa varios minutos preparándose y en la Mac de GitHub (3 núcleos, 7 GB) la carga llega a
# 600: todo se detiene, también el servidor. Se espera a que se calme; si en 15 min no pasa, se recorre igual.
for m in $(seq 0 15); do
  C=$(sysctl -n vm.loadavg | awk '{print int($2)}'); echo "Carga a los $m min: $C"
  [ "$C" -lt 12 ] && [ "$m" -gt 1 ] && break
  [ $((m % 5)) = 2 ] && ps -Aro %cpu,%mem,comm | head -6 | cut -c1-110 || true
  sleep 60
done
inicio
run() { # run <nombre> <pruebas…>
  local name=$1; shift
  TEST_RUNNER_BID=$BID TEST_RUNNER_SERVER=$SERVER TEST_RUNNER_TOKEN=$TOKEN TEST_RUNNER_USER_HEX=$USER_HEX TEST_RUNNER_SHOTS="$OUT/capturas" TEST_RUNNER_MEDIDA="$OUT/medida" \
    xcodebuild test-without-building -project ios/Recorrido.xcodeproj -scheme Recorrido -destination "id=$UDID" -derivedDataPath "$OUT/dd" \
    -parallel-testing-enabled NO $(printf -- '-only-testing:Recorrido/Recorrido/%s ' "$@") > "$OUT/$name.log" 2>&1
}
registro() { curl -sf "$SERVER/__registro?borrar=1"; }

echo "== Recorrido"
xcrun simctl install "$UDID" "$APP_AHORA"; registro > /dev/null; FALLA=0
run recorrido test0SesionVencida test1Musica test2TV test3VerPelicula test4BuscarMusica test5Entrar || FALLA=1
registro > "$OUT/registro.json"
kill $SRV; wait $SRV 2>/dev/null || true
run sin-servidor test6SinServidor || FALLA=1
grep -hE "Test Case .*(passed|failed)|error:" "$OUT/recorrido.log" "$OUT/sin-servidor.log" || true
if [ $FALLA = 1 ]; then grep -h -A90 "^PANTALLA" "$OUT/recorrido.log" "$OUT/sin-servidor.log" | grep -E "label|PANTALLA" | cut -c1-200 | head -250 || true; fi
python3 revisar.py "$OUT/registro.json" || FALLA=1
grep "^PAUSA" "$OUT/servidor.log" | head -60 || true

if [ -n "${APP_ANTES:-}" ]; then
  echo "== Arranque"; start
  LOGIN=$(curl -sf -XPOST $SERVER/api/login -H 'content-type: application/json' -d '{"name":"Recorrido","pin":"246810","device":"Simulador"}')
  TOKEN=$(echo "$LOGIN" | python3 -c "import json,sys;print(json.load(sys.stdin)['token'])")
  USER_HEX=$(echo "$LOGIN" | python3 -c "import json,sys;print('<'+json.dumps(json.load(sys.stdin)['user']).encode().hex()+'>')")
  : > "$OUT/medidas.tsv"
  for i in 1 2 3; do for v in antes ahora; do
    [ $v = antes ] && APP=$APP_ANTES || APP=$APP_AHORA
    xcrun simctl uninstall "$UDID" "$BID"; xcrun simctl install "$UDID" "$APP"
    for c in frio tibio; do
      registro > /dev/null; rm -f "$OUT/medida"
      # Memoria: el proceso del simulador es un proceso de la Mac.
      (while sleep 0.3; do p=$(pgrep -f "/TicoVibes.app/TicoVibes" | head -1) && ps -o rss= -p "$p" || true; done > "$OUT/rss" 2>/dev/null) & M=$!
      xcrun simctl terminate "$UDID" "$BID" > /dev/null 2>&1 || true # que Xcode no tenga que cerrar la anterior
      run arranque testArranque || { grep -hE "error:|passed|failed|crash" "$OUT/arranque.log" | head; grep -h -A70 "^PANTALLA" "$OUT/arranque.log" | grep -E "label|PANTALLA" | cut -c1-200 | head -60 || true; FALLA=1; }
      kill $M 2>/dev/null || true; wait $M 2>/dev/null || true
      registro > "$OUT/r.json"
      printf '%s\t%s\t%s\t%s\n' "$v" "$c" "$(cat "$OUT/medida" 2>/dev/null)" "$(sort -n "$OUT/rss" | tail -1 | tr -d ' ')" | python3 -c "
import json,sys
r=json.load(open('$OUT/r.json')); lib=[x for x in r if x['path'].startswith('/api/library')]
print(sys.stdin.read().rstrip('\n')+'\t%d\t%d\t%d'%(len(r),sum(x['bytes'] for x in r),sum(x['bytes'] for x in lib)))" | tee -a "$OUT/medidas.tsv"
    done
  done; done
  python3 resumen.py "$OUT/medidas.tsv"
fi
xcrun simctl shutdown "$UDID"
# Los artefactos no siempre se pueden bajar: las capturas van también en el registro, chicas.
for f in "$OUT"/capturas/*.jpg; do sips -Z 560 -s formatOptions 40 "$f" --out "$f.s.jpg" > /dev/null; echo "CAPTURA $(basename "$f" .jpg) $(base64 -i "$f.s.jpg" | tr -d '\n')"; rm "$f.s.jpg"; done
exit $FALLA
