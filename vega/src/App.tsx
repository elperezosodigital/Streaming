// TicoVibes para Fire TV con Vega OS.
// La app de tele es la página /tele/ del propio servidor (la misma de Samsung y LG):
// así cada arreglo llega a la tele sin volver a publicar en la tienda de Amazon.
// Aquí solo se pide la dirección del servidor, se abre esa página y se maneja el Atrás.
import {WebView} from '@amazon-devices/webview';
import type {
  WebViewErrorEvent,
  WebViewHttpErrorEvent,
  WebViewMessageEvent,
} from '@amazon-devices/webview/dist/types/WebViewTypes';
import {
  BackHandler,
  useHideSplashScreenCallback,
  usePreventHideSplashScreen,
} from '@amazon-devices/react-native-kepler';
import * as React from 'react';
import {useCallback, useEffect, useRef, useState} from 'react';
import {StyleSheet, View} from 'react-native';
import {
  buscarServidor,
  guardarServidor,
  paginaTele,
  servidorGuardado,
} from './servidor';

const LOCAL = 'file:///pkg/assets/index.html';

type Pantalla =
  | {tipo: 'local'; modo: 'cargando' | 'nuevo' | 'error' | 'menu'; servidor?: string}
  | {tipo: 'tele'; servidor: string; vez: number};

function urlLocal(modo: string, servidor?: string): string {
  const q = new URLSearchParams({modo});
  if (servidor) {
    q.set('servidor', servidor);
  }
  return `${LOCAL}#${q.toString()}`;
}

// Se mete en la página /tele/ antes de que cargue. El Atrás del control llega a la página
// (allowSystemKeyEvents) como Escape / 27. Si la página ya está en su pantalla principal
// (window.ticoBack() devuelve false), avisamos a la app para mostrar el menú de salir.
const PUENTE = `(function(){
  if (location.protocol === 'file:') return;
  function aviso(o){ try { window.ReactNativeWebView.postMessage(JSON.stringify(o)); } catch(e){} }
  function esAtras(e){
    var k = e.key || '';
    return e.keyCode === 27 || e.keyCode === 8 || k === 'Escape' || k === 'GoBack' || k === 'Back' || k === 'BrowserBack';
  }
  window.addEventListener('keydown', function(e){
    if (!esAtras(e)) return;
    var t = e.target;
    if (e.keyCode === 8 && t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    var manejo = false;
    try { manejo = typeof window.ticoBack === 'function' ? !!window.ticoBack() : false; } catch(err) {}
    if (!manejo) aviso({tipo:'inicio'});
  }, true);
  window.addEventListener('error', function(ev){ aviso({tipo:'log', texto: String(ev.message || ev)}); });
})(); true;`;

export const App = () => {
  usePreventHideSplashScreen();
  const ocultarSplash = useHideSplashScreenCallback();
  const splashFuera = useRef(false);
  const web = useRef<any>(null);
  const intento = useRef(0);
  const [pantalla, setPantalla] = useState<Pantalla>({
    tipo: 'local',
    modo: 'cargando',
  });

  const quitarSplash = useCallback(() => {
    if (!splashFuera.current) {
      splashFuera.current = true;
      ocultarSplash();
    }
  }, [ocultarSplash]);

  const conectar = useCallback(async (escrito: string) => {
    const id = ++intento.current;
    setPantalla({tipo: 'local', modo: 'cargando', servidor: escrito});
    let url;
    try { url = await buscarServidor(escrito); } catch { url = undefined; }
    if (id !== intento.current) return;
    if (url) {
      try { await guardarServidor(url); } catch { /* puede entrar aunque falle el almacenamiento */ }
      if (id !== intento.current) return;
      setPantalla({tipo: 'tele', servidor: url, vez: Date.now()});
    } else {
      setPantalla({tipo: 'local', modo: 'error', servidor: escrito});
    }
  }, []);

  // Al abrir: si ya hay servidor guardado, entrar directo.
  useEffect(() => {
    (async () => {
      const guardado = await servidorGuardado();
      if (guardado) {
        conectar(guardado);
      } else {
        setPantalla({tipo: 'local', modo: 'nuevo'});
      }
    })();
  }, [conectar]);

  const alMensaje = useCallback(
    (e: WebViewMessageEvent) => {
      let m: any = null;
      try {
        m = JSON.parse(e.nativeEvent.data);
      } catch {
        return;
      }
      if (!m || typeof m.tipo !== 'string') {
        return;
      }
      const servidor =
        pantalla.tipo === 'tele' ? pantalla.servidor : pantalla.servidor;
      switch (m.tipo) {
        case 'conectar':
          conectar(String(m.servidor || ''));
          break;
        case 'inicio': // Atrás en la pantalla principal de la tele
          intento.current++;
          setPantalla({tipo: 'local', modo: 'menu', servidor});
          break;
        case 'volver':
          if (servidor) {
            conectar(servidor);
          }
          break;
        case 'salir':
          BackHandler.exitApp();
          break;
        case 'log':
          console.warn('[tele]', m.texto);
          break;
      }
    },
    [conectar, pantalla],
  );

  // Si el servidor no contesta a mitad de camino, volver a la pantalla de conexión.
  const fallo = useCallback(
    (descripcion: string) => {
      console.error('[TicoVibes] no cargó la tele:', descripcion);
      if (pantalla.tipo === 'tele') {
        setPantalla({tipo: 'local', modo: 'error', servidor: pantalla.servidor});
      }
    },
    [pantalla],
  );

  const fuente =
    pantalla.tipo === 'tele'
      ? paginaTele(pantalla.servidor)
      : urlLocal(pantalla.modo, pantalla.servidor);

  return (
    <View style={estilos.fondo}>
      <WebView
        key={pantalla.tipo === 'tele' ? `tele-${pantalla.vez}` : `local-${pantalla.modo}`}
        ref={web}
        style={estilos.web}
        source={{uri: fuente}}
        allowSystemKeyEvents
        allowsDefaultMediaControl
        domStorageEnabled
        hasTVPreferredFocus
        javaScriptEnabled
        mediaPlaybackRequiresUserAction={false}
        mixedContentMode="compatibility"
        injectedJavaScriptBeforeContentLoaded={PUENTE}
        onMessage={alMensaje}
        onLoad={quitarSplash}
        onError={({nativeEvent}: WebViewErrorEvent) => {
          quitarSplash();
          fallo(`${nativeEvent.code} ${nativeEvent.description}`);
        }}
        onHttpError={({nativeEvent}: WebViewHttpErrorEvent) => {
          if (nativeEvent.isMainFrame && nativeEvent.statusCode >= 500) {
            fallo(`HTTP ${nativeEvent.statusCode}`);
          }
        }}
      />
    </View>
  );
};

const estilos = StyleSheet.create({
  fondo: {flex: 1, backgroundColor: '#0b0b0f'},
  web: {flex: 1, backgroundColor: '#0b0b0f'},
});
