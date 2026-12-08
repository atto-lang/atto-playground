import test from 'node:test';
import assert from 'node:assert/strict';
import {createTurnQueue,MAX_PENDING_TURNS} from '../src/tenant-turn-queue.mjs';
class FakeChannel {
  static current;
  constructor(){
    FakeChannel.current=this;this.wakes=[];this.fail=false;this.closed=[];
    this.port1={onmessage:null,close:()=>{this.closed.push(1);if(this.failClose)throw Error('close failure');}};
    this.port2={postMessage:n=>{if(this.fail){this.fail=false;throw Error('post failure');}this.wakes.push(n);},close:()=>this.closed.push(2)};
  }
  deliver(n){this.port1.onmessage?.({data:n});}
}
test('real MessageChannel yields beyond microtasks and preserves FIFO',async()=>{
  const q=createTurnQueue(),order=[];
  try{const a=q.yieldTurn().then(()=>order.push('a')),b=q.yieldTurn().then(()=>order.push('b'));
    await Promise.resolve();assert.deepEqual(order,[]);await Promise.all([a,b]);assert.deepEqual(order,['a','b']);
  }finally{q.close();}
});
test('stale and unknown wake identities cannot settle another turn',async()=>{
  const q=createTurnQueue({MessageChannelImpl:FakeChannel}),c=FakeChannel.current,order=[];
  const a=q.yieldTurn().then(()=>order.push('a')),b=q.yieldTurn().then(()=>order.push('b'));
  c.deliver(999);await Promise.resolve();assert.deepEqual(order,[]);
  c.deliver(c.wakes[0]);await a;c.deliver(c.wakes[0]);await Promise.resolve();assert.deepEqual(order,['a']);
  c.deliver(c.wakes[1]);await b;assert.deepEqual(order,['a','b']);q.close();
});
test('failed post rolls back only its ticket and does not poison subsequent admission',async()=>{
  const q=createTurnQueue({MessageChannelImpl:FakeChannel}),c=FakeChannel.current;
  const a=q.yieldTurn();c.fail=true;await assert.rejects(q.yieldTurn(),/post failure/);
  const b=q.yieldTurn();assert.deepEqual(c.wakes,[1,3]);c.deliver(1);await a;c.deliver(3);await b;q.close();
});
test('close settles all waiters, tolerates close errors and rejects later admission',async()=>{
  const q=createTurnQueue({MessageChannelImpl:FakeChannel}),c=FakeChannel.current;
  const a=q.yieldTurn(),b=q.yieldTurn(),old=c.port1.onmessage;
  const checks=[assert.rejects(a,/E_TASK_CANCELLED/),assert.rejects(b,/E_TASK_CANCELLED/)];
  c.failClose=true;q.close();q.close();old({data:1});await Promise.all(checks);
  assert.deepEqual(c.closed,[1,2]);await assert.rejects(q.yieldTurn(),/E_TASK_CANCELLED/);
});
test('bounded queue rejects before posting and recovers capacity after settlement',async()=>{
  const q=createTurnQueue({MessageChannelImpl:FakeChannel}),c=FakeChannel.current;
  const first=q.yieldTurn(),rest=Array.from({length:MAX_PENDING_TURNS-1},()=>q.yieldTurn());
  await assert.rejects(q.yieldTurn(),/E_TASK_LIMIT/);assert.equal(c.wakes.length,MAX_PENDING_TURNS);
  c.deliver(1);await first;const last=q.yieldTurn();assert.equal(c.wakes.length,MAX_PENDING_TURNS+1);
  const checks=[...rest,last].map(p=>assert.rejects(p,/E_TASK_CANCELLED/));q.close();await Promise.all(checks);
});
