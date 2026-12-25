import { test } from 'node:test';
import assert from 'node:assert/strict';
import { murmur3_32, faviconHash } from '../shared/mmh3.js';

test('murmur3_32 标准测试向量', () => {
  assert.equal(murmur3_32(''), 0);
  assert.equal(murmur3_32('foo'), -156908512);
  assert.equal(murmur3_32('hello'), 613153351);
  assert.equal(murmur3_32('The quick brown fox jumps over the lazy dog'), 776992547);
});

// 对照值来自 Python：mmh3.hash(base64.encodebytes(bytes(n)))
// 覆盖 base64 长度恰为 76 整倍数的情况（57 字节 → 76 字符 → 只有一个结尾换行）
const PY = [
  [0, 0],
  [1, -1253000196],
  [57, 1993561383],
  [76, 1558167799],
  [114, 274942673],
  [228, -1410796934],
];

test('faviconHash 与 Python base64.encodebytes + mmh3 口径一致（含 57 字节整倍数）', () => {
  for (const [n, expected] of PY) {
    assert.equal(faviconHash(new Uint8Array(n)), expected, `${n} 字节`);
  }
});

test('murmur3_32 接受 Uint8Array 与字符串一致', () => {
  const bytes = new TextEncoder().encode('foo');
  assert.equal(murmur3_32(bytes), -156908512);
});
