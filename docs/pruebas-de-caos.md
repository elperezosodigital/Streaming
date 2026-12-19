# Pruebas de caos y de velocidad

Dos programas que intentan romper el servidor a propósito. No tocan nada real: arman una biblioteca de mentira
en una carpeta temporal y arrancan ahí un servidor propio.

```
node scripts/caos/caos.js     # 36 maneras de romperlo: pedidos mal hechos, discos, mucha gente, apagones
node scripts/caos/fuzz.js     # 12 100 pedidos sin sentido a todas las rutas
```

Con `SRC=/otra/copia` prueban otra versión del código (por ejemplo la anterior, para comparar) y con
`--json archivo` guardan el resultado.

Lo que se encontró y se arregló en diciembre de 2026 quedó además como pruebas fijas en
`test/robustez.test.js` (corren con `npm test`).

## Cómo se guarda lo ya armado

- **Biblioteca** (`/api/library`): lo pesado (títulos y series) se arma una vez por persona y se guarda
  (`src/memo.js`). Se vuelve a armar cuando cambia cualquier almacén de datos que afecte la biblioteca, cuando
  alguien hace un cambio (pedidos que no son GET), cuando cambia el estado del escaneo, o a los 30 segundos.
  Guardar el avance de una película no la bota. La respuesta lleva una huella (ETag): si la app ya tiene esa
  misma, se contesta 304 y no se manda nada.
- **Página web** (`public/`): cada archivo queda en memoria ya comprimido (brotli y gzip) y con ETag
  (`src/estaticos.js`). Si el archivo cambia en el disco, se vuelve a leer.
- **Datos** (`src/store.js`): cada guardado va primero a un temporal, se asegura en el disco y reemplaza al
  bueno; queda además una copia anterior (`.bak`). Si un archivo aparece dañado al arrancar, se usa la copia
  anterior y el dañado se aparta como `.danado-<fecha>`.
