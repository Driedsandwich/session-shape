// Rebuild behavior of the third-party notices plugin: when the same plugin
// instance runs again (for example `vite build --watch`), each main build must
// emit notices for that build only, while a worker build that runs inside a
// main build must still add to it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'tpn-rebuild-'));
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'fixture-app', version: '0.0.0' }));
  for (const name of ['pkg-a', 'pkg-b', 'pkg-w', 'pkg-w2']) {
    const dir = join(root, 'node_modules', name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0', license: 'MIT' }));
    writeFileSync(join(dir, 'LICENSE'), `license of ${name}\n`);
    writeFileSync(join(dir, 'index.js'), 'export default 1;\n');
  }
  return root;
}

function context(emitted, isWorker) {
  return {
    meta: { rollupVersion: '4.0.0' },
    environment: { config: { isWorker } },
    emitFile: (file) => emitted.push(file),
    error: (message) => { throw new Error(message); },
  };
}

const chunk = (ids) => ({ 'index.js': { type: 'chunk', modules: Object.fromEntries(ids.map((id) => [id, {}])) } });

test('unit_rebuild_same_instance_emits_notices_for_each_main_build', async () => {
  const { default: thirdPartyNotices } = await import('./third-party-notices.mjs');
  const root = fixture();
  try {
    const plugin = thirdPartyNotices({ root });
    plugin.configResolved({ root });
    const emitted = [];
    const main = context(emitted, false);
    plugin.buildStart?.call(main, {});
    plugin.generateBundle.call(main, {}, chunk([join(root, 'node_modules/pkg-a/index.js')]));
    plugin.buildStart?.call(main, {});
    plugin.generateBundle.call(main, {}, chunk([join(root, 'node_modules/pkg-b/index.js')]));
    assert.equal(emitted.length, 2);
    assert.match(emitted[1].source, /^pkg-b@1\.0\.0$/m);
    assert.doesNotMatch(emitted[1].source, /^pkg-a@1\.0\.0$/m);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('unit_rebuild_two_worker_builds_inside_main_build_are_kept', async () => {
  const { default: thirdPartyNotices } = await import('./third-party-notices.mjs');
  const root = fixture();
  try {
    const plugin = thirdPartyNotices({ root });
    plugin.configResolved({ root });
    const emitted = [];
    const main = context(emitted, false);
    const worker = context(emitted, true);
    plugin.buildStart?.call(main, {});
    plugin.buildStart?.call(worker, {});
    plugin.generateBundle.call(worker, {}, chunk([join(root, 'node_modules/pkg-w/index.js')]));
    plugin.buildStart?.call(worker, {});
    plugin.generateBundle.call(worker, {}, chunk([join(root, 'node_modules/pkg-w2/index.js')]));
    plugin.generateBundle.call(main, {}, chunk([join(root, 'node_modules/pkg-a/index.js')]));
    assert.equal(emitted.length, 1);
    assert.match(emitted[0].source, /^pkg-w@1\.0\.0$/m);
    assert.match(emitted[0].source, /^pkg-w2@1\.0\.0$/m);
    assert.match(emitted[0].source, /^pkg-a@1\.0\.0$/m);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
