/** Own one disposable worker at a time and settle every request on cancellation. */
export function createWorkerTask({ WorkerImpl = globalThis.Worker, setTimer = setTimeout, clearTimer = clearTimeout, now = () => performance.now() } = {}) {
  let active = null;
  let quarantine = null;
  function request(url, payload, timeoutMs, label = 'Execution') {
    if (quarantine) throw new Error('E_WORKER_TERMINATION: worker task quarantined', { cause: quarantine });
    if (active) throw new Error('A worker request is already active');
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 0x7fffffff) throw new RangeError('Invalid worker deadline');
    const deadline = now() + timeoutMs;
    const timeoutError = () => new Error(`${label} deadline exceeded`);
    return new Promise((resolve, reject) => {
      let worker;
      try { worker = new WorkerImpl(url, { type: 'module' }); }
      catch (error) { reject(error); return; }
      let settled = false;
      let timer, timerArmed = false;
      function finish(error, result) {
        if (settled) return;
        settled = true;
        let cleanupError = null;
        const cleanup = action => {
          try { action(); }
          catch (cause) { cleanupError ??= new Error('E_WORKER_CLEANUP: worker cleanup failed', { cause }); }
        };
        if (timerArmed) cleanup(() => clearTimer(timer));
        cleanup(() => { worker.onmessage = null; });
        cleanup(() => { worker.onerror = null; });
        cleanup(() => { worker.onmessageerror = null; });
        try {
          const receipt = worker.terminate();
          // Browser Worker.terminate() returns void; async adapters need a separate protocol.
          if (receipt !== undefined) {
            Promise.resolve(receipt).catch(() => {});
            throw new Error('unexpected termination receipt');
          }
        } catch (cause) {
          quarantine = new Error('E_WORKER_TERMINATION: worker termination unconfirmed', { cause });
        }
        if (active?.worker === worker) active = null;
        const failure = quarantine ?? cleanupError ?? error;
        if (failure !== null) reject(failure); else resolve(result);
      }
      active = { worker, cancel: () => finish(new Error('Operation cancelled')) };
      try {
        worker.onmessage = event => {
          if (settled) return;
          try { if (now() >= deadline) finish(timeoutError()); else finish(null, event.data); }
          catch (error) { finish(error ?? new Error('Worker clock failed')); }
        };
        worker.onerror = () => finish(new Error('Worker failed to load or execute'));
        worker.onmessageerror = () => finish(new Error('Worker response could not be decoded'));
        const remaining = deadline - now();
        if (remaining <= 0) { finish(timeoutError()); return; }
        timer = setTimer(() => finish(timeoutError()), Math.ceil(remaining));
        timerArmed = true;
        if (settled) {
          // Synchronous injected timer may finish before returning its handle.
          // The callback is already fenced; late cleanup must not change settlement.
          try { clearTimer(timer); } catch { /* stale callback is harmless */ }
          return;
        }
        if (now() >= deadline) { finish(timeoutError()); return; }
        worker.postMessage(payload);
      }
      catch (error) { finish(error ?? new Error('Worker setup failed')); }
    });
  }
  function cancel() {
    if (!active) return false;
    active.cancel();
    return true;
  }
  return { request, cancel, get quarantined() { return quarantine !== null; } };
}
