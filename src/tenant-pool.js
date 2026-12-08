import { createWorkerTask } from './worker-task.js';

export const MAX_BROWSER_TENANTS = 4;
const MAX_GUEST_BYTES = 1 << 20;

/** Bounded pool for the current Wasm-only, one-shot browser runner.
 * A termination failure retains its slot for this pool's lifetime. This is
 * admission accounting, not a physical termination acknowledgement.
 */
export function createTenantPool({ WorkerImpl = globalThis.Worker } = {}) {
  const reserved = new Map();
  let closed = false;
  return Object.freeze({
    run(tenantId, wasm, deadlineMs = 3000) {
      if (closed) throw new Error('E_TENANT_CLOSED: pool closed');
      if (typeof tenantId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(tenantId)) throw new Error('E_TENANT: invalid tenant id');
      if (reserved.has(tenantId)) throw new Error('E_TENANT_BUSY: tenant slot reserved');
      if (reserved.size >= MAX_BROWSER_TENANTS) throw new Error('E_TENANT_LIMIT: too many reserved tenants');
      if (!(wasm instanceof Uint8Array) || !(wasm.buffer instanceof ArrayBuffer) || !wasm.byteLength || wasm.byteLength > MAX_GUEST_BYTES) throw new TypeError('Expected bounded non-shared guest Wasm bytes');
      if (!Number.isInteger(deadlineMs) || deadlineMs < 1 || deadlineMs > 60000) throw new RangeError('Invalid tenant deadline');
      const snapshot = new Uint8Array(wasm);
      const task = createWorkerTask({ WorkerImpl });
      reserved.set(tenantId, task);
      let pending;
      try {
        pending = task.request(new URL('./runner-worker.js', import.meta.url), { wasm: snapshot }, deadlineMs, 'Execution');
      } catch (error) {
        if (!task.quarantined) reserved.delete(tenantId);
        throw error;
      }
      return pending.finally(() => {
        if (reserved.get(tenantId) === task && !task.quarantined) reserved.delete(tenantId);
      });
    },
    cancel(tenantId) { return reserved.get(tenantId)?.cancel() ?? false; },
    close() {
      closed = true;
      for (const task of reserved.values()) task.cancel();
    },
    get count() { return reserved.size; },
    get quarantinedCount() { return [...reserved.values()].filter(task => task.quarantined).length; }
  });
}
