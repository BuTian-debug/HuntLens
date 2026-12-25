import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchCms, buildCmsIndex } from '../shared/fingerprint.js';

const mk = (cms, keyword, location = 'body') => ({
  cms, type: 'CMS', method: 'keyword', location, keyword: [keyword],
});

test('Aho–Corasick：前缀重叠的关键词全部命中', () => {
  const entries = [
    mk('A', '/api/user'),
    mk('B', '/api/user/list'),
    mk('C', 'user'),
    mk('D', 'not-there'),
  ];
  const index = buildCmsIndex(entries);
  const r = matchCms(entries, { html: 'fetch("/api/user/list")' }, index);
  assert.deepEqual(r.map((x) => x.name).sort(), ['A', 'B', 'C']);
});

test('Aho–Corasick：后缀命中（失败指针）也要算', () => {
  const entries = [mk('X', 'testcms'), mk('Y', 'cms')];
  const index = buildCmsIndex(entries);
  const r = matchCms(entries, { html: 'xxtestcmsyy' }, index);
  assert.deepEqual(r.map((x) => x.name).sort(), ['X', 'Y']);
});

test('带 index 与不带 index 结果一致', () => {
  const entries = [
    mk('T1', '标题词', 'title'),
    mk('H1', 'nginx', 'header'),
    mk('B1', 'Powered by X'),
  ];
  const ctx = { html: 'whatever Powered by X', title: '标题词页', headers: { server: 'nginx/1.2' } };
  const index = buildCmsIndex(entries);
  assert.deepEqual(
    matchCms(entries, ctx).map((x) => x.name).sort(),
    matchCms(entries, ctx, index).map((x) => x.name).sort(),
  );
  assert.equal(matchCms(entries, ctx, index).length, 3);
});
