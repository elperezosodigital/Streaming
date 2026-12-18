// Dirección del servidor de TicoVibes: cómo se escribe, se prueba y se guarda.
import AsyncStorage from '@amazon-devices/react-native-async-storage__async-storage';

const CLAVE = 'ticovibes.servidor';

export async function servidorGuardado(): Promise<string | null> {
  try {
    return await AsyncStorage.getItem(CLAVE);
  } catch {
    return null;
  }
}

export async function guardarServidor(url: string): Promise<void> {
  try {
    await AsyncStorage.setItem(CLAVE, url);
  } catch {
    // Si no se puede guardar, se vuelve a pedir la próxima vez.
  }
}

const IP = /^\d{1,3}(\.\d{1,3}){3}$/;

/**
 * Lo que la persona escribió -> direcciones a probar, en orden.
 * "192.168.1.223" -> http://192.168.1.223:8080
 * "server-ticovibes" -> http://server-ticovibes:8080
 * "musica.midominio.com" -> https://musica.midominio.com, luego http://musica.midominio.com:8080
 */
export function candidatos(escrito: string): string[] {
  let t = (escrito || '').trim().replace(/\s+/g, '');
  if (!t) {
    return [];
  }
  t = t.replace(/\/+$/, '').replace(/\/tele$/i, '');
  if (/^https?:\/\//i.test(t)) {
    return [t];
  }
  const host = t.split('/')[0];
  const conPuerto = /:\d+$/.test(host);
  const nombre = host.replace(/:\d+$/, '');
  if (conPuerto) {
    return [`http://${t}`, `https://${t}`];
  }
  if (IP.test(nombre) || !nombre.includes('.')) {
    return [`http://${t}:8080`, `http://${t}`];
  }
  return [`https://${t}`, `http://${t}:8080`, `http://${t}`];
}

/** Responde algo el servidor de TicoVibes en esa dirección? */
export async function contesta(url: string, ms = 6000): Promise<boolean> {
  const ctl = new AbortController();
  const reloj = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(`${url}/api/setup`, {signal: ctl.signal});
    // Cualquier respuesta del servidor sirve (200, 401...). Un 404 de otra cosa no.
    return r.status !== 404 && r.status < 500;
  } catch {
    return false;
  } finally {
    clearTimeout(reloj);
  }
}

/** Prueba cada forma de la dirección y devuelve la primera que contesta. */
export async function buscarServidor(escrito: string): Promise<string | null> {
  for (const url of candidatos(escrito)) {
    if (await contesta(url)) {
      return url;
    }
  }
  return null;
}

export function paginaTele(servidor: string): string {
  return `${servidor}/tele/?app=vega`;
}
