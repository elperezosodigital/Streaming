# Panel de control del administrador

Se abre en la web: **⚙ Bibliotecas → Panel de control** (solo administradores).

- **Ahora mismo**: quién ve o escucha qué, en qué aparato, si está en casa o fuera, y si el server lo está
  convirtiendo (con el motivo: calidad baja, otro idioma de audio o formato que no se reproduce directo).
  **Detener** corta la reproducción, deja un mensaje opcional y no deja retomar ese título por 5 minutos.
  La persona ve el mensaje en la web y le llega un aviso al celular.
- **Reportes de problemas**: cada película o serie tiene **Reportar un problema** (web, iPhone y Android).
  El administrador recibe un aviso; al marcarlo **Resuelto** le llega un aviso a quien lo reportó.
- **Límites por persona**: cuántos videos a la vez y la calidad máxima **fuera de casa** (Tailscale o internet).
  En la Wi-Fi de la casa no hay tope. Las apps esconden las calidades que pasan el tope.
- **Aparatos con la sesión abierta**: se cierran a distancia. Cada quien ve los suyos en **Perfil → Mis aparatos**.
- **Historial**: minutos por día (video y música) de las últimas dos semanas y las últimas reproducciones.
- **Correo semanal**: los domingos desde las 9 a. m. sale «Lo nuevo en TicoVibes» a quien tenga correo
  (no a perfiles infantiles). Si esa semana no entró nada, no sale. Cada quien lo apaga en su Perfil.
  Usa el mismo Resend del link para recuperar la contraseña.
- **Registro de acciones**: entradas, intentos fallidos, bloqueos, usuarios creados o borrados, límites,
  sesiones cerradas y reproducciones detenidas.

Archivos en `data\`: `limites.json`, `historial.json`, `bitacora.json`, `reportes.json`, `boletin.json`
(entran al respaldo nocturno).
