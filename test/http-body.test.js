'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { readBody, rejectBody, DRAIN_MAX } = require('../src/http-body');
function pair(length) {
  const req = new EventEmitter(), res = new EventEmitter();
  req.headers = length == null ? {} : { 'content-length': String(length) };
  req.complete = false; req.res = res;
  req.resume = () => { req.resumed = true; };
  req.destroy = () => { req.destroyed = true; };
  res.writeHead = (status, headers) => { res.statusCode = status; res.headers = headers; res.headersSent = true; };
  res.end = (text, cb) => { res.body = JSON.parse(text); if (cb) cb(); };
  return { req, res };
}

test('JSON normal y JSON inválido preservan contrato', async () => {
  for (const [input, expected] of [['{"t":5}', {t:5}], ['[[[', {}], ['null', {}]]) {
    const {req} = pair(Buffer.byteLength(input));
    const p = readBody(req);
    req.emit('data', Buffer.from(input)); req.emit('end');
    assert.deepEqual(await p, expected);
  }
});

test('cuerpo gigante declarado se descarta sin copiar y recibe 413 antes de cerrar', async () => {
  const {req,res} = pair(3*1024*1024);
  let handled = false;
  readBody(req).then(() => { handled = true; });
  assert.equal(req.resumed, true);
  req.emit('data', Buffer.alloc(1024));
  assert.equal(res.statusCode, undefined);
  req.complete = true; req.emit('end');
  assert.equal(res.statusCode, 413);
  assert.equal(res.headers.Connection, 'close');
  assert.equal(req.destroyed, undefined);
  await Promise.resolve();
  assert.equal(handled, false);
  assert.equal(req.listenerCount('data'), 0);
});

test('cuerpo chunked que excede límite se descarta hasta fin y no se entrega al handler', () => {
  const {req,res} = pair();
  readBody(req);
  req.emit('data', Buffer.alloc(100001));
  assert.equal(req.resumed, true);
  req.complete = true; req.emit('end');
  assert.equal(res.statusCode, 413);
  assert.equal(req.destroyed, undefined);
});

test('cuerpo declarado superior al drenaje máximo y timeout 408 se cortan de inmediato', () => {
  const giant = pair(DRAIN_MAX + 1);
  rejectBody(giant.req, giant.res, 413, 'grande');
  assert.equal(giant.res.statusCode, 413);
  assert.equal(giant.req.destroyed, true);
  const idle = pair(20);
  rejectBody(idle.req, idle.res, 408, 'incompleto');
  assert.equal(idle.res.statusCode, 408);
  assert.equal(idle.req.destroyed, true);
});

test('un cliente que no termina el cuerpo grande se cierra al vencer el drenaje acotado', async () => {
  const {req,res} = pair(3 * 1024 * 1024);
  const { DRAIN_MS } = require('../src/http-body');
  rejectBody(req,res,413,'grande');
  await new Promise(resolve => setTimeout(resolve,DRAIN_MS + 30));
  assert.equal(res.statusCode,413);
  assert.equal(req.destroyed,true);
  assert.equal(req.listenerCount('data'),0);
});
