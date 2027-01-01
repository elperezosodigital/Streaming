// No confundir logs de herramientas «listo» con el puerto HTTP ya abierto.
'use strict';
function boundHomePort(log) {
  const match = /TicoVibes listo: abre http:\/\/localhost:(\d+) en tu navegador/.exec(String(log));
  const port = match && Number(match[1]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('No se anunció un puerto HTTP válido');
  return port;
}
function waitReady(process, timeout=60000, publicPort=false) {
  return new Promise((resolve,reject)=>{
    let tail='', log='', home=false, pub=false, completed=false;
    function cleanup(){clearTimeout(timer);process.stdout.off('data',read);process.off('exit',exit);process.off('error',error);}
    function finish(err){if(completed)return;completed=true;cleanup();if(err)reject(err);else resolve(log);}
    function error(err){finish(err);}
    function exit(code,signal){finish(Error('Servidor terminó antes de escuchar: '+(signal||code)));}
    function read(chunk){log=(log+String(chunk)).slice(-65536);tail=(tail+String(chunk)).slice(-4096);home=home||/TicoVibes listo: abre http:\/\/localhost:\d+ en tu navegador/.test(tail);pub=pub||/Puerto público .*http:\/\/127\.0\.0\.1:\d+/.test(tail);if(home&&(!publicPort||pub))finish();}
    const timer=setTimeout(()=>finish(Error('El servidor no anunció su puerto')),timeout);
    process.stdout.on('data',read);process.once('exit',exit);process.once('error',error);
    if(process.exitCode!==null||process.signalCode)exit(process.exitCode,process.signalCode);
  });
}
module.exports={waitReady,boundHomePort};
