import test from 'node:test';
import assert from 'node:assert/strict';
import { createExecutionSession } from '../src/execution-session.js';

const guest = () => new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
function harness() {
  const workers = [];
  class Worker {
    constructor(url) { this.url = String(url); this.terminations = 0; workers.push(this); }
    postMessage(payload) { this.payload = payload; }
    terminate() { this.terminations++; if (this.fail) throw new Error('termination failed'); }
    reply(data) { this.onmessage({ data }); }
  }
  return { session: createExecutionSession({ WorkerImpl: Worker }), workers };
}

test('compile then execute use distinct disposable workers without overlap', async () => {
  const { session, workers } = harness();
  const compiled = session.compile('return 42', 1000);
  assert.match(workers[0].url, /compiler-worker\.js$/);
  assert.throws(() => session.execute(guest(), 1000), /E_SESSION_BUSY/);
  workers[0].reply({ ok: true, wasm: guest() });
  assert.equal((await compiled).ok, true);
  const executed = session.execute(guest(), 1000);
  assert.match(workers[1].url, /runner-worker\.js$/);
  assert.throws(() => session.compile('again', 1000), /E_SESSION_BUSY/);
  workers[1].reply({ ok: true, value: '42' });
  assert.equal((await executed).value, '42');
  assert.deepEqual(workers.map(w => w.terminations), [1, 1]);
  assert.equal(session.quarantined, false);
});

for (const phase of ['compile', 'execute']) {
  const start = session => phase === 'compile' ? session.compile('source', 1000) : session.execute(guest(), 1000);
  test(`${phase}: failed cancellation fences both phases`, async () => {
    const { session, workers } = harness();
    const pending = start(session);
    workers[0].fail = true;
    const stale = workers[0].onmessage;
    assert.equal(session.cancel(), true);
    assert.equal(session.quarantined, true);
    await assert.rejects(pending, /E_WORKER_TERMINATION/);
    stale({ data: 42 });
    assert.equal(workers[0].terminations, 1);
    assert.throws(() => session.compile('again', 1000), /quarantined/);
    assert.throws(() => session.execute(guest(), 1000), /quarantined/);
    assert.equal(workers.length, 1);
    assert.equal(session.cancel(), false);
  });
  test(`${phase}: normal cancellation permits reuse only after settlement`, async () => {
    const { session, workers } = harness();
    const pending = start(session);
    const stale = workers[0].onmessage;
    assert.equal(session.cancel(), true);
    assert.throws(() => session.compile('again', 1000), /E_SESSION_BUSY/);
    await assert.rejects(pending, /cancelled/);
    const next = session.compile('again', 1000);
    stale({ data: 99 });
    assert.equal(workers[1].terminations, 0);
    workers[1].reply(42);
    assert.equal(await next, 42);
    assert.equal(session.quarantined, false);
  });
}

test('invalid request and construction failure release session admission', async () => {
  let attempts = 0;
  class Worker { constructor() { attempts++; throw new Error('construction failed'); } }
  const session = createExecutionSession({ WorkerImpl: Worker });
  assert.throws(() => session.execute(new Uint8Array(), 1000), TypeError);
  await assert.rejects(session.compile('source', 1000), /construction failed/);
  await assert.rejects(session.execute(guest(), 1000), /construction failed/);
  assert.equal(attempts, 2);
  assert.equal(session.quarantined, false);
});
