# Llave de firma de la app Android

La app Android/Fire TV se firma en GitHub Actions (`android.yml`) con dos secretos del repositorio:
`ANDROID_KEYSTORE_B64` y `ANDROID_KEYSTORE_PASSWORD` (alias `ticovibes`).

Antes había un flujo que armaba la llave en GitHub y la dejaba como archivo descargable. Como el repositorio
es público, cualquiera con cuenta de GitHub la podía bajar ese día (auditoría de seguridad n.º 1). Se quitó.

## Hacer una llave nueva (en la Mac, sin instalar nada)

**1.** Abre la app **Terminal**, pega todo esto y toca Enter:

```sh
mkdir -p ~/TicoVibes-llave && cd ~/TicoVibes-llave && PW=$(openssl rand -hex 16) && openssl req -x509 -newkey rsa:4096 -nodes -keyout llave.pem -out certificado.pem -days 36500 -subj "/CN=TicoVibes/O=El Perezoso Digital/C=CR" 2>/dev/null && openssl pkcs12 -export -inkey llave.pem -in certificado.pem -name ticovibes -out ticovibes.p12 -passout pass:$PW -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES && printf '%s' "$PW" > contrasena.txt && base64 -i ticovibes.p12 | tr -d '\n' | pbcopy && echo "LISTO: la llave quedó copiada"
```

**2.** Abre https://github.com/elperezosodigital/Streaming/settings/secrets/actions → lápiz de
`ANDROID_KEYSTORE_B64` → borra lo que haya, pega (⌘V) → **Update secret**.

**3.** En la Terminal pega esto y Enter: `pbcopy < ~/TicoVibes-llave/contrasena.txt`

**4.** En GitHub, lápiz de `ANDROID_KEYSTORE_PASSWORD` → pega (⌘V) → **Update secret**.

**5.** Guarda la carpeta `TicoVibes-llave` de tu Mac en un lugar seguro (sin ella no se puede actualizar la app).
No la subas a GitHub.

**6.** GitHub → Actions → **App Android (TicoVibes)** → **Run workflow**, para sacar la app con la llave nueva.

**7.** En cada celular, tablet y Fire TV: desinstala TicoVibes una vez e instálalo de nuevo desde
`https://ticovibes.hernanshic.com/apps` (o `/tv` en el Fire TV). Después se actualiza solo como siempre.
