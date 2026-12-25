import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';

const fingerUrl = new URL('../data/finger-cms.json', import.meta.url);
const techUrl = new URL('../data/technologies.json', import.meta.url);

test('finger-cms.json 存在且条数正确', () => {
  const j = JSON.parse(readFileSync(fingerUrl, 'utf8'));
  assert.equal(j.version, 1);
  assert.equal(j.count, 13839);
  assert.equal(j.entries.length, 13839);
  assert.ok(statSync(fingerUrl).size < 3_500_000, '精简后应小于 3.5MB');
});

test('finger-cms 条目字段精简为 5 个', () => {
  const j = JSON.parse(readFileSync(fingerUrl, 'utf8'));
  for (const e of j.entries.slice(0, 100)) {
    assert.deepEqual(Object.keys(e).sort(), ['cms', 'keyword', 'location', 'method', 'type']);
  }
  assert.ok(j.entries.every((e) => Array.isArray(e.keyword) && e.keyword.length > 0));
});

test('technologies.json 可解析且技术数为 1422', () => {
  const db = JSON.parse(readFileSync(techUrl, 'utf8'));
  assert.equal(Object.keys(db.technologies).length, 1422);
  assert.ok(Object.keys(db.categories).length > 50);
  assert.ok(db.technologies['1C-Bitrix']);
});

test('finger-cms 的 location 都在 matchCms 支持的集合里（数据升级不会让半边指纹静默失效）', () => {
  const j = JSON.parse(readFileSync(fingerUrl, 'utf8'));
  const supported = new Set(['body', 'title', 'header']);
  const seen = new Set(j.entries.map((e) => e.location ?? 'body'));
  for (const loc of seen) assert.ok(supported.has(loc), `出现了未支持的 location：${loc}`);
});

test('faviconhash 条目都至少有一个十进制 hash 关键词', () => {
  const j = JSON.parse(readFileSync(fingerUrl, 'utf8'));
  const fh = j.entries.filter((e) => e.method === 'faviconhash');
  assert.equal(fh.length, 580);
  const bad = fh.filter((e) => !(e.keyword ?? []).some((k) => /^-?\d+$/.test(String(k).trim())));
  assert.deepEqual(bad.map((e) => e.cms), [], '有 faviconhash 条目里连一个数字 hash 都没有');
});
