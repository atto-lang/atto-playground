/** Host-only task-turn carrier. Does not implement guest preemption or lowering. */
export const MAX_PENDING_TURNS=20000;
export function createTurnQueue({MessageChannelImpl=globalThis.MessageChannel, capacity=MAX_PENDING_TURNS}={}) {
  if(typeof MessageChannelImpl!=='function')throw Error('E_SCHEDULER: MessageChannel unavailable');
  if(!Number.isSafeInteger(capacity)||capacity<1||capacity>20000)throw RangeError('E_TASK_LIMIT: invalid capacity');
  const channel=new MessageChannelImpl(), pending=new Map();
  let closed=false, next=0, receipt;
  const cancelled=()=>Error('E_TASK_CANCELLED: tenant turn queue closed');
  function close(){
    if(closed)return receipt;
    closed=true;
    // Logical settlement must not depend on successful physical port close.
    for(const turn of pending.values())turn.reject(cancelled());
    pending.clear();
    let cleanupFailed=false;
    for(const cleanup of [()=>{channel.port1.onmessage=null;},()=>{channel.port1.onmessageerror=null;},()=>channel.port1.close(),()=>channel.port2.close()]){
      try{cleanup();}catch{cleanupFailed=true;}
    }
    receipt=Object.freeze({cleanupConfirmed:!cleanupFailed});
    return receipt;
  }
  try {
    channel.port1.onmessage=({data})=>{
      if(closed||!Number.isSafeInteger(data))return;
      const first=pending.keys().next().value;
      if(data!==first)return; // Preserve main's FIFO admission contract.
      const turn=pending.get(data);
      if(!turn)return; // Duplicate or delayed post from a failed admission.
      pending.delete(data);turn.resolve();
    };
    channel.port1.onmessageerror=()=>close();
  } catch(error) {
    try{close();}catch(cleanup){throw new AggregateError([error,cleanup],'E_SCHEDULER: setup and cleanup failed');}
    throw error;
  }
  return Object.freeze({
    yieldTurn(){
      if(closed)return Promise.reject(cancelled());
      if(pending.size>=capacity||next>=Number.MAX_SAFE_INTEGER)return Promise.reject(Error('E_TASK_LIMIT: ready continuation queue full or identity exhausted'));
      const id=++next;
      return new Promise((resolve,reject)=>{
        pending.set(id,{resolve,reject});
        try{channel.port2.postMessage(id);}
        catch(error){if(pending.delete(id))reject(error);}
      });
    },
    close
  });
}
