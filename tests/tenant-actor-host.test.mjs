import test from 'node:test';
import assert from 'node:assert/strict';
import { createTenantActorHost, MAX_TOTAL_PENDING_MESSAGES } from '../src/tenant-actor-host.js';
import { guestImports } from '../src/guest.js';

// This constructs a real, minimal core-Wasm actor module; no stubbed guest
// instances or JavaScript reimplementation of Wasm actor memory.
function leb(value) {
  const bytes = [];
  do {
    let byte = value & 127;
    value >>>= 7;
    if (value) byte |= 128;
    bytes.push(byte);
  } while (value);
  return bytes;
}
function flat(...parts) { return parts.flat(Infinity); }
function str(value) {
  const bytes = [...new TextEncoder().encode(value)];
  return [...leb(bytes.length), ...bytes];
}
function section(id, bytes) { return [id, ...leb(bytes.length), ...bytes]; }
function exportEntry(name, kind, index) { return [...str(name), kind, ...leb(index)]; }
function code(...instructions) {
  const body = [0, ...instructions, 0x0b]; // zero local groups, end
  return [...leb(body.length), ...body];
}

function actorFixture() {
  // Imports: atto.print_i64(i64). Exports: main, panic_code, memory,
  // actor_init, actor_receive. Each instance stores its actor state at
  // memory address 0; this proves linear memories are independent.
  const main = code(0x42, 0x00); // i64.const 0
  const init = code(
    0x41, 0x00,               // i32.const 0 (address)
    0x20, 0x00,               // local.get 0 (type index)
    0x36, 0x02, 0x00          // i32.store
  );
  const receive = code(
    0x20, 0x01, 0x42, 0x07, 0x51, // mail value == 7?
    0x04, 0x40, 0x00, 0x0b,       // if (then unreachable) end
    0x41, 0x00,                   // i32.const 0 (store address)
    0x41, 0x00, 0x28, 0x02, 0x00, // i32.load from 0
    0x41, 0x01, 0x6a,             // add 1
    0x36, 0x02, 0x00,             // store at 0
    0x41, 0x00, 0x28, 0x02, 0x00, // load state
    0xac,                         // i64.extend_i32_s
    0x10, 0x00                    // call imported print_i64
  );
  return new Uint8Array(flat(
    [0, 97, 115, 109, 1, 0, 0, 0],
    section(1, flat([4],
      [0x60, 0, 1, 0x7e],                     // () -> i64
      [0x60, 1, 0x7f, 0],                      // (i32) -> ()
      [0x60, 3, 0x7f, 0x7e, 0x7e, 0],         // (i32,i64,i64) -> ()
      [0x60, 1, 0x7e, 0])),                   // (i64) -> ()
    section(2, flat([1], str('atto'), str('print_i64'), [0, 3])),
    section(3, [3, 0, 1, 2]),
    section(5, [1, 1, 1, 1]),                // 1-page memory min=max
    section(6, [1, 0x7f, 1, 0x41, 0, 0x0b]), // panic_code global
    section(7, flat([5],
      exportEntry('main', 0, 1),
      exportEntry('actor_init', 0, 2),
      exportEntry('actor_receive', 0, 3),
      exportEntry('memory', 2, 0),
      exportEntry('panic_code', 3, 0))),
    section(10, flat([3], main, init, receive))
  ));
}

test('one tenant schedules two actors with truly independent Wasm32 linear memories', async () => {
  const bytes = actorFixture();
  assert.equal(WebAssembly.validate(bytes), true);
  const module = new WebAssembly.Module(bytes);
  const out = { text: '', truncated: false };
  const host = createTenantActorHost({ module, names: ['Counter'], out });
  const first = host.spawn(0), second = host.spawn(0);
  assert.deepEqual([first, second], [0, 1]);
  assert.equal(host.memoryBytes, 2 * 65536);
  host.send(first, 10n);
  host.send(first, 11n);
  host.send(second, 12n);
  assert.equal(await host.drain(), null);
  assert.equal(out.text, '112'); // round-robin; each private memory starts at zero
  host.close();
  assert.equal(host.memoryBytes, 0);
  assert.equal(host.count, 2);
});

test('Wasm trap kills only its actor; healthy siblings finish', async () => {
  const module = new WebAssembly.Module(actorFixture());
  const out = { text: '', truncated: false };
  const host = createTenantActorHost({ module, names: ['Counter'], out });
  const bad = host.spawn(0), healthy = host.spawn(0);
  host.send(bad, 1n);
  host.send(bad, 7n); // trap in only this instance
  host.send(healthy, 1n);
  host.send(healthy, 2n);
  const fault = await host.drain();
  assert.match(fault, /E_RUNTIME: .* in actor Counter#0/);
  assert.equal(out.text, '112'); // healthy actor processed both messages
  assert.equal(host.memoryBytes, 65536, 'failed actor releases its Wasm memory while sibling remains');
  host.close();
});

test('tenant host enforces ref, mailbox, and 64-bit message boundaries', async () => {
  const module = new WebAssembly.Module(actorFixture());
  const out = { text: '', truncated: false };
  const host = createTenantActorHost({ module, names: ['Counter'], out });
  const actor = host.spawn(0);
  assert.throws(() => host.send(99, 1n), /invalid actor reference/);
  assert.throws(() => host.send(actor, 1), /signed 64-bit/);
  assert.throws(() => host.send(actor, 1n << 63n), /signed 64-bit/);
  assert.throws(() => host.spawn(9), /unknown actor type/);
  host.send(actor, -(1n << 63n));
  assert.equal(await host.drain(), null);
  host.close();
  assert.throws(() => host.spawn(0), /tenant closed/);
});

test('v2 mailbox and spawn admission close permanently when drain begins', async () => {
  const module = new WebAssembly.Module(actorFixture());
  const out = { text: '', truncated: false };
  const host = createTenantActorHost({ module, names: ['Counter'], out });
  const a = host.spawn(0);
  host.send(a, 1n);
  assert.equal(await host.drain(), null);
  assert.throws(() => host.send(a, 2n), /mailbox admission closed/);
  assert.throws(() => host.spawn(0), /spawn admission closed/);
  assert.equal(await host.drain(), null, 'second drain must not reopen admissions');
  host.close();
});

test('closing during a yield cancels queued Wasm mail instead of resuming dead instances', async () => {
  const module = new WebAssembly.Module(actorFixture());
  const out = { text: '', truncated: false };
  const host = createTenantActorHost({ module, names: ['Counter'], out });
  const a = host.spawn(0);
  for (let i = 0; i < 80; i++) host.send(a, 1n);
  const draining = host.drain(); // reaches its 64-message yield
  host.close();
  assert.equal(await draining, 'E_ACTOR: tenant closed');
  assert.equal(host.memoryBytes, 0);
  assert.throws(() => host.send(a, 1n), /tenant closed/);
});

test('tenant Wasm actor host uses keyed refs and rejects stale incarnations', async () => {
  const module = new WebAssembly.Module(actorFixture());
  const out = { text: '', truncated: false };
  const host = createTenantActorHost({ module, names: ['Counter'], out });
  const key = { namespace: 'vhost/example', actor_type: 0, application_key: 'queue/orders' };
  const virtual = host.registry.ref_for(key);
  assert.equal(host.registry.lookup(virtual), null, 'obtaining a virtual key never spawns');
  const original = host.registry.register(virtual);
  assert.equal(host.registry.get_or_create(virtual), original.ref);
  host.registry.send(original.ref, 5n);
  // Explicit retirement must discard admitted-but-unprocessed messages.
  assert.equal(host.registry.unregister(virtual, original.token), true);
  assert.equal(host.memoryBytes, 0);
  const successor = host.registry.register(virtual);
  assert.ok(successor.ref.incarnation > original.ref.incarnation);
  assert.equal(host.registry.unregister(virtual, original.token), false);
  assert.throws(() => host.registry.send(original.ref, 6n), /E_ACTOR_REF_STALE/);
  host.registry.send(successor.ref, 9n);
  host.registry.send(successor.ref, 10n);
  assert.equal(await host.drain(), null);
  assert.equal(out.text, '12', 'only the new guest Wasm instance processed two messages');
  assert.equal(host.memoryBytes, 65536, 'retired actor memory was released');
  host.close();
  assert.equal(host.memoryBytes, 0);
});

test('keyed tenant host refuses registration after drain without leaking a guest', async () => {
  const host = createTenantActorHost({
    module: new WebAssembly.Module(actorFixture()), names: ['Counter'],
    out: { text: '', truncated: false }
  });
  const key = { namespace: 'tenant-x', actor_type: 0, application_key: 'q' };
  assert.equal(await host.drain(), null);
  assert.throws(() => host.registry.get_or_create(key), /spawn admission closed/);
  assert.equal(host.registry.lookup(key), null);
  assert.equal(host.registry.size, 0);
  assert.equal(host.memoryBytes, 0);
  host.close();
});

test('keyed failed tenant guest releases memory and can be replaced at new incarnation', async () => {
  const host = createTenantActorHost({
    module: new WebAssembly.Module(actorFixture()), names: ['Counter'],
    out: { text: '', truncated: false }
  });
  const key = { namespace: 'tenant-x', actor_type: 0, application_key: 'q' };
  const first = host.registry.get_or_create(key);
  host.registry.send(first, 7n); // guest traps, quarantines only its own instance
  const fault = await host.drain();
  assert.match(fault, /E_RUNTIME: .* in actor Counter#0/);
  assert.equal(host.memoryBytes, 0, 'failed Wasm allocation was reclaimed');
  assert.equal(host.registry.lookup(key), null);
  // Drain closes admission permanently in the v2 tenant host. No silent restart.
  assert.throws(() => host.registry.get_or_create(key), /spawn admission closed/);
  assert.throws(() => host.registry.send(first, 2n), /E_ACTOR_REF_STALE/);
  host.close();
});

function keyedGuestBridge() {
  const module = new WebAssembly.Module(actorFixture());
  const out = { text: '', truncated: false };
  const host = createTenantActorHost({ module, names: ['Counter'], out });
  const bridge = guestImports(module, out, host);
  const main = new WebAssembly.Instance(module, bridge.imports);
  bridge.bind(main);
  const memory = new Uint8Array(main.exports.memory.buffer);
  const bytes = new TextEncoder();
  const put = (text, offset) => {
    const data = bytes.encode(text);
    memory.set(data, offset);
    return (BigInt(offset) << 32n) | BigInt(data.length);
  };
  return { host, out, bridge: bridge.imports.atto, memory, put };
}

test('guest import uses keyed registry to reuse one real tenant Wasm actor activation', async () => {
  const { host, out, bridge, put } = keyedGuestBridge();
  const namespace = put('vhost', 64), key = put('payments', 96);
  const a = bridge.actor_get_or_create(0, namespace, key);
  const b = bridge.actor_get_or_create(0, namespace, key);
  assert.equal(a, b);
  assert.equal(host.registry.size, 1);
  assert.equal(host.count, 1);
  bridge.actor_send(a, 40n);
  bridge.actor_send(b, 2n);
  assert.equal(await host.drain(), null);
  assert.equal(out.text, '12', 'same Wasm instance increments its private counter twice');
  host.close();
});

test('guest import namespace and application keys have unambiguous identities', async () => {
  const { host, bridge, put } = keyedGuestBridge();
  const a = bridge.actor_get_or_create(0, put('a:b', 64), put('c', 96));
  const b = bridge.actor_get_or_create(0, put('a', 128), put('b:c', 160));
  assert.notEqual(a, b);
  assert.equal(host.registry.size, 2);
  assert.equal(host.count, 2);
  host.close();
});

test('guest import rejects malformed pointer and length before activation', () => {
  const { host, bridge, put, memory } = keyedGuestBridge();
  const namespace = put('tenant', 64), key = put('q', 96);
  const encode = (offset, size) => (BigInt(offset) << 32n) | BigInt(size);
  memory[150] = 0xff;
  const invalid = [
    [encode(65530, 30), key, /E_ACTOR_KEY/],
    [namespace, encode(500000, 1), /E_ACTOR_KEY/],
    [encode(64, 0), key, /E_ACTOR_KEY/],
    [namespace, encode(1000, 4097), /E_ACTOR_KEY/],
    [namespace, encode(150, 1), /E_ACTOR_KEY/],
  ];
  for (const [ns, k, reason] of invalid) {
    assert.throws(() => bridge.actor_get_or_create(0, ns, k), reason);
  }
  assert.throws(() => bridge.actor_get_or_create(5, namespace, key), /unknown actor type|E_ACTOR_KEY/);
  assert.equal(host.count, 0, 'no malformed key may allocate an actor');
  host.close();
});

test('guest import fails closed after drain and with no actor capability', async () => {
  const { host, bridge, put } = keyedGuestBridge();
  const namespace = put('tenant', 64), key = put('q', 96);
  assert.equal(await host.drain(), null);
  assert.throws(() => bridge.actor_get_or_create(0, namespace, key), /spawn admission closed/);
  assert.equal(host.count, 0);
  host.close();
  const module = new WebAssembly.Module(actorFixture());
  const unprivileged = guestImports(module, { text: '', truncated: false });
  assert.throws(() => unprivileged.imports.atto.actor_get_or_create(0, namespace, key), /E_ACTOR/);
});

test('aggregate pending-mail quota admits exactly 20,000 across actors then rejects before enqueue', () => {
  const module = new WebAssembly.Module(actorFixture());
  const out = { text: '', truncated: false };
  const host = createTenantActorHost({ module, names: ['Counter'], out });
  const first = host.spawn(0), second = host.spawn(0), third = host.spawn(0);
  assert.equal(MAX_TOTAL_PENDING_MESSAGES, 20_000);
  for (let i = 0; i < 10_000; i++) {
    host.send(first, 1n);
    host.send(second, 2n);
  }
  assert.deepEqual(host.stats, {
    pendingMessages: 20_000, droppedMessages: 0, maxPendingMessages: 20_000
  });
  assert.throws(() => host.send(third, 3n), /E_ACTOR_TOTAL_MAILBOX: aggregate pending-message budget exceeded/);
  assert.equal(host.stats.pendingMessages, 20_000, 'failed admission does not reserve quota');
  host.close();
  assert.equal(host.stats.pendingMessages, 0);
  assert.equal(host.stats.droppedMessages, 20_000, 'closing releases all queued graph references');
  assert.ok(Object.isFrozen(host.stats));
});

test('actor trap drops its remaining queued mail without dropping healthy siblings', async () => {
  const module = new WebAssembly.Module(actorFixture());
  const out = { text: '', truncated: false };
  const host = createTenantActorHost({ module, names: ['Counter'], out });
  const bad = host.spawn(0), good = host.spawn(0);
  host.send(bad, 7n); // first delivery traps
  host.send(bad, 9n);
  host.send(bad, 10n);
  host.send(good, 1n);
  host.send(good, 2n);
  assert.equal(host.stats.pendingMessages, 5);
  assert.match(await host.drain(), /in actor Counter#0/);
  assert.equal(host.memoryBytes, 65536, 'faulted actor heap is released while healthy sibling stays live');
  assert.equal(out.text, '12', 'healthy actor receives each queued message in order');
  assert.deepEqual(host.stats, {
    pendingMessages: 0, droppedMessages: 2, maxPendingMessages: 20_000
  });
  host.close();
  assert.equal(host.stats.droppedMessages, 2, 'closed host never double-counts already dropped mail');
});

test('successful tenant drain releases aggregate reservations and keeps admission sealed', async () => {
  const module = new WebAssembly.Module(actorFixture());
  const out = { text: '', truncated: false };
  const host = createTenantActorHost({ module, names: ['Counter'], out });
  const actor = host.spawn(0);
  for (let i = 0; i < 65; i++) host.send(actor, 3n);
  assert.equal(host.stats.pendingMessages, 65);
  assert.equal(await host.drain(), null);
  assert.equal(host.stats.pendingMessages, 0);
  assert.equal(host.stats.droppedMessages, 0);
  assert.throws(() => host.send(actor, 3n), /mailbox admission closed/);
  host.close();
});

test('task-turn carrier preserves round robin, cancellation and cleanup for real Wasm instances', async () => {
  for (const mode of ['normal','cancel','post-failure','message-error','cleanup-failure']) {
    let port, wake, closes=0, posts=0;
    class Channel {
      constructor(){
        this.port1=port={close(){closes++;if(mode==='cleanup-failure')throw undefined;}};
        this.port2={postMessage(id){posts++;wake=id;if(mode==='post-failure')throw Error('E_SCHEDULER: post failed');},close(){closes++;}};
      }
    }
    const out={text:'',truncated:false};
    const host=createTenantActorHost({module:new WebAssembly.Module(actorFixture()),names:['Counter'],out,MessageChannelImpl:Channel});
    const a=host.spawn(0),b=host.spawn(0);
    for(let i=0;i<40;i++){host.send(a,1n);host.send(b,1n);}
    const drain=host.drain();
    assert.equal(posts,1,mode);
    assert.equal(host.stats.pendingMessages,16,mode);
    assert.equal(out.text,Array.from({length:32},(_,i)=>String(i+1).repeat(2)).join(''),mode);
    if(mode==='cancel'){
      host.close();assert.equal(await drain,'E_ACTOR: tenant closed');
    }else if(mode==='post-failure'){
      await assert.rejects(drain,/post failed/);
    }else if(mode==='message-error'){
      port.onmessageerror();await assert.rejects(drain,/E_TASK_CANCELLED/);
    }else{
      port.onmessage({data:wake});
      if(mode==='cleanup-failure')await assert.rejects(drain,/cleanup unconfirmed/);
      else assert.equal(await drain,null);
    }
    const delivered=mode==='normal'||mode==='cleanup-failure';
    assert.equal(host.stats.pendingMessages,0,mode);
    assert.equal(host.stats.droppedMessages,delivered?0:16,mode);
    assert.equal(out.text,Array.from({length:delivered?40:32},(_,i)=>String(i+1).repeat(2)).join(''),mode);
    assert.equal(closes,2,mode);
    host.close();assert.equal(host.memoryBytes,0,mode);
    assert.equal(closes,2,mode);
  }
});
