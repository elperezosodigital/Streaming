"""Revisa lo que pidió la app durante el recorrido: nada de bajar la biblioteca completa ni errores del servidor."""
import json, sys, time
from urllib.parse import urlsplit, parse_qs
rows = json.load(open(sys.argv[1]))
full = [r for r in rows if urlsplit(r['path']).path == '/api/library' and 'view' not in parse_qs(urlsplit(r['path']).query)]
bad = [r for r in rows if r['status'] >= 500]
views = {}
for r in rows:
    v = parse_qs(urlsplit(r['path']).query).get('view')
    if v and r['path'].startswith('/api/library'): views[v[0]] = views.get(v[0], 0) + 1
refused = [r for r in rows if r['path'].startswith('/api/library') and r['status'] in (400, 404)]
stream = [r for r in rows if r['path'].startswith(('/stream/', '/hls/'))]
print(f'{len(rows)} pedidos; consultas por pantalla: {views}; reproducción: {len(stream)}')
slow = sorted((r for r in rows if r['espera'] >= 1000), key=lambda r: -r['espera'])
print('más lentos en responder:', [(r['espera'], time.strftime('%H:%M:%S', time.gmtime(r['ms'] / 1000)), r['status'], r['path'][:70]) for r in slow[:25]])
ok = True
def check(cond, text):
    global ok
    print(('OK  ' if cond else 'FALLA  ') + text); ok = ok and cond
check(not full, f'nunca pidió la biblioteca completa ({len(full)}) {[(r["status"], r["bytes"], r["path"][:80]) for r in full[:4]]}')
check(not refused, f'ninguna consulta rechazada {[(r["status"], r["path"][:120]) for r in refused[:5]]}')
check(not bad, f'sin errores 5xx {[(r["status"], r["path"][:80]) for r in bad[:5]]}')
check(views.get('home', 0) > 0, 'abrió con la portada')
sent = [r for r in stream if r['bytes'] > 0 and r['status'] in (200, 206)]
check(any(r['tipo'].startswith('audio/') for r in sent), 'recibió audio para reproducir la canción')
check(any(r['tipo'].startswith('video/') or r['path'].startswith('/hls/') for r in sent), f"recibió video para reproducir la película {sorted({r['tipo'] for r in sent})}")
sys.exit(0 if ok else 1)
