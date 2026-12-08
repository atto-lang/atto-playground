/** Own one disposable worker at a time and settle every request on cancellation. */
export function createWorkerTask({ WorkerImpl = globalThis.Worker, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let active = null;
  let quarantine = null;
  function request(url, payload, timeoutMs, label = 'Execution') {
    if (quarantine) throw new Error('E_WORKER_TERMINATION: worker task quarantined', { cause: quarantine });
    if (active) throw new Error('A worker request is already active');
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new RangeError('Invalid worker deadline');
    return new Promise((resolve, reject) => {
      let worker;
      try { worker = new WorkerImpl(url, { type: 'module' }); }
      catch (error) { reject(error); return; }
      let settled = false;
      let timer;
      function finish(error, result) {
        if (settled) return;
        settled = true;
        clearTimer(timer);
        worker.onmessage = null;
        worker.onerror = null;
        worker.onmessageerror = null;
        try { worker.terminate(); }
        catch (cause) {
          quarantine = new Error('E_WORKER_TERMINATION: worker termination unconfirmed', { cause });
          error = quarantine;
        }
        if (active?.worker === worker) active = null;
        if (error) reject(error); else resolve(result);
      }
      active = { worker, cancel: () => finish(new Error('Operation cancelled')) };
      worker.onmessage = event => finish(null, event.data);
      worker.onerror = () => finish(new Error('Worker failed to load or execute'));
      worker.onmessageerror = () => finish(new Error('Worker response could not be decoded'));
      try {
        timer = setTimer(() => finish(new Error(`${label} deadline exceeded`)), timeoutMs);
        if (settled) { clearTimer(timer); return; }
        worker.postMessage(payload);
      }
      catch (error) { finish(error); }
    });
  }
  function cancel() {
    if (!active) return false;
    active.cancel();
    return true;
  }
  return { request, cancel };
}
