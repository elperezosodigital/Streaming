"""Separa la voz de la música de una canción con Demucs (htdemucs) para el karaoke de TicoVibes.

Uso:  python separar.py --entrada CANCION --salida CARPETA [--modelo htdemucs] [--hilos N] [--calidad 160k]

Deja en CARPETA dos archivos AAC (.m4a) del mismo largo exacto que la canción:
  instrumental.m4a  (todo menos la voz)   y   voz.m4a  (solo la voz)
Las apps tocan los dos a la vez y la barrita del micrófono sube o baja el volumen de voz.m4a.

Mientras trabaja escribe en la salida estándar líneas «PROGRESO 0.42»; al final «LISTO {json}».
El audio entra y sale por ffmpeg (FFMPEG_PATH o --ffmpeg), así acepta FLAC, ALAC, MP3, Atmos, etc.
Solo usa el procesador: no necesita tarjeta gráfica. No se conecta a internet si el modelo ya está bajado
(el server lo llama con HF_HUB_OFFLINE=1; el instalador lo baja una vez).
"""
import argparse
import json
import os
import subprocess
import sys
import time

SR = 44100


def leer(ffmpeg, ruta):
    """Decodifica a estéreo 44.1 kHz en float32 por tubería (sin archivos temporales)."""
    import numpy as np
    p = subprocess.run([ffmpeg, '-v', 'error', '-nostdin', '-i', ruta, '-map', '0:a:0', '-vn',
                        '-ac', '2', '-ar', str(SR), '-f', 'f32le', '-'],
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if p.returncode != 0 or not p.stdout:
        raise RuntimeError('ffmpeg no pudo leer la canción: ' + p.stderr.decode('utf-8', 'replace')[-400:])
    datos = np.frombuffer(p.stdout, dtype=np.float32)
    datos = datos[: len(datos) // 2 * 2]
    return datos.reshape(-1, 2).T.copy()  # (2, muestras)


def escribir(ffmpeg, audio, destino, calidad):
    """Escribe AAC en .m4a (lo tocan iPhone, Android y Fire TV sin convertir); primero a .part y luego renombra."""
    import numpy as np
    parte = destino + '.part'
    datos = np.ascontiguousarray(audio.T, dtype=np.float32).tobytes()
    p = subprocess.run([ffmpeg, '-v', 'error', '-nostdin', '-y', '-f', 'f32le', '-ar', str(SR), '-ac', '2', '-i', '-',
                        '-c:a', 'aac', '-b:a', calidad, '-movflags', '+faststart', '-f', 'mp4', parte],
                       input=datos, stderr=subprocess.PIPE)
    if p.returncode != 0:
        raise RuntimeError('ffmpeg no pudo guardar ' + os.path.basename(destino) + ': ' +
                           p.stderr.decode('utf-8', 'replace')[-400:])
    os.replace(parte, destino)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--entrada', required=True)
    ap.add_argument('--salida', required=True)
    ap.add_argument('--modelo', default=os.environ.get('TICOVIBES_KARAOKE_MODELO', 'htdemucs'))
    ap.add_argument('--hilos', type=int, default=0)
    ap.add_argument('--calidad', default='160k')
    ap.add_argument('--ffmpeg', default=os.environ.get('FFMPEG_PATH') or 'ffmpeg')
    a = ap.parse_args()

    inicio = time.time()
    import torch
    if a.hilos > 0:
        torch.set_num_threads(a.hilos)
    from demucs.pretrained import get_model
    from demucs.apply import apply_model

    modelo = get_model(a.modelo)
    modelo.eval()
    fuentes = list(modelo.sources)
    if 'vocals' not in fuentes:
        raise RuntimeError('El modelo %s no separa la voz' % a.modelo)

    mezcla = torch.from_numpy(leer(a.ffmpeg, a.entrada))
    largo = mezcla.shape[-1]
    if largo < SR:
        raise RuntimeError('La canción dura menos de un segundo')
    cargado = time.time()

    # Igual que demucs: se normaliza con la media y desviación de la mezcla en mono, y se deshace al final.
    ref = mezcla.mean(0)
    media, desv = ref.mean(), ref.std()
    if float(desv) < 1e-8:
        desv = torch.tensor(1.0)
    x = (mezcla - media) / desv

    n_modelos = len(getattr(modelo, 'models', [modelo]))
    ultimo = [-1.0]

    def avance(d):
        if d.get('state') != 'end':
            return
        hecho = (d.get('model_idx_in_bag', 0) + min(1.0, (d.get('segment_offset', 0) + 1) / largo)) / n_modelos
        if hecho - ultimo[0] >= 0.01:
            ultimo[0] = hecho
            print('PROGRESO %.3f' % min(hecho, 0.99), flush=True)

    with torch.no_grad():
        salida = apply_model(modelo, x[None], shifts=1, split=True, overlap=0.25, progress=False,
                             num_workers=0, callback=avance)[0]
    salida = salida * desv + media
    iv = fuentes.index('vocals')
    voz = salida[iv]
    instrumental = salida.sum(0) - voz
    separado = time.time()

    os.makedirs(a.salida, exist_ok=True)
    escribir(a.ffmpeg, instrumental.numpy(), os.path.join(a.salida, 'instrumental.m4a'), a.calidad)
    escribir(a.ffmpeg, voz.numpy(), os.path.join(a.salida, 'voz.m4a'), a.calidad)

    fin = time.time()
    print('PROGRESO 1.000', flush=True)
    print('LISTO ' + json.dumps({
        'duracion': round(largo / SR, 2),
        'segundos': round(fin - inicio, 1),
        'separar': round(separado - cargado, 1),
        'hilos': torch.get_num_threads(),
        'modelo': a.modelo,
        'torch': torch.__version__,
    }), flush=True)


if __name__ == '__main__':
    try:
        main()
    except Exception as e:  # el server muestra esta línea tal cual
        print('ERROR ' + str(e).replace('\n', ' ')[:500], flush=True)
        sys.exit(1)
