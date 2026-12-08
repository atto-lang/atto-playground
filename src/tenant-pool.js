import { createWorkerTask } from './worker-task.js';
export const MAX_BROWSER_TENANTS = 4;
export const MAX_GUEST_BYTES = 1 << 20;
const typed = Object.getPrototypeOf(Uint8Array.prototype);
const tag = Object.getOwnPropertyDescriptor(typed, Symbol.toStringTag).get;
const length = Object.getOwnPropertyDescriptor(typed, 'byteLength').get;
const buffer = Object.getOwnPropertyDescriptor(typed, 'buffer').get;
const abLength = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength').get;
const resizable = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'resizable')?.get;
// Reject oversized, shared, resizable, detached, forged and proxy storage before
// structured clone. A subview may refer to a much larger backing buffer; copy
// only its admitted range. Trusted browser intrinsics, no user callbacks.
function snapshotGuest(wasm) {
  let backing, size, view;
  try {
    if (tag.call(wasm) === 'Uint8Array') {
      backing = buffer.call(wasm); size = length.call(wasm); view = wasm;
      abLength.call(backing);
    } else {
      backing = wasm; size = abLength.call(backing);
    }
    if (resizable?.call(backing) || size < 8 || size > MAX_GUEST_BYTES) throw Error('extent');
    if (!view) view = new Uint8Array(backing);
    return new Uint8Array(view);
  } catch { throw RangeError('E_GUEST_BYTES: invalid or oversized fixed Wasm bytes'); }
}
/** Wasm-only bounded pool; the current runner retains every guest admission check. */
export function createTenantPool({ WorkerImpl = globalThis.Worker } = {}) {
  const active = new Map();
  let closed = false;
  return Object.freeze({
    run(tenantId, wasm, deadlineMs = 3000) {
      if (closed) throw Error('E_TENANT_CLOSED: pool closed');
      if (typeof tenantId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(tenantId)) throw Error('E_TENANT: invalid tenant id');
      if (active.has(tenantId)) throw Error('E_TENANT_BUSY: tenant already executing');
      if (active.size >= MAX_BROWSER_TENANTS) throw Error('E_TENANT_LIMIT: too many active tenants');
      if (!Number.isSafeInteger(deadlineMs) || deadlineMs < 1 || deadlineMs > 2147483647) throw RangeError('Invalid worker deadline');
      const owned = snapshotGuest(wasm);
      const task = createWorkerTask({ WorkerImpl });
      active.set(tenantId, task);
      let pending;
      try { pending = task.request(new URL('./runner-worker.js', import.meta.url), { wasm: owned }, deadlineMs, 'Execution'); }
      catch (error) { active.delete(tenantId); throw error; }
      return pending.finally(() => { if (active.get(tenantId) === task) active.delete(tenantId); });
    },
    cancel(tenantId) { return active.get(tenantId)?.cancel() ?? false; },
    close() { closed = true; for (const task of active.values()) task.cancel(); },
    get count() { return active.size; }
  });
}
