# Actor state scopes — pending compiler qualification

PR #46's historical compiler supported explicit state containers and scoped state access. Current main documents the v2 browser compiler's direct actor fields; it has a different compiler pin and tenant model. This integration preserves current main's compiler binary, receipt, running example and active tests. Only the cosmetic state keyword is forward-ported now. The historical positive source is preserved byte-for-byte as `fixtures/actor-state-pending/actors.atto`. Do not present it as a currently runnable example or ship it as a release asset.

Historical candidate: 3825331bb59b5b8b365e74c094e7ab97fc638bc1. Historical compiler source: 1b01117dbbdb5e58e4fa01d61319b61928e0578e. Historical binary SHA256: 985e3a992a25e1993d64434a02e719ab2993fb9da9ac9262aae9170e5c18e9e7. These identities are historical only, not the current pin.

Pending compiler regression (from historical tests/compiler.test.mjs, blob cc4c84b76b797d8d41fc2e1a606587ad061f2c6a):

```js
test('scoped actor state compiles, while unsafe access fails closed', async () => {
  const source = await readFile(new URL('../examples/actors.atto', import.meta.url), 'utf8');
  const accepted = compiler.compile(source);
  assert.equal(accepted.ok, true, JSON.stringify(accepted.diagnostics));
  assert.deepEqual(actorNames(await WebAssembly.compile(accepted.wasm)), ['Counter']);
  const snippet = (members, handler) => 'define actor W as\n' + members + '\n  receive(ActorMail<int> mail): void {' + handler + '}\nend\npub fnc main(): int { val w = spawn W(); w.send(1); return 0; }';
  for (const [code, input] of [
    ['E_STATE', snippet('let int n = 0;', ' return; ')],
    ['E_STATE_ACCESS', snippet('state { let int n = 0; }', ' self.n = mail.value; ')],
    ['E_STATE_ACCESS', snippet('state { let int n = 0; }', ' self.handle_state(critical-read |s| -> { s.n = mail.value; }); ')],
    ['E_STATE_BORROW', snippet('state { let int n = 0; }', ' self.handle_state(critical-write |s| -> { self.handle_state(critical-write |t| -> { self.n = 1; }); }); ')],
    ['E_STATE_ESCAPE', snippet('state { let int n = 0; }', ' self.handle_state(critical-write |s| -> { val moved = s; }); ')]
  ]) {
    const result = compiler.compile(input);
    assert.equal(result.ok, false, input);
    assert.match(result.diagnostics[0].message, new RegExp('^' + code + ':'));
    assert.equal('wasm' in result, false);
  }
});
```

Before enabling the fixture: forward-port compiler semantics onto the current compiler, execute the positive and all negative cases, preserve the current tenant ABI and resource limits, then rerun actual browser tests. Historical two-actor E2E and actor-host scenarios remain in the original parent. No compiler binary downgrade, deployment or release authorization.
