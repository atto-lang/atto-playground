/** Source-only forward-port of #44's task-turn primitive; not a deployed runtime. */
export const MAX_PENDING_TURNS = 20000;
export function createTurnQueue({MessageChannelImpl=globalThis.MessageChannel}={}) {
  if(typeof MessageChannelImpl!=='function')throw Error('E_SCHEDULER: MessageChannel unavailable');
  const channel=new MessageChannelImpl(),pending=new Map();
  let closed=false,next=0;
  channel.port1.onmessage=({data})=>{
    if(closed||pending.size===0)return;
    const first=pending.keys().next().value;
    if(data!==first)return; // Native MessageChannel delivers FIFO; ignore stale or foreign wakes.
    const turn=pending.get(first);pending.delete(first);turn.resolve();
  };
  return Object.freeze({
    yieldTurn(){
      if(closed)return Promise.reject(Error('E_TASK_CANCELLED: tenant turn queue closed'));
      if(pending.size>=MAX_PENDING_TURNS)return Promise.reject(Error('E_TASK_LIMIT: ready continuation queue full'));
      if(next===Number.MAX_SAFE_INTEGER)return Promise.reject(Error('E_TASK_LIMIT: turn identity exhausted'));
      const ticket=++next;
      return new Promise((resolve,reject)=>{
        pending.set(ticket,{resolve,reject});
        try{channel.port2.postMessage(ticket);}
        catch(error){pending.delete(ticket);reject(error);}
      });
    },
    close(){
      if(closed)return;closed=true;
      const turns=[...pending.values()];pending.clear();
      for(const turn of turns)turn.reject(Error('E_TASK_CANCELLED: tenant turn queue closed'));
      // Cancellation must settle even if a host port reports a close failure.
      try{channel.port1.onmessage=null;}catch{}
      try{channel.port1.close();}catch{}
      try{channel.port2.close();}catch{}
    }
  });
}
