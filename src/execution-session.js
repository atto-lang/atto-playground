import { createWorkerTask } from './worker-task.js';
import { createTenantPool } from './tenant-pool.js';

/** One page-local compilation/execution lane. A failed termination in either
 * phase fences the entire lane until the page session is replaced. */
export function createExecutionSession({ WorkerImpl = globalThis.Worker } = {}) {
  const compiler = createWorkerTask({ WorkerImpl });
  const pool = createTenantPool({ WorkerImpl });
  const tenant = 'playground';
  let busy = false;
  const quarantined = () => compiler.quarantined || pool.quarantinedCount !== 0;
  function request(start) {
    if (quarantined()) throw new Error('E_WORKER_TERMINATION: execution session quarantined');
    if (busy) throw new Error('E_SESSION_BUSY: execution session already active');
    busy = true;
    try {
      return start().finally(() => { busy = false; });
    } catch (error) {
      busy = false;
      throw error;
    }
  }
  return Object.freeze({
    compile(source, deadlineMs) {
      return request(() => compiler.request(new URL('./compiler-worker.js', import.meta.url), { source }, deadlineMs, 'Compilation'));
    },
    execute(wasm, deadlineMs) {
      return request(() => pool.run(tenant, wasm, deadlineMs));
    },
    cancel() {
      const compiling = compiler.cancel();
      const executing = pool.cancel(tenant);
      return compiling || executing;
    },
    get quarantined() { return quarantined(); }
  });
}
