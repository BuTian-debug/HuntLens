import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sameSite, pickJsToFetch } from '../shared/js-plan.js';

test('sameSite 用剥一段的近似', () => {
  assert.equal(sameSite('https://static.a.com/x.js', 'https://a.com/'), true);
  assert.equal(sameSite('https://b.com/x.js', 'https://a.com/'), false);
});

test('pickJsToFetch：同源放行、公共库跳过、未授权进 unauthorized、最多 30 个', () => {
  const page = 'https://a.com/page';
  const urls = [
    'https://a.com/app.js',
    'https://a.com/js/jquery-3.6.0.min.js',
    'https://static.a.com/main.js',
    'https://cdn.other.com/lib.js',
    ...Array.from({ length: 40 }, (_, i) => `https://a.com/js/chunk${i}.js`),
  ];
  const { toFetch, unauthorized } = pickJsToFetch(urls, page, []);
  assert.equal(toFetch.length, 30);
  assert.ok(toFetch.includes('https://a.com/app.js'));
  assert.ok(toFetch.includes('https://static.a.com/main.js'));
  assert.ok(!toFetch.some((u) => u.includes('jquery')));
  assert.ok(unauthorized.includes('https://cdn.other.com/lib.js'));
});
