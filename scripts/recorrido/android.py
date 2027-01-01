"""Recorre la app Android en un emulador contra scripts/recorrido/servidor.js y compara su arranque con el de otra copia.
   python3 scripts/recorrido/android.py ahora.apk [antes.apk]   (emulador ya encendido; SALIDA=carpeta)"""
import base64, json, os, re, statistics, subprocess, sys, time, urllib.request, html
AQUI = os.path.dirname(os.path.abspath(__file__))
OUT = os.environ.get('SALIDA', '/tmp/recorrido-android'); os.makedirs(OUT, exist_ok=True)
PKG, LOCAL, DESDE = 'cr.ticovibes.app', 'http://127.0.0.1:8099', '10.0.2.2:8099'

def adb(*a, timeout=60, raw=False):
    r = subprocess.run(['adb', *a], capture_output=True, timeout=timeout)
    return r.stdout if raw else r.stdout.decode('utf8', 'replace')
def sh(c, **k): return adb('shell', c, **k)
def registro(): return json.load(urllib.request.urlopen(LOCAL + '/__registro?borrar=1'))

def servidor():
    log = open(f'{OUT}/servidor.log', 'w+')
    p = subprocess.Popen(['node', f'{AQUI}/servidor.js'], stdout=log, stderr=log)
    for _ in range(120):
        if 'Recorrido listo' in open(log.name).read(): return p
        time.sleep(1)
    sys.exit(open(log.name).read())

def nodos():
    x = adb('exec-out', 'uiautomator dump /dev/tty', timeout=40)
    out = []
    for n in re.findall(r'<node [^>]*>', x):
        g = lambda k: html.unescape((re.search(rf' {k}="([^"]*)"', n) or [0, ''])[1])
        b = list(map(int, re.findall(r'-?\d+', g('bounds')))) or [0, 0, 0, 0]
        out.append({'t': g('text') or g('content-desc'), 'c': g('class'), 'x': (b[0] + b[2]) // 2, 'y': (b[1] + b[3]) // 2, 'pkg': g('package')})
    return out

class Falla(Exception): pass
def foto(nombre): open(f'{OUT}/{nombre}.png', 'wb').write(adb('exec-out', 'screencap', '-p', raw=True))
def ver(texto, exacto=False, seg=30, tocar=False, clase=None, sin=None, ultimo=False):
    fin, ns = time.time() + seg, []
    while time.time() < fin:
        ns = nodos()
        # Permiso de avisos: no hace falta para el recorrido.
        for n in ns:
            if 'permissioncontroller' in n['pkg'] and re.search(r"don.t allow|no permitir", n['t'], re.I): sh(f"input tap {n['x']} {n['y']}"); break
        m = [n for n in ns if 'permissioncontroller' not in n['pkg'] and (clase is None or clase in n['c']) and (sin is None or sin not in n['c']) and
             (n['t'] == texto if exacto else texto.lower() in n['t'].lower())]
        if m:
            n = m[-1 if ultimo else 0]
            if tocar: sh(f"input tap {n['x']} {n['y']}"); time.sleep(1)
            return n
    foto('falla')
    raise Falla(f'No apareció «{texto}». En pantalla: {[n["t"] for n in ns if n["t"]][:60]}')
def tocar(t, exacto=True, **k): return ver(t, exacto, tocar=True, **k)
def escribir(t): sh("input text '" + t.replace(' ', '%s') + "'"); time.sleep(0.5)
def atras(): sh('input keyevent 4'); time.sleep(1)
def vivo():
    if not sh(f'pidof {PKG}').strip(): raise Falla('La app se cerró: ' + adb('logcat', '-d', '-b', 'crash')[-3000:])
def abrir(): sh(f'am force-stop {PKG}'); sh(f'monkey -p {PKG} -c android.intent.category.LAUNCHER 1')
def campo(i=0, seg=20):
    fin = time.time() + seg
    while time.time() < fin:
        c = [n for n in nodos() if 'EditText' in n['c']]
        if len(c) > i: sh(f"input tap {c[i]['x']} {c[i]['y']}"); time.sleep(1); return
    raise Falla('No hay campo para escribir')

def entrar():
    abrir(); time.sleep(5)
    # Un emulador recién encendido a veces ignora la primera apertura. Solo se repite si la app ni arrancó ni se cayó.
    if not sh(f'pidof {PKG}').strip() and PKG not in adb('logcat', '-d', '-b', 'crash'): print('El emulador ignoró la primera apertura'); abrir()
    ver('Conectar', True, 60); campo(); escribir(DESDE); atras(); tocar('Conectar')
    ver('Entrar', True); campo(0); escribir('Recorrido'); atras(); campo(1); escribir('246810'); atras(); tocar('Entrar')
    ver('Música', True, 60)
def musica(): abrir(); tocar('Música', seg=60, ultimo=True); ver('Artistas', True)

def t_musica():
    musica(); foto('musica')
    tocar('Playlists'); tocar('Lista de prueba'); ver('Tema 7'); foto('playlist'); atras() # vuelve a la lista de Música
    tocar('Artistas'); tocar('Artista 7'); ver('Album 7'); foto('artista'); atras()
    tocar('Álbumes'); tocar('Album 7'); ver('Tema 7-1'); foto('album'); tocar('Reproducir', False); time.sleep(6); foto('sonando')
    if 'state=PLAYING' not in sh('dumpsys media_session') and 'state=3' not in sh('dumpsys media_session'): raise Falla('No empezó a sonar')
    atras(); atras(); tocar('Canciones'); ver('Tema 7-'); foto('canciones'); vivo()
def t_tv():
    abrir(); tocar('TV', seg=60); ver('Pelicula'); foto('tv'); tocar('Películas'); ver('Pelicula'); foto('peliculas')
    tocar('Series'); tocar('Serie 1', False); ver('20 episodios'); foto('serie'); vivo()
def t_pelicula():
    abrir(); tocar('TV', seg=60); ver('Pelicula'); campo(); escribir('Pelicula 1234'); atras(); tocar('Pelicula 1234', sin='EditText') # el afiche; el nombre de abajo no abre
    ver('Reproducir', False); foto('pelicula'); tocar('Reproducir', False); time.sleep(12); foto('video'); vivo()
def t_buscar():
    musica(); campo(); escribir('Tema 1100-3'); atras(); ver('Tema 1100-3', clase='TextView'); foto('buscar'); vivo()

def arranque():
    """Hasta ver la lista de Música. El vistazo a la pantalla tarda entre 1 y 2 s: sirve para comparar, no como tiempo exacto."""
    registro(); t = time.time(); abrir()
    while not any(n['t'] == 'Música' for n in nodos()):
        if time.time() - t > 90: raise Falla('No abrió')
    ms = (time.time() - t) * 1000; time.sleep(6)
    m = re.search(r'TOTAL(?: PSS)?:?\s+(\d+)', sh(f'dumpsys meminfo {PKG}')); r = registro()
    return ms, int(m[1]) / 1024 if m else 0, len(r), sum(x['bytes'] for x in r) / 1024, sum(x['bytes'] for x in r if x['path'].startswith('/api/library')) / 1024

def main():
    ahora, antes = sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else None
    srv, ok, medidas = servidor(), True, {}
    try:
        adb('wait-for-device'); sh('settings put global window_animation_scale 0; settings put global transition_animation_scale 0; settings put global animator_duration_scale 0')
        for nombre, apk in (('antes', antes), ('ahora', ahora)):
            if not apk: continue
            print('instalar', nombre, adb('install', '-r', apk, timeout=180).strip().splitlines()[-1:])
            sh(f'pm grant {PKG} android.permission.POST_NOTIFICATIONS') # si no, el aviso sale al sonar y se come un «atrás»
            if nombre == 'antes' or not antes: entrar()
            medidas[nombre] = [arranque() for _ in range(5)][1:]
        registro()
        for f in (t_musica, t_tv, t_pelicula, t_buscar):
            try: f(); print('OK  ', f.__name__)
            except Exception as e: ok = False; print('FALLA', f.__name__, str(e)[:3500])
        json.dump(registro(), open(f'{OUT}/registro.json', 'w'))
        ok = subprocess.run([sys.executable, f'{AQUI}/revisar.py', f'{OUT}/registro.json']).returncode == 0 and ok
    except Falla as e: ok = False; print('FALLA', e)
    finally: srv.terminate(); srv.wait()
    print('versión  ms hasta ver Música  memoria MB  pedidos  kB totales  kB biblioteca (medianas de 4)')
    for k, v in medidas.items(): print(k, *(f'{statistics.median(c):.1f}' for c in zip(*v)))
    for f in sorted(os.listdir(OUT)):
        if f.endswith('.png'):
            j = subprocess.run(['convert', f'{OUT}/{f}', '-resize', '260x560', '-quality', '40', 'jpg:-'], capture_output=True).stdout
            if j: print('CAPTURA', f[:-4], base64.b64encode(j).decode())
    sys.exit(0 if ok else 1)
main()
