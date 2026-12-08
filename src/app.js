import { createWorkerTask } from './worker-task.js';
import { createExecutionSession } from './execution-session.js';
import { installEditor } from './editor.js';
import { formatDiagnostic, formatWasm, compilerDiagnosticGuidance } from './ui.js';
import { installProgramPicker } from './program-picker.js';
import { mapFormatCaret } from './formatter-runtime.js';
import { EXAMPLES, isPreviewExample } from './example-catalog.js';
// Example programs live in /examples as real .atto files; each one is also
// compiled by the Java reference compiler in the differential test suite.

const samples = {};
async function loadSample(name) {
  if (!EXAMPLES.includes(name)) throw new Error('unknown example');
  if (!samples[name]) {
    const response = await fetch(new URL(`../examples/${name}.atto`, import.meta.url));
    if (!response.ok) throw new Error(`example download failed (${response.status})`);
    samples[name] = await response.text();
  }
  return samples[name];
}
const editor = document.querySelector('#source');
const output = document.querySelector('#output');
const summary = document.querySelector('#summary');
const runButton = document.querySelector('#run');
const stopButton = document.querySelector('#stop');
const selector = document.querySelector('#example');
const supportLabel = document.querySelector('#example-support');
let sampleLoading = false;
const shareButton = document.querySelector('#share');
const downloadButton = document.querySelector('#download');
const formatButton = document.querySelector('#format');
const checkFormatButton = document.querySelector('#check-format');
const diagnostics = document.querySelector('#diagnostics');
const status = document.querySelector('#status');
const bytesLabel = document.querySelector('#bytes');
const wasmPreview = document.querySelector('#wasm-preview');
const picker = installProgramPicker({
  onSelectionChange: (loading = false) => { sampleLoading = loading; invalidateArtifact(); },
  selector, editor, nameInput: document.querySelector('#program-name'),
  saveButton: document.querySelector('#save-custom'), deleteButton: document.querySelector('#delete-custom'),
  savedGroup: document.querySelector('#saved-programs'), status, loadSample,
  exportButton: document.querySelector('#export-custom'), importButton: document.querySelector('#import-custom'),
  importFile: document.querySelector('#import-file')
});
const tabNames = ['console', 'diagnostics', 'wasm'];
const tabButtons = tabNames.map(name => document.querySelector('#tab-' + name));
function selectTab(name, focus = false) {
  for (const tab of tabNames) {
    const selected = tab === name;
    const button = document.querySelector('#tab-' + tab);
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
    document.querySelector('#panel-' + tab).hidden = !selected;
    if (selected && focus) button.focus();
  }
}
for (const [index, button] of tabButtons.entries()) {
  button.addEventListener('click', () => selectTab(tabNames[index]));
  button.addEventListener('keydown', event => {
    const move = { ArrowRight: 1, ArrowLeft: -1, Home: -index, End: tabNames.length - 1 - index }[event.key];
    if (move === undefined) return;
    event.preventDefault();
    selectTab(tabNames[(index + move + tabNames.length) % tabNames.length], true);
  });
}
function showDiagnostic(value) {
  const item = formatDiagnostic(value);
  const link = document.createElement('button');
  link.type = 'button';
  link.className = 'diagnostic-link';
  link.textContent = item.line + ':' + item.column + ' ' + item.message;
  link.setAttribute('aria-label', 'Go to line ' + item.line + ', column ' + item.column + ': ' + item.message);
  link.addEventListener('click', () => jumpTo(item.line, item.column));
  diagnostics.replaceChildren(link);
  const guidance = compilerDiagnosticGuidance(item);
  if (guidance) {
    const hint = document.createElement('p');
    hint.className = 'diagnostic-guidance';
    hint.textContent = guidance; // DOM text only; never interpolate source or diagnostics as HTML.
    diagnostics.append(hint);
  }
  return Boolean(guidance);
}
const jumpTo = installEditor(editor, {
  gutter: document.querySelector('#line-gutter'),
  cursor: document.querySelector('#cursor'),
  onRun: () => { if (!working && !formatting) run(); },
  onFormat: () => { if (!working && !formatting) formatCode(false); }
});
let working = false;
let formatting = false;
const executionSession = createExecutionSession();
const formatterTask = createWorkerTask();
const FORMAT_DEADLINE_MS = 6000;
const COMPILE_DEADLINE_MS = 10000;
const RUN_DEADLINE_MS = 3000;
let runGeneration = 0;
let lastWasm = null;
function isUntouchedPreview() {
  return isPreviewExample(selector.value) && typeof samples[selector.value] === 'string' &&
    editor.value === samples[selector.value];
}
function updateExampleSupport() {
  if (isPreviewExample(selector.value)) {
    supportLabel.textContent = isUntouchedPreview()
      ? 'Language preview — not executable by pinned compiler'
      : 'Edited language preview — compilation support not guaranteed';
    supportLabel.dataset.support = 'preview';
  } else if (selector.value === 'custom:new' || selector.value.startsWith('saved:')) {
    supportLabel.textContent = 'Custom source — compiler support depends on syntax';
    supportLabel.dataset.support = 'custom';
  } else {
    supportLabel.textContent = 'Executable subset — pinned compiler';
    supportLabel.dataset.support = 'runnable';
  }
}

const splitter = document.querySelector('#splitter');
const workbench = document.querySelector('.workbench');
let editorPaneWidth = 53;
function resizeEditorPane(value) {
  if (!Number.isFinite(value)) return;
  editorPaneWidth = Math.max(25, Math.min(75, Math.round(value)));
  workbench.style.setProperty('--editor-pane-width', editorPaneWidth + '%');
  splitter.setAttribute('aria-valuenow', String(editorPaneWidth));
}
function resizeFromPointer(event) {
  const bounds = workbench.getBoundingClientRect();
  if (bounds.width > 0) resizeEditorPane((event.clientX - bounds.left) * 100 / bounds.width);
}
splitter.addEventListener('pointerdown', event => {
  if (event.button !== 0 && event.pointerType !== 'touch') return;
  event.preventDefault();
  splitter.setPointerCapture(event.pointerId);
  resizeFromPointer(event);
});
splitter.addEventListener('pointermove', event => {
  if (splitter.hasPointerCapture(event.pointerId)) resizeFromPointer(event);
});
function endResize(event) {
  if (splitter.hasPointerCapture(event.pointerId)) splitter.releasePointerCapture(event.pointerId);
}
splitter.addEventListener('pointerup', endResize);
splitter.addEventListener('pointercancel', endResize);
splitter.addEventListener('dblclick', () => resizeEditorPane(53));
splitter.addEventListener('keydown', event => {
  const next = {
    ArrowLeft: editorPaneWidth - 5,
    ArrowRight: editorPaneWidth + 5,
    Home: 25,
    End: 75,
    '0': 53
  }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  resizeEditorPane(next);
});


function display(message, kind = 'neutral') {
  output.textContent = message;
  summary.textContent = kind === 'error' ? 'Failed' : kind === 'success' ? 'Completed' : 'Ready';
  summary.dataset.kind = kind;
}
function setRunning(value) {
  working = value;
  runButton.disabled = value || executionSession.quarantined || sampleLoading || isUntouchedPreview();
  stopButton.disabled = !value;
  editor.readOnly = value;
  selector.disabled = value;
  formatButton.disabled = value || sampleLoading || isUntouchedPreview();
  checkFormatButton.disabled = value || sampleLoading || isUntouchedPreview();
  if (value) status.textContent = 'Compiling';
  else if (status.textContent === 'Compiling' || status.textContent === 'Executing') status.textContent = 'Ready';
}
async function run() {
  if (working || formatting || sampleLoading || isUntouchedPreview() || executionSession.quarantined) return;
  const generation = ++runGeneration;
  setRunning(true);
  lastWasm = null;
  downloadButton.disabled = true;
  diagnostics.textContent = 'No diagnostics.';
  wasmPreview.textContent = 'No compiled artifact yet.';
  selectTab('console');
  bytesLabel.textContent = '—';
  display('Compiling Atto source inside WebAssembly…');
  try {
    const start = performance.now();
    const compiled = await executionSession.compile(editor.value, COMPILE_DEADLINE_MS);
    if (generation !== runGeneration) return;
    if (!compiled.ok) {
      const missingFeature = showDiagnostic(compiled.diagnostics?.[0]);
      status.textContent = missingFeature ? 'Compiler feature unavailable' : 'Compiler error';
      selectTab('diagnostics');
      display('Compilation failed. No WebAssembly artifact was produced.', 'error');
      return;
    }
    lastWasm = compiled.wasm;
    wasmPreview.textContent = formatWasm(lastWasm);
    bytesLabel.textContent = `${lastWasm.byteLength} bytes`;
    downloadButton.disabled = false;
    status.textContent = 'Executing';
    const executed = await executionSession.execute(lastWasm, RUN_DEADLINE_MS);
    if (generation !== runGeneration) return;
    const printed = executed.stdout ? executed.stdout + (executed.truncated ? '\n[output truncated]\n' : '') + (executed.stdout.endsWith('\n') ? '' : '\n') : '';
    if (!executed.ok) {
      status.textContent = 'Runtime error';
      display(`${printed}${executed.message}`, 'error');
      return;
    }
    status.textContent = 'Completed';
    const actorNote = executed.actors ? ` · ${executed.actors} actor${executed.actors === 1 ? '' : 's'} in one tenant Worker` : '';
    display(`${printed}main() → ${executed.value}\n\nCompiled ${lastWasm.byteLength} bytes of Wasm · ${Math.round(performance.now() - start)} ms${actorNote}`, 'success');
  } catch (error) {
    if (generation === runGeneration) {
      status.textContent = executionSession.quarantined ? 'Execution quarantined' : 'Worker error';
      display(`E_HOST: ${error.message}`, 'error');
    }
  } finally { if (generation === runGeneration) setRunning(false); }
}

/** Run the actual Rust formatter in an isolated, time-limited browser worker.
 * No mutation happens until the worker returns a successful complete result.
 * Browser undo is preserved with native insertText where supported.
 */
async function formatCode(checkOnly) {
  if (working || formatting || sampleLoading || isUntouchedPreview()) return;
  const before = editor.value, start = editor.selectionStart, end = editor.selectionEnd;
  formatting = true;
  formatButton.disabled = checkFormatButton.disabled = runButton.disabled = true;
  editor.readOnly = true;
  selector.disabled = true;
  status.textContent = checkOnly ? 'Checking canonical formatting' : 'Formatting locally';
  try {
    const result = await formatterTask.request(
      new URL('./formatter-worker.js', import.meta.url), {source:before},
      FORMAT_DEADLINE_MS, 'Formatting'
    );
    if (before !== editor.value) {
      status.textContent = 'Source changed; formatting result discarded';
      return;
    }
    if (!result?.ok) {
      status.textContent = 'Formatter rejected source';
      display('E_FORMAT: ' + (result?.diagnostic || 'Unknown formatter error'), 'error');
      return;
    }
    if (typeof result.formatted !== 'string' ||
      new TextEncoder().encode(result.formatted).length > 262144) {
      throw new Error('Invalid or oversized formatter result');
    }
    if (checkOnly) {
      status.textContent = result.formatted === before ? 'Canonical formatting verified' : 'Formatting differs — click Format to apply';
      return;
    }
    if (result.formatted === before) {
      status.textContent = 'Already canonically formatted';
      return;
    }
    // A single editor edit supports native Ctrl+Z undo where the browser
    // implements insertText; otherwise preserve the textarea selection.
    editor.readOnly = false;
    editor.focus();
    editor.setSelectionRange(0, before.length);
    let changed = false;
    try { changed = document.execCommand('insertText', false, result.formatted); } catch { /* older browsers */ }
    if (!changed || editor.value !== result.formatted) {
      editor.setRangeText(result.formatted, 0, editor.value.length, 'end');
    }
    editor.setSelectionRange(mapFormatCaret(before, result.formatted, start),
      mapFormatCaret(before, result.formatted, end));
    editor.dispatchEvent(new Event('input', {bubbles:true}));
    status.textContent = 'Formatted locally using canonical Rust Wasm';
  } catch(error) {
    status.textContent = 'Formatter unavailable';
    display('E_FORMAT: ' + String(error?.message || error), 'error');
  } finally {
    formatting = false;
    editor.readOnly = working;
    selector.disabled = working;
    runButton.disabled = working || executionSession.quarantined || sampleLoading || isUntouchedPreview();
    formatButton.disabled = checkFormatButton.disabled = working || sampleLoading || isUntouchedPreview();
  }
}

function stop() {
  if (!working) return;
  // Invalidate the old run before resolving its pending worker request.
  runGeneration++;
  executionSession.cancel();
  setRunning(false);
  if (executionSession.quarantined) {
    status.textContent = 'Execution quarantined';
    display('E_WORKER_TERMINATION: worker termination unconfirmed; execution disabled for this page session.', 'error');
  } else {
    status.textContent = 'Cancelled';
    display('Compilation or execution cancelled.', 'neutral');
  }
}
function fromHash() {
  const match = /^#code=([A-Za-z0-9_-]{1,5500})$/.exec(location.hash);
  if (!match) return null;
  try {
    const b64 = match[1].replace(/-/g, '+').replace(/_/g, '/');
    const bytes = Uint8Array.from(atob(b64), char => char.charCodeAt(0));
    const value = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return value.length <= 4096 ? value : null;
  } catch { return null; }
}
async function share() {
  const bytes = new TextEncoder().encode(editor.value);
  if (bytes.length > 4096) { display('Source too large to share in a URL.', 'error'); return; }
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  const slug = btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const url = new URL(location.href); url.hash = `code=${slug}`;
  try {
    await navigator.clipboard.writeText(url.toString());
    status.textContent = 'Share link copied';
  } catch { status.textContent = 'Copy URL from address bar'; }
  location.hash = url.hash;
}
function download() {
  if (!lastWasm) return;
  const blob = new Blob([lastWasm], { type: 'application/wasm' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = 'main.wasm';
  a.click();
  // Avoid cancelling a pending browser download by revoking synchronously.
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
function invalidateArtifact() {
  updateExampleSupport();
  lastWasm = null;
  downloadButton.disabled = true;
  bytesLabel.textContent = '—';
  diagnostics.textContent = 'No diagnostics.';
  wasmPreview.textContent = 'No compiled artifact yet.';
  if (!working) {
    const preview = isUntouchedPreview();
    runButton.disabled = executionSession.quarantined || sampleLoading || preview;
    formatButton.disabled = checkFormatButton.disabled = sampleLoading || preview;
    status.textContent = sampleLoading ? 'Loading example' :
      preview ? 'Syntax preview · compiler support pending' : 'Source edited';
    selectTab('console');
    display(sampleLoading
      ? 'Loading example. Previous Wasm artifact invalidated; Run is disabled until the source is ready.'
      : preview
        ? 'Syntax preview only. This sample is not executable by the pinned browser compiler. No Wasm artifact will be generated. Edit the source to attempt a compile.'
        : 'Source changed. Run to compile.');
  }
}
editor.addEventListener('input', invalidateArtifact);

runButton.addEventListener('click', run);
formatButton.addEventListener('click', () => formatCode(false));
checkFormatButton.addEventListener('click', () => formatCode(true));
stopButton.addEventListener('click', stop);
shareButton.addEventListener('click', share);
downloadButton.addEventListener('click', download);
status.textContent = 'Loading';
(async () => {
  const shared = fromHash();
  try { await picker.initialize(shared); } catch (error) { display(`E_HOST: ${error.message}`, 'error'); }
  status.textContent = isUntouchedPreview() ? 'Syntax preview · compiler support pending' : 'Ready';
  // Only used by the automated, local browser test; does not change normal browsing.
  const smoke = new URLSearchParams(location.search).get('smoke');
  if (smoke === '1') run();
  if (smoke === 'error') { selector.value = 'error'; editor.value = await loadSample('error'); run(); }
})();
