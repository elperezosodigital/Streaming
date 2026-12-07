# Llave de firma de la app Android

La app Android/Fire TV se firma en GitHub Actions (`android.yml`) con dos secretos del repositorio:
`ANDROID_KEYSTORE_B64` y `ANDROID_KEYSTORE_PASSWORD` (alias `ticovibes`).

Antes había un flujo "Crear llave de firma Android" que armaba la llave en GitHub y la dejaba como
archivo descargable de la corrida. Como el repositorio es público, ese archivo lo podía bajar cualquiera
con cuenta de GitHub mientras existía (auditoría de seguridad n.º 1). Ese flujo se quitó.

## Si hace falta una llave nueva: hacerla en la Mac

Necesita Java (`keytool`). En la Terminal:

```sh
mkdir -p ~/TicoVibes-llave && cd ~/TicoVibes-llave
PW=$(openssl rand -base64 24 | tr -d '/+=' | cut -c1-24)
keytool -genkeypair -keystore ticovibes.jks -alias ticovibes -keyalg RSA -keysize 4096 \
  -validity 36500 -storepass "$PW" -keypass "$PW" -dname "CN=TicoVibes, O=El Perezoso Digital, C=CR"
base64 -i ticovibes.jks | pbcopy   # copia ANDROID_KEYSTORE_B64
```

1. GitHub → Streaming → Settings → Secrets and variables → Actions → `ANDROID_KEYSTORE_B64` → Update, pegar.
2. `printf '%s' "$PW" | pbcopy` y actualizar `ANDROID_KEYSTORE_PASSWORD` igual.
3. Guardar `ticovibes.jks` y la contraseña en un lugar seguro (no en el repositorio).

Una llave nueva obliga a desinstalar la app una vez en cada aparato y volver a instalarla.
