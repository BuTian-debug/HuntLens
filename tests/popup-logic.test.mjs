import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isSamePage, toTxt } from '../shared/popup-logic.js';

test('isSamePage 忽略 hash 与 query', () => {
  assert.equal(isSamePage('https://a.com/p?x=1#top', 'https://a.com/p?y=2'), true);
  assert.equal(isSamePage('https://a.com/p', 'https://a.com/q'), false);
});

test('toTxt 按分类输出', () => {
  const txt = toTxt({
    url: 'https://a.com',
    categories: { apis: [{ value: '/api/x', source: 'page' }] },
    fingerprints: [{ name: 'Nginx', source: 'wappalyzer' }],
  });
  assert.ok(txt.includes('【接口】'));
  assert.ok(txt.includes('/api/x'));
  assert.ok(txt.includes('Nginx'));
});
