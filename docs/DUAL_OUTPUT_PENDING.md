# Dual-output tenant runtime — pending integration

Original #44 head cae70b92c97702bde3559015a10155cc2150272c remains the first parent. #78 head 19fba63712d61e189ac8198a11b609f8fad777bd is the second parent and the proposed base. Preserve the current compiler pin, binary, receipt, release allowlist, guest ABI, tenant pool, execution session, registry, scheduler and tests.

The only executable feature forward-ported in this step is the host-only MessageChannel task-turn primitive, not yet wired into the running application or release assets. It has correlated notification IDs, bounded pending turns, failure-atomic post handling and close settlement independent of port cleanup.

Historical dual-output compiler selection, generated ESM validation/execution, canonical guest factory, compiler and JS bridge provenance, UI/backend selection and browser/download tests are still required. The historical files remain in the first parent. Do not enable arbitrary JavaScript execution, downgrade compiler pins, replace the current runtime with the old fault-aborting scheduler, or publish assets. Resolve #78 first; retain independent review and exact combined-tree execution. This is incomplete work, not a completed dual-output feature.

Local Node 22.16: eight test methods, including real MessageChannel FIFO and 7,776 five-action histories (38,880 transitions) with a separate logical settlement oracle. Injection models delayed notifications, not physical port-close receipts or guest suspension. The test does not establish full compiler or browser parity.

## Current-main reconciliation

Main independently added a FIFO turn queue. Preserve its original tests unchanged, export MAX_PENDING_TURNS, ignore out-of-order notifications, and retain extended tests separately. Close remains nonthrowing for compatibility, returning a stable logical cleanup receipt; this is not physical termination evidence. The bounded oracle was executed on the reconciled function in V8 (7,776 histories / 38,880 transitions), plus a cleanup failure control. Fresh Node/browser CI required; not wired to runtime yet.

## Active v2 scheduler integration

The existing synchronous Wasm tenant scheduler now uses a lazy one-slot MessageChannel carrier at the unchanged 64-successful-call boundary. No guest suspension or JS backend enabled. Carrier faults close the tenant and discard remaining mail; queue cleanup failure is reported explicitly. Candidate packaging includes the single required module, not a deployment. Five scenarios executed in V8 with synthetic Wasm/registry dependencies; the corresponding real-Wasm tests require hosted execution.
