import test from 'node:test';
import assert from 'node:assert/strict';
import {createTurnQueue} from '../src/tenant-turn-queue.mjs';
function fake(){
 const sent=[],closes=[];let port,failPost=false,failClose=false;
 class Channel {constructor(){port=this.port1={close(){closes.push(1);if(failClose)throw Error('close failed');}};this.port2={postMessage(id){sent.push(id);if(failPost)throw Error('post failed');},close(){closes.push(2);}};}}
 return {Channel,sent,closes,deliver:id=>port.onmessage?.({data:id}),messageError:()=>port.onmessageerror?.(),stale:()=>port.onmessage,failPost:()=>{failPost=true;},recoverPost:()=>{failPost=false;},failClose:()=>{failClose=true;}};
}
test('real MessageChannel task boundary and FIFO',async()=>{const q=createTurnQueue();try{const seen=[];const a=q.yieldTurn().then(()=>seen.push(1)),b=q.yieldTurn().then(()=>seen.push(2));await Promise.resolve();assert.deepEqual(seen,[]);await Promise.all([a,b]);assert.deepEqual(seen,[1,2]);}finally{q.close();}});
test('capacity denial does not consume a slot',async()=>{const f=fake(),q=createTurnQueue({MessageChannelImpl:f.Channel,capacity:1});const a=q.yieldTurn();await assert.rejects(q.yieldTurn(),/E_TASK_LIMIT/);f.deliver(f.sent[0]);await a;const b=q.yieldTurn();f.deliver(f.sent[1]);await b;q.close();});
test('failed post cannot settle a later turn',async()=>{const f=fake(),q=createTurnQueue({MessageChannelImpl:f.Channel});f.failPost();await assert.rejects(q.yieldTurn(),/post failed/);f.recoverPost();let settled=false;const b=q.yieldTurn().then(()=>{settled=true;});f.deliver(f.sent[0]);await Promise.resolve();assert.equal(settled,false);f.deliver(f.sent[1]);await b;q.close();});
test('duplicates and foreign message ids cannot settle a different turn',async()=>{const f=fake(),q=createTurnQueue({MessageChannelImpl:f.Channel});const a=q.yieldTurn();let settled=false;const b=q.yieldTurn().then(()=>{settled=true;});f.deliver(f.sent[0]);await a;for(const id of [f.sent[0],999,'2',null])f.deliver(id);await Promise.resolve();assert.equal(settled,false);f.deliver(f.sent[1]);await b;q.close();});
test('close rejects every pending turn even when a port close throws',async()=>{const f=fake(),q=createTurnQueue({MessageChannelImpl:f.Channel});const a=q.yieldTurn(),b=q.yieldTurn();const results=Promise.allSettled([a,b]);const stale=f.stale();f.failClose();assert.deepEqual(q.close(),{cleanupConfirmed:false});assert.deepEqual(f.closes,[1,2]);stale({data:f.sent[0]});assert.deepEqual((await results).map(x=>x.status),['rejected','rejected']);await assert.rejects(q.yieldTurn(),/E_TASK_CANCELLED/);q.close();});
test('messageerror fences admissions and settles pending requests',async()=>{const f=fake(),q=createTurnQueue({MessageChannelImpl:f.Channel});const a=q.yieldTurn();const rejected=assert.rejects(a,/E_TASK_CANCELLED/);f.messageError();await rejected;await assert.rejects(q.yieldTurn(),/E_TASK_CANCELLED/);assert.deepEqual(f.closes,[1,2]);});
test('invalid capacity rejected before opening ports',()=>{for(const capacity of [0,-1,1.5,20001,NaN,Infinity,true])assert.throws(()=>createTurnQueue({capacity}),/invalid capacity/);});

test('bounded failed-post, stale notification and close refinement',async()=>{
 const actions=['admit','failed','first','last','duplicate','close'];
 let histories=0,steps=0;
 for(let n=0;n<6**5;n++){
  const f=fake(),q=createTurnQueue({MessageChannelImpl:f.Channel,capacity:2});
  let code=n,closed=false;const expected=[],observed=[],ids=[],pending=new Map();
  function admit(failed){
   const i=expected.length;expected.push('pending');observed.push('pending');
   const mayPost=!closed&&pending.size<2;
   if(failed)f.failPost();
   q.yieldTurn().then(()=>{observed[i]='resolved';},()=>{observed[i]='rejected';});
   f.recoverPost();
   if(!mayPost||failed)expected[i]='rejected';
   if(mayPost){const id=f.sent.at(-1);ids.push(id);if(!failed)pending.set(id,i);}
  }
  function deliver(id){f.deliver(id);if(!closed&&pending.keys().next().value===id&&pending.has(id)){expected[pending.get(id)]='resolved';pending.delete(id);}}
  for(let k=0;k<5;k++){
   const action=actions[code%6];code=Math.floor(code/6);
   if(action==='admit'||action==='failed')admit(action==='failed');
   else if(action==='close'){q.close();closed=true;for(const i of pending.values())expected[i]='rejected';pending.clear();}
   else if(action==='duplicate'){deliver(ids[0]);deliver(ids[0]);}
   else deliver(action==='first'?ids[0]:ids.at(-1));
   await Promise.resolve();assert.deepEqual(observed,expected,`${n}:${k}:${action}`);steps++;
  }
  q.close();for(const i of pending.values())expected[i]='rejected';await Promise.resolve();assert.deepEqual(observed,expected);histories++;
 }
 assert.equal(histories,7776);assert.equal(steps,38880);console.log(`histories=${histories} transitions=${steps}`);
});
