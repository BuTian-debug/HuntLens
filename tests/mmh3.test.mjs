import { test } from 'node:test';
import assert from 'node:assert/strict';
import { murmur3_32, faviconHash } from '../shared/mmh3.js';

test('murmur3_32 标准测试向量', () => {
  assert.equal(murmur3_32(''), 0);
  assert.equal(murmur3_32('foo'), -156908512);
  assert.equal(murmur3_32('hello'), 613153351);
  assert.equal(murmur3_32('The quick brown fox jumps over the lazy dog'), 776992547);
});

test('faviconHash = mmh3(base64 每 76 字换行 + 结尾换行)', () => {
  const bytes = new TextEncoder().encode('a'.repeat(100));
  const b64 = Buffer.from(bytes).toString('base64').replace(/(.{76})/g, '$1\n') + '\n';
  assert.equal(faviconHash(bytes), murmur3_32(b64));
});

test('murmur3_32 接受 Uint8Array 与字符串一致', () => {
  const bytes = new TextEncoder().encode('foo');
  assert.equal(murmur3_32(bytes), -156908512);
});
