import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkerTask } from '../src/worker-task.js';

class FakeWorker {
  static instances = [];
  constructor(url, options) {
    this.url = url;
    this.options = options;
    this.terminated = 0;
    FakeWorker.instances.push(this);
  }
  postMessage(payload) {
    this.payload = payload;
    if (payload?.throwOnSend) throw new Error('DataCloneError');
  }
  terminate() { this.terminated++; }
  reply(data) { this.onmessage?.({ data }); }
  fail() { this.onerror?.(); }
  failDecode() { this.onmessageerror?.(); }
}
function harness() {
  FakeWorker.instances = [];
  return { task: createWorkerTask({ WorkerImpl: FakeWorker }), workers: FakeWorker.instances };
}
test('worker success settles and releases resources exactly once', async () => {
  const { task, workers } = harness();
  const promise = task.request('./worker.js', { source: '42' }, 1000);
  assert.equal(workers.length, 1);
  assert.equal(workers[0].options.type, 'module');
  workers[0].reply({ ok: true, value: 42 });
  assert.deepEqual(await promise, { ok: true, value: 42 });
  assert.equal(workers[0].terminated, 1);
  assert.equal(task.cancel(), false);
  workers[0].reply({ ok: false });
  assert.equal(workers[0].terminated, 1);
});
test('Stop rejects immediately and stale messages cannot affect the next run', async () => {
  const { task, workers } = harness();
  const first = task.request('./compiler-worker.js', { source: 'long job' }, 1000);
  const oldWorker = workers[0];
  const staleCallback = oldWorker.onmessage;
  assert.equal(task.cancel(), true);
  await assert.rejects(first, /Operation cancelled/);
  assert.equal(oldWorker.terminated, 1);
  const second = task.request('./compiler-worker.js', { source: 'new job' }, 1000);
  staleCallback({ data: { ok: true, value: -1 } });
  assert.equal(workers[1].terminated, 0);
  workers[1].reply({ ok: true, value: 42 });
  assert.deepEqual(await second, { ok: true, value: 42 });
  assert.equal(workers[1].terminated, 1);
});
test('a concurrent request is forbidden and does not replace the live worker', async () => {
  const { task, workers } = harness();
  const first = task.request('./worker.js', {}, 1000);
  assert.throws(() => task.request('./worker.js', {}, 1000), /already active/);
  assert.equal(workers.length, 1);
  task.cancel();
  await assert.rejects(first, /cancelled/);
});
test('worker execution and message decoding errors reject and terminate', async () => {
  for (const [event, expected] of [['fail', /failed to load/], ['failDecode', /decoded/]]) {
    const { task, workers } = harness();
    const promise = task.request('./worker.js', {}, 1000);
    workers[0][event]();
    await assert.rejects(promise, expected);
    assert.equal(workers[0].terminated, 1);
  }
});
test('invalid payload / structured clone failure rejects with cleanup', async () => {
  const { task, workers } = harness();
  await assert.rejects(task.request('./worker.js', { throwOnSend: true }, 1000), /DataCloneError/);
  assert.equal(workers[0].terminated, 1);
  assert.equal(task.cancel(), false);
});
test('deadline terminates the worker and rejects once', async () => {
  const { task, workers } = harness();
  await assert.rejects(task.request('./worker.js', {}, 5), /deadline exceeded/);
  assert.equal(workers[0].terminated, 1);
  assert.equal(task.cancel(), false);
});
test('deadline error names the phase that timed out', async () => {
  const { task } = harness();
  await assert.rejects(task.request('./worker.js', {}, 5, 'Compilation'), /^Error: Compilation deadline exceeded$/);
});

test('invalid deadline rejected before worker allocation', () => {
  const { task, workers } = harness();
  for (const value of [0, -1, NaN, Infinity]) {
    assert.throws(() => task.request('./worker.js', {}, value), RangeError);
  }
  assert.equal(workers.length, 0);
});

test('late reply loses even if the timeout callback has not executed', async () => {
  FakeWorker.instances = [];
  let tick = 100;
  const task = createWorkerTask({ WorkerImpl: FakeWorker, now: () => tick,
    setTimer: () => 1, clearTimer: () => {} });
  const pending = task.request('./worker.js', {}, 10);
  tick = 110;
  FakeWorker.instances[0].reply({ ok: true });
  await assert.rejects(pending, /deadline exceeded/);
  assert.equal(FakeWorker.instances[0].terminated, 1);
  assert.equal(task.cancel(), false);
});
test('worker setup time consumes the deadline and timer failure releases admission', async () => {
  let tick = 0;
  class SlowWorker extends FakeWorker {
    constructor(...args) { super(...args); tick += 20; }
  }
  FakeWorker.instances = [];
  const slow = createWorkerTask({ WorkerImpl: SlowWorker, now: () => tick });
  await assert.rejects(slow.request('./worker.js', {}, 10), /deadline exceeded/);
  assert.equal(FakeWorker.instances[0].payload, undefined);
  assert.equal(FakeWorker.instances[0].terminated, 1);
  const broken = createWorkerTask({ WorkerImpl: FakeWorker, setTimer: () => { throw Error('timer unavailable'); } });
  await assert.rejects(broken.request('./worker.js', {}, 10), /timer unavailable/);
  assert.equal(broken.cancel(), false);
  assert.equal(FakeWorker.instances[1].terminated, 1);
});
test('reject deadlines outside the portable signed timer range before allocation', () => {
  const { task, workers } = harness();
  for (const value of [2147483648, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => task.request('./worker.js', {}, value), RangeError);
  }
  assert.equal(workers.length, 0);
});

test('synchronous timer expiry does not post work even when termination fails', async () => {
  class Unconfirmed extends FakeWorker { terminate() { super.terminate(); throw Error('termination failed'); } }
  FakeWorker.instances = [];
  const task = createWorkerTask({WorkerImpl:Unconfirmed, now:()=>0,
    setTimer:cb=>{cb();return 1;},clearTimer:()=>{}});
  await assert.rejects(task.request('./worker.js',{},10),/E_WORKER_TERMINATION/);
  assert.equal(FakeWorker.instances[0].payload,undefined);
  assert.equal(FakeWorker.instances[0].terminated,1);
  assert.equal(task.quarantined,true);
  assert.throws(()=>task.request('./worker.js',{},10),/quarantined/);
});
test('time consumed arming timer prevents late dispatch',async()=>{
  FakeWorker.instances=[];
  let tick=0;
  const task=createWorkerTask({WorkerImpl:FakeWorker,now:()=>tick,
    setTimer:()=>{tick=10;return 1;},clearTimer:()=>{}});
  await assert.rejects(task.request('./worker.js',{},10),/deadline exceeded/);
  assert.equal(FakeWorker.instances[0].payload,undefined);
  assert.equal(FakeWorker.instances[0].terminated,1);
});
function deadlineModel(mutant){
 const start=[0,0,0,0],q=[start],seen=new Set([JSON.stringify(start)]);let edges=0,bad=0;
 // phase: 0 pending, 1 accepted, 2 rejected, 3 quarantined. tick 0..2; deadline 1.
 for(let i=0;i<q.length;i++){
  const [tick,phase,term,posted]=q[i],moves=[];
  if(tick<2)moves.push([tick+1,phase,term,posted]);
  if(!phase){
   if(!posted)moves.push(tick>=1?[tick,2,1,0]:[tick,0,0,1]);
   if(posted){moves.push([tick,tick>=1&&mutant!=='late'?2:1,1,posted]);}
   moves.push([tick,2,1,posted],[tick,3,1,posted]);
  }else if(mutant==='repeat')moves.push([tick,phase,term+1,posted]);
  for(const t of moves){edges++;if(t[2]>1||(phase===0&&t[1]===1&&tick>=1)){bad++;continue;}const k=JSON.stringify(t);if(!seen.has(k)){seen.add(k);q.push(t);}}
 }
 return [seen.size,edges,bad];
}
test('bounded deadline/settlement model detects late acceptance and repeated cleanup',()=>{
  assert.deepEqual(['correct','late','repeat'].map(deadlineModel),[[21,32,0],[21,32,2],[21,47,15]]);
});
