import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkerTask } from '../src/worker-task.js';

for (const signal of ['reply', 'error', 'decode', 'cancel', 'timeout', 'send']) {
  test(`failed termination after ${signal} rejects and quarantines`, async () => {
    let worker, deadline, allocations = 0, terminations = 0;
    class BrokenWorker {
      constructor() { worker = this; allocations++; }
      postMessage() { if (signal === 'send') throw new Error('clone failed'); }
      terminate() { terminations++; throw new Error('termination failed'); }
    }
    const task = createWorkerTask({ WorkerImpl: BrokenWorker, setTimer: fn => { deadline = fn; return 1; }, clearTimer: () => {} });
    const pending = task.request('./worker.js', {}, 100);
    const stale = worker.onmessage;
    if (signal === 'reply') worker.onmessage({ data: 42 });
    if (signal === 'error') worker.onerror();
    if (signal === 'decode') worker.onmessageerror();
    if (signal === 'cancel') assert.equal(task.cancel(), true);
    if (signal === 'timeout') deadline();
    await assert.rejects(pending, error => error.message.includes('E_WORKER_TERMINATION') && error.cause.message === 'termination failed');
    assert.equal(task.cancel(), false);
    stale?.({ data: 99 });
    deadline();
    assert.equal(terminations, 1);
    assert.throws(() => task.request('./worker.js', {}, 100), /quarantined/);
    assert.equal(allocations, 1);
  });
}

test('timer setup failure terminates worker and allows a clean retry', async () => {
  let worker, allocations = 0, terminations = 0;
  class Worker {
    constructor() { worker = this; allocations++; }
    postMessage() {}
    terminate() { terminations++; }
  }
  let fail = true;
  const task = createWorkerTask({ WorkerImpl: Worker, setTimer: () => { if (fail) throw new Error('timer failed'); return 1; }, clearTimer: () => {} });
  await assert.rejects(task.request('./worker.js', {}, 100), /timer failed/);
  assert.equal(terminations, 1);
  fail = false;
  const retry = task.request('./worker.js', {}, 100);
  worker.onmessage({ data: 42 });
  assert.equal(await retry, 42);
  assert.equal(allocations, 2);
  assert.equal(terminations, 2);
});

test('immediate timer callback never sends to a terminated worker', async () => {
  let sends = 0, terminations = 0;
  class Worker { postMessage() { sends++; } terminate() { terminations++; } }
  const task = createWorkerTask({ WorkerImpl: Worker, setTimer: fn => { fn(); return 1; }, clearTimer: () => {} });
  await assert.rejects(task.request('./worker.js', {}, 100), /deadline exceeded/);
  assert.equal(sends, 0);
  assert.equal(terminations, 1);
});
