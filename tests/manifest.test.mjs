import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const manifest = JSON.parse(
  readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'),
);

test('MV3', () => {
  assert.equal(manifest.manifest_version, 3);
});

test('不声明全站 content_scripts', () => {
  assert.equal(manifest.content_scripts, undefined);
});

test('不声明 host_permissions', () => {
  assert.ok(!manifest.host_permissions || manifest.host_permissions.length === 0);
});

test('权限恰好是这四个', () => {
  assert.deepEqual([...manifest.permissions].sort(),
    ['activeTab', 'cookies', 'scripting', 'storage'].sort());
});

test('optional_host_permissions 恰好是 *://*/*', () => {
  assert.deepEqual(manifest.optional_host_permissions, ['*://*/*']);
});

test('popup / service worker / 快捷键 / 入口', () => {
  assert.equal(manifest.action.default_popup, 'popup/popup.html');
  assert.equal(manifest.background.service_worker, 'background/service-worker.js');
  assert.equal(manifest.background.type, 'module');
  assert.ok(manifest.commands['scan-page'], '需要 scan-page 快捷键');
});

test('图标 16/32/48/128 都在，且 PNG 尺寸与声明一致', () => {
  const want = { 16: 'icons/icon16.png', 32: 'icons/icon32.png', 48: 'icons/icon48.png', 128: 'icons/icon128.png' };
  assert.deepEqual(manifest.icons, want);
  assert.deepEqual(manifest.action.default_icon, want);
  const root = new URL('../', import.meta.url);
  for (const [size, rel] of Object.entries(want)) {
    const p = new URL(rel, root);
    assert.ok(existsSync(p), `缺少 ${rel}`);
    const buf = readFileSync(p);
    assert.deepEqual([...buf.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], `${rel} 不是 PNG`);
    const w = buf.readUInt32BE(16);
    const h = buf.readUInt32BE(20);
    assert.equal(w, Number(size), `${rel} 宽度应为 ${size}`);
    assert.equal(h, Number(size), `${rel} 高度应为 ${size}`);
  }
});
