# Salud de los discos

En **⚙ Bibliotecas → Recursos del server** está la sección **Salud de los discos**. TicoVibes revisa cada hora
(y al minuto de arrancar, o cuando tocas **Revisar ahora**):

- **Espacio**: cada disco donde hay bibliotecas o donde está `C:\TicoVibes\data`.
  - 🟡 *Casi lleno*: menos de 10 GB libres o menos del 5 %.
  - 🔴 *Lleno*: menos de 2 GB libres.
- **Salud**: cada disco físico de la PC, con lo que reportan Windows y el propio disco (SMART):
  - 🔴 Windows lo marca dañado, SMART avisa que va a fallar, hay sectores que no se pueden leer, errores sin corregir,
    el SSD está gastado al 90 % o más, o se queda sin celdas de repuesto.
  - 🟡 Windows le pone advertencia, el disco ya reemplazó sectores dañados, desgaste del 80 %, o más de 70 °C.

## Qué hace y qué NO hace

- **Solo lee.** Usa `Get-PhysicalDisk` y `Get-StorageReliabilityCounter` de Windows, y `smartctl -a -n standby`
  si está instalado. No lanza pruebas SMART, no formatea, no monta ni desmonta, y no escribe nada en los discos.
  Lo único que guarda es `C:\TicoVibes\data\discos.json` (qué avisos ya se mandaron).
- Si un disco está dormido, **no lo despierta**: lo lee en la próxima revisión.
- **Nunca dice que un disco está sano.** Si no reporta fallas dice «sin fallas reportadas», que no garantiza nada.
  Si Windows no da la salud de un disco (pasa mucho con discos por USB), dice que no se sabe.

## Avisos por correo

Si algo aparece o empeora, se manda un correo a **cada administrador que tenga correo en su perfil**, con Resend
(el mismo correo que recupera contraseñas: ver `correo-resend.md`). Lo que sigue igual se recuerda una vez por
semana. Si el correo no está configurado, el aviso igual sale en la pantalla.

## Leer más datos de discos por USB (opcional)

Windows casi nunca da la temperatura, el desgaste ni los errores de un disco por USB. **smartmontools** (gratis,
de código abierto) sí puede con la mayoría de estuches USB. Para instalarlo, en PowerShell como administrador:

```powershell
winget install --id smartmontools.smartmontools -e
```

TicoVibes lo encuentra solo en `C:\Program Files\smartmontools\bin\smartctl.exe` (o en `C:\TicoVibes\data\bin\`).
No hace falta reiniciar nada: se usa desde la próxima revisión.
