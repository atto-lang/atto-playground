import test from 'node:test';
import assert from 'node:assert/strict';
import { createTenantPool, MAX_BROWSER_TENANTS } from '../src/tenant-pool.js';
class FakeWorker {
  static all = [];
  constructor(url) { this.url = url; this.terminated = 0; FakeWorker.all.push(this); }
  postMessage(payload) { this.payload = payload; }
  terminate() { this.terminated++; }
  reply(value) { this.onmessage?.({ data: value }); }
}
const wasm = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
test('independent tenants use current runner; stale replies cannot settle siblings', async () => {
  FakeWorker.all = [];
  const pool = createTenantPool({ WorkerImpl: FakeWorker });
  const a = pool.run('a', wasm), b = pool.run('b', wasm);
  const [wa, wb] = FakeWorker.all;
  assert.equal(pool.count, 2);
  assert.ok(wa.url.pathname.endsWith('/runner-worker.js'));
  assert.deepEqual(wa.payload, { wasm });
  const old = wa.onmessage;
  assert.equal(pool.cancel('a'), true); await assert.rejects(a, /cancelled/);
  assert.equal(wa.terminated, 1); assert.equal(wb.terminated, 0);
  const replacement = pool.run('a', wasm); const wc = FakeWorker.all[2];
  old({ data: { value: 'stale' } });
  wb.reply({ value: '42' }); wc.reply({ value: '7' });
  assert.deepEqual(await b, { value: '42' }); assert.deepEqual(await replacement, { value: '7' });
  assert.equal(pool.count, 0); assert.equal(wc.terminated, 1); pool.close();
});
test('bounded capacity, invalid id, duplicate tenant and close', async () => {
  FakeWorker.all = []; const pool = createTenantPool({ WorkerImpl: FakeWorker });
  for (const id of ['', 'bad/id', 'a'.repeat(65), null]) assert.throws(() => pool.run(id, wasm), /invalid tenant/);
  const jobs = Array.from({ length: MAX_BROWSER_TENANTS }, (_, i) => pool.run('t'+i, wasm));
  assert.throws(() => pool.run('t0', wasm), /BUSY/);
  assert.throws(() => pool.run('extra', wasm), /LIMIT/);
  assert.equal(FakeWorker.all.length, MAX_BROWSER_TENANTS);
  const drained = Promise.allSettled(jobs); pool.close(); pool.close();
  assert.ok((await drained).every(x => x.status === 'rejected' && /cancelled/.test(x.reason.message)));
  assert.equal(pool.count, 0); assert.ok(FakeWorker.all.every(w => w.terminated === 1));
  assert.throws(() => pool.run('later', wasm), /CLOSED/);
});
test('construction, submission and deadline failures refund admission', async () => {
  class Broken { constructor() { throw Error('no Worker'); } }
  const broken = createTenantPool({ WorkerImpl: Broken });
  for (let i = 0; i < 2; i++) { await assert.rejects(broken.run('a', wasm), /no Worker/); assert.equal(broken.count, 0); }
  class PostFails extends FakeWorker { postMessage() { throw Error('clone failure'); } }
  const post = createTenantPool({ WorkerImpl: PostFails });
  await assert.rejects(post.run('a', wasm), /clone failure/); assert.equal(post.count, 0);
  const pool = createTenantPool({ WorkerImpl: FakeWorker });
  assert.throws(() => pool.run('a', wasm, 0), /deadline/); assert.equal(pool.count, 0);
  await assert.rejects(pool.run('a', wasm, 5), /deadline exceeded/); assert.equal(pool.count, 0);
  const p = pool.run('a', wasm); FakeWorker.all.at(-1).onmessageerror();
  await assert.rejects(p, /decoded/); assert.equal(pool.count, 0); pool.close();
});
