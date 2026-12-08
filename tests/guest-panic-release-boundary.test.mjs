import test from 'node:test';
import assert from 'node:assert/strict';
import { describePanic } from '../src/guest.js';
import { PAGES_ASSETS } from '../scripts/package-pages.mjs';

test('heap panic code stays a language diagnostic, not a successful result or stale limit', () => {
  const panic = code => ({ exports: { panic_code: { value: code } } });
  const trap = new Error('unreachable');
  assert.equal(describePanic(panic(3), trap),
    'E_PANIC: heap exhausted (objects and joined strings share a fixed 1 MiB heap)');
  assert.equal(describePanic(panic(1), trap), 'E_PANIC: integer overflow');
  assert.equal(describePanic(panic(2), trap), 'E_PANIC: division by zero');
  assert.equal(describePanic(panic(0), trap), 'E_RUNTIME: unreachable');
  assert.equal(describePanic({ exports: {} }, trap), 'E_RUNTIME: unreachable');
});

test('review-only candidate material stays outside the Pages asset allowlist', () => {
  assert.ok(Object.isFrozen(PAGES_ASSETS));
  assert.ok(PAGES_ASSETS.includes('public/atto_compiler.wasm'));
  assert.ok(PAGES_ASSETS.includes('public/atto_compiler.receipt.json'));
  for (const forbidden of ['release-candidates/', 'scripts/', 'tests/']) {
    assert.equal(PAGES_ASSETS.some(name => name.startsWith(forbidden)), false);
  }
  assert.equal(PAGES_ASSETS.includes('docs/PRIVATE_COMPILER_PROMOTION.md'), false);
});
