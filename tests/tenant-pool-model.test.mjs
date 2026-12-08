import test from 'node:test';
import assert from 'node:assert/strict';
import { createTenantPool } from '../src/tenant-pool.js';

// Exhaustive bounded traces against the actual pool and an independent state oracle.
const alphabet = ['run-a', 'run-b', 'ok-a', 'ok-b', 'fail-a', 'fail-b', 'cancel-a', 'cancel-b', 'close'];
const guest = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);

test('all four-event histories preserve settlement, quarantine and reservation invariants', async () => {
  let cases = 0, transitions = 0;
  for (let code = 0; code < alphabet.length ** 4; code++) {
    let n = code;
    const history = [];
    for (let i = 0; i < 4; i++) { history.push(alphabet[n % alphabet.length]); n = Math.floor(n / alphabet.length); }
    const workers = [], live = new Map(), expected = new Map();
    let closed = false, allocations = 0;
    class Worker {
      constructor() { workers.push(this); this.terminations = 0; }
      postMessage() {}
      terminate() { this.terminations++; if (this.fail) throw new Error('termination failed'); }
    }
    const pool = createTenantPool({ WorkerImpl: Worker });
    async function check() {
      assert.equal(pool.count, expected.size, history.join(','));
      assert.equal(pool.quarantinedCount, [...expected.values()].filter(x => x === 'quarantined').length);
      assert.equal(workers.length, allocations);
      assert.ok(workers.every(w => w.terminations <= 1));
    }
    async function finish(id, kind) {
      const item = live.get(id);
      if (!item) return;
      if (kind === 'cancel') assert.equal(pool.cancel(id), true);
      else { item.worker.fail = kind === 'fail'; item.worker.onmessage({ data: 42 }); }
      const result = await item.outcome;
      assert.equal(result, kind === 'ok' ? 'ok' : kind === 'fail' ? 'quarantined' : 'cancelled');
      assert.equal(item.worker.terminations, 1);
      item.stale({ data: 99 });
      assert.equal(item.worker.terminations, 1);
      live.delete(id);
      if (kind === 'fail') expected.set(id, 'quarantined'); else expected.delete(id);
    }
    try {
      for (const event of history) {
        const [kind, id] = event.split('-');
        if (kind === 'run') {
          if (closed || expected.has(id)) {
            assert.throws(() => pool.run(id, guest), closed ? /E_TENANT_CLOSED/ : /E_TENANT_BUSY/);
          } else {
            const outcome = pool.run(id, guest).then(() => 'ok', e => /E_WORKER_TERMINATION/.test(e.message) ? 'quarantined' : /cancelled/.test(e.message) ? 'cancelled' : 'unexpected');
            const worker = workers.at(-1);
            live.set(id, { worker, outcome, stale: worker.onmessage });
            expected.set(id, 'live'); allocations++;
          }
        } else if (kind === 'close') {
          closed = true;
          pool.close();
          for (const [key, item] of live) {
            assert.equal(await item.outcome, 'cancelled');
            assert.equal(item.worker.terminations, 1);
            expected.delete(key);
          }
          live.clear();
        } else if (live.has(id)) await finish(id, kind);
        else if (kind === 'cancel') assert.equal(pool.cancel(id), false);
        await check(); transitions++;
      }
      cases++;
    } finally {
      pool.close();
      await Promise.all([...live.values()].map(item => item.outcome));
    }
  }
  assert.equal(cases, 6561);
  assert.equal(transitions, 26244);
  console.log(`bounded histories=${cases}, transitions=${transitions}`);
});
