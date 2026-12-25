import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isSamePage, toTxt, resolveFullUrl, filterItemsByQuery } from '../shared/popup-logic.js';

test('isSamePage 忽略 hash 与 query', () => {
  assert.equal(isSamePage('https://a.com/p?x=1#top', 'https://a.com/p?y=2'), true);
  assert.equal(isSamePage('https://a.com/p', 'https://a.com/q'), false);
});

test('resolveFullUrl 拼接相对路径', () => {
  assert.equal(resolveFullUrl('/api/x', 'https://a.com/page'), 'https://a.com/api/x');
  assert.equal(resolveFullUrl('https://b.com/y', 'https://a.com/page'), 'https://b.com/y');
});

test('filterItemsByQuery 不区分大小写过滤', () => {
  const items = [
    { value: '/api/Users', source: 'js:app.js' },
    { value: '/api/orders', source: 'page' },
  ];
  assert.equal(filterItemsByQuery(items, 'users').length, 1);
  assert.equal(filterItemsByQuery(items, 'app.js').length, 1);
  assert.equal(filterItemsByQuery(items, '').length, 2);
});

test('toTxt 按分类输出（含路由与未授权）', () => {
  const txt = toTxt({
    url: 'https://a.com',
    categories: { apis: [{ value: '/api/x', source: 'page' }] },
    vueRoutes: [{ path: '/admin', name: 'Admin' }],
    unauthFindings: [
      { name: 'Git HEAD 泄露', url: 'https://a.com/.git/HEAD' },
      { name: 'Actuator Health', url: 'https://a.com/actuator/health', withCookie: true },
    ],
    fingerprints: [{ name: 'Nginx', source: 'wappalyzer' }],
  });
  assert.ok(txt.includes('【接口】'));
  assert.ok(txt.includes('/api/x'));
  assert.ok(txt.includes('【Vue 路由】'));
  assert.ok(txt.includes('/admin (Admin)'));
  assert.ok(txt.includes('【未授权探测命中】'));
  assert.ok(txt.includes('Actuator Health (含 Cookie): https://a.com/actuator/health'));
  assert.ok(txt.includes('Nginx'));
});
