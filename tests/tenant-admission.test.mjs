import test from 'node:test';
import assert from 'node:assert/strict';
import { createTenantPool, MAX_GUEST_BYTES } from '../src/tenant-pool.js';
class Worker {
  static all = [];
  constructor() { Worker.all.push(this); }
  postMessage(payload) { this.payload = payload; }
  terminate() {}
  reply() { this.onmessage({data: {ok:true}}); }
}
test('bounds, brands, storage and deadlines checked before Worker construction', () => {
  const pool = createTenantPool({WorkerImpl: Worker});
  let hooks = 0;
  const trap = () => { hooks++; throw Error('hook'); };
  const detached = new Uint8Array(8);
  structuredClone(detached.buffer, {transfer:[detached.buffer]});
  const invalid = [null, {}, new Int8Array(8), new Uint8Array(7), new Uint8Array(MAX_GUEST_BYTES+1), new SharedArrayBuffer(8), new Uint8Array(new SharedArrayBuffer(8)), detached, Object.create(Uint8Array.prototype), new Proxy(new Uint8Array(8), {get:trap}), new DataView(new ArrayBuffer(8)), new Proxy(new ArrayBuffer(8), {get:trap})];
  if (Object.getOwnPropertyDescriptor(ArrayBuffer.prototype,'resizable')) {
    const rab = new ArrayBuffer(8, {maxByteLength:16}); invalid.push(rab,new Uint8Array(rab));
  }
  for (const value of invalid) assert.throws(()=>pool.run('a',value), /E_GUEST_BYTES/);
  for (const value of [0,-1,0.5,NaN,Infinity,2147483648]) assert.throws(()=>pool.run('a',new Uint8Array(8),value),/deadline/);
  assert.equal(hooks,0); assert.equal(Worker.all.length,0); assert.equal(pool.count,0);
  console.log('rejected admission controls='+ (invalid.length+6));
});
test('copy only admitted subview and ignore shadowed accessors', async () => {
  const pool = createTenantPool({WorkerImpl: Worker}); let hooks=0,cases=0;
  const trap=()=>{hooks++;throw Error('hook');};
  for(const n of [8,9,64,1024,MAX_GUEST_BYTES]) {
    const large=new Uint8Array(MAX_GUEST_BYTES+17); const view=large.subarray(11,11+n); view.fill(42);
    for(const k of ['buffer','byteLength','length','constructor',Symbol.iterator,Symbol.toStringTag]) Object.defineProperty(view,k,{get:trap});
    const p=pool.run('a',view); const w=Worker.all.at(-1); view.fill(0);
    assert.equal(w.payload.wasm.byteLength,n); assert.equal(w.payload.wasm.buffer.byteLength,n); assert.ok(w.payload.wasm.every(v=>v===42)); w.reply(); await p; cases++;
  }
  const raw=new ArrayBuffer(8); new Uint8Array(raw).fill(7); const p=pool.run('a',raw); new Uint8Array(raw).fill(0); const w=Worker.all.at(-1); assert.deepEqual([...w.payload.wasm],Array(8).fill(7));w.reply();await p;cases++;
  assert.equal(hooks,0); assert.equal(pool.count,0); console.log('bounded snapshot cases='+cases+' hooks='+hooks);
});
