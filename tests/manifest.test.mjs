import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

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
