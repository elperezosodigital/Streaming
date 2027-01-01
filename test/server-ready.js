// No confundir logs de herramientas «listo» con el puerto HTTP ya abierto.
'use strict';
function waitReady(process, timeout=30000) {
  return new Promise((resolve,reject)=>{
    let tail='';
    function cleanup(){clearTimeout(timer);process.stdout.off('data',read);process.off('exit',exit);process.off('error',error);}
    function finish(err){cleanup();if(err)reject(err);else resolve();}
    function error(err){finish(err);}
    function exit(code,signal){finish(Error('Servidor terminó antes de escuchar: '+(signal||code)));}
    function read(chunk){tail=(tail+String(chunk)).slice(-4096);if(/TicoVibes listo: abre http:\/\/localhost:\d+/.test(tail))finish();}
    const timer=setTimeout(()=>finish(Error('El servidor no anunció su puerto')),timeout);
    process.stdout.on('data',read);process.once('exit',exit);process.once('error',error);
    if(process.exitCode!==null)exit(process.exitCode);
  });
}
module.exports={waitReady};
