import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildFaviconIndex, matchFavicon } from '../shared/fingerprint.js';

const mk = (cms, hash) => ({ cms, type: '其他', method: 'faviconhash', location: 'body', keyword: [hash] });

test('favicon hash 匹配：有符号 / 无符号写法都能对上', () => {
  const entries = [mk('A系统', '689611853'), mk('B系统', '3000000000')];
  const index = buildFaviconIndex(entries);

  assert.equal(matchFavicon(entries, 689611853, index)[0].name, 'A系统');
  // 有符号 -1294967296 === 无符号 3000000000
  assert.equal(matchFavicon(entries, -1294967296, index)[0].name, 'B系统');
});

test('favicon hash 匹配：对不上返回空数组', () => {
  const entries = [mk('A系统', '689611853')];
  const index = buildFaviconIndex(entries);
  assert.deepEqual(matchFavicon(entries, 12345, index), []);
});

test('不带 index 也能匹配', () => {
  const entries = [mk('A系统', '689611853')];
  const hits = matchFavicon(entries, 689611853);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].source, 'godeyes');
  assert.equal(hits[0].matchedBy, 'faviconhash');
});
