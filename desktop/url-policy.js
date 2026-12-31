// Reglas de navegación e IPC: no comparar URLs por prefijos (example.com.evil.com).
'use strict';
function webUrl(value) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url : null;
  } catch { return null; }
}
function onServer(value, origin, pathPrefix = '/') {
  const url = webUrl(value);
  return !!url && url.origin === origin && url.pathname.startsWith(pathPrefix);
}
module.exports = { webUrl, onServer };
