import test from 'node:test';
import assert from 'node:assert/strict';
import { createTenantPool, MAX_BROWSER_TENANTS } from '../src/tenant-pool.js';
import { createWorkerTask } from '../src/worker-task.js';

const guest = () => new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
function harness() {
  const workers = [];
  class Worker {
    constructor(url) { this.url = url; this.terminations = 0; workers.push(this); }
    postMessage(payload) { this.payload = payload; }
    terminate() { this.terminations++; if (this.fail) throw new Error('termination failed'); }
    reply(value) { this.onmessage?.({ data: value }); }
  }
  return { workers, pool: createTenantPool({ WorkerImpl: Worker }) };
}

test('uncertain termination retains tenant identity and capacity', async () => {
  const { pool, workers } = harness();
  const bad = pool.run('a', guest()), good = pool.run('b', guest());
  workers[0].fail = true;
  const stale = workers[0].onmessage;
  assert.equal(pool.cancel('a'), true);
  await assert.rejects(bad, /E_WORKER_TERMINATION/);
  assert.equal(pool.count, 2);
  assert.equal(pool.quarantinedCount, 1);
  assert.throws(() => pool.run('a', guest()), /E_TENANT_BUSY/);
  stale({ data: 'stale' });
  assert.equal(workers[1].terminations, 0);
  workers[1].reply(42);
  assert.equal(await good, 42);
  assert.equal(pool.count, 1);
  assert.equal(workers[0].terminations, 1);
  assert.equal(pool.cancel('a'), false);
  pool.close();
});

test('four quarantined slots cannot be recycled under new names', async () => {
  const { pool, workers } = harness();
  for (let i = 0; i < MAX_BROWSER_TENANTS; i++) {
    const pending = pool.run('t' + i, guest());
    workers[i].fail = true;
    workers[i].reply(i);
    await assert.rejects(pending, /E_WORKER_TERMINATION/);
  }
  assert.equal(pool.count, MAX_BROWSER_TENANTS);
  assert.equal(pool.quarantinedCount, MAX_BROWSER_TENANTS);
  assert.throws(() => pool.run('extra', guest()), /E_TENANT_LIMIT/);
  assert.equal(workers.length, MAX_BROWSER_TENANTS);
  pool.close();
  assert.equal(pool.count, MAX_BROWSER_TENANTS);
  assert.throws(() => pool.run('later', guest()), /E_TENANT_CLOSED/);
});

test('confirmed browser-style cleanup releases slot; byte snapshot is independent', async () => {
  const { pool, workers } = harness();
  const bytes = guest();
  const pending = pool.run('a', bytes);
  bytes[1] = 0;
  assert.equal(workers[0].payload.wasm[1], 97);
  assert.match(String(workers[0].url), /runner-worker\.js$/);
  workers[0].reply(42);
  assert.equal(await pending, 42);
  assert.equal(pool.count, 0);
  const retry = pool.run('a', guest());
  pool.close();
  await assert.rejects(retry, /cancelled/);
  assert.equal(pool.count, 0);
});

test('invalid guest bytes, tenant IDs and deadlines allocate no workers', () => {
  const { pool, workers } = harness();
  for (const bytes of [null, new Uint8Array(), new Uint8Array((1 << 20) + 1), new Uint8Array(new SharedArrayBuffer(8))]) {
    assert.throws(() => pool.run('a', bytes), TypeError);
  }
  for (const id of ['', 'a b', 'x'.repeat(65)]) assert.throws(() => pool.run(id, guest()), /invalid tenant id/);
  for (const deadline of [0, 1.5, 60001, Infinity]) assert.throws(() => pool.run('a', guest(), deadline), RangeError);
  assert.equal(workers.length, 0);
  pool.close();
});

test('timer cleanup failure cannot prevent termination or settlement', async () => {
  let worker;
  class Worker {
    constructor() { worker = this; this.terminations = 0; }
    postMessage() {}
    terminate() { this.terminations++; }
  }
  const task = createWorkerTask({ WorkerImpl: Worker, setTimer: () => 1, clearTimer: () => { throw new Error('timer cleanup'); } });
  const pending = task.request('./worker.js', {}, 100);
  worker.onmessage({ data: 42 });
  await assert.rejects(pending, /E_WORKER_CLEANUP/);
  assert.equal(worker.terminations, 1);
  assert.equal(task.quarantined, false);
});

test('handler installation failure still terminates and settles', async () => {
  let worker;
  class Worker {
    constructor() { worker = this; this.terminations = 0; }
    set onmessage(_) { throw new Error('handler setup'); }
    postMessage() { assert.fail('must not send'); }
    terminate() { this.terminations++; }
  }
  const task = createWorkerTask({ WorkerImpl: Worker });
  await assert.rejects(task.request('./worker.js', {}, 100), /E_WORKER_CLEANUP/);
  assert.equal(worker.terminations, 1);
  assert.equal(task.quarantined, false);
});

test('unexpected async termination receipt fails closed without unhandled rejection', async () => {
  let worker;
  class Worker {
    constructor() { worker = this; }
    postMessage() {}
    terminate() { return Promise.reject(new Error('async failure')); }
  }
  const task = createWorkerTask({ WorkerImpl: Worker });
  const pending = task.request('./worker.js', {}, 100);
  worker.onmessage({ data: 42 });
  await assert.rejects(pending, /E_WORKER_TERMINATION/);
  assert.equal(task.quarantined, true);
});
