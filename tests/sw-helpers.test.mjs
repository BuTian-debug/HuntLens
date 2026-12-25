import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sameSite, pickJsToFetch, extractJsRefs } from '../shared/js-plan.js';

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

test('pickJsToFetch：maxJs = 0 表示不抓 JS', () => {
  const { toFetch } = pickJsToFetch(['https://a.com/app.js'], 'https://a.com/', [], { maxJs: 0 });
  assert.deepEqual(toFetch, []);
});

test('extractJsRefs：吃 {url,text} 对象、按来源 URL 解析相对路径、去重', () => {
  const texts = [
    { url: 'https://a.com/static/js/app.js', text: 'const a = "chunk-1.js"; const b = `./vendor.js`;' },
    { url: 'https://a.com/static/js/app.js', text: 'require("/static/js/lazy.js?v=2")' },
    { url: 'https://a.com/js/b.js', text: "load('chunk-1.js?x=1')" },
  ];
  const refs = extractJsRefs(texts);
  assert.ok(refs.includes('https://a.com/static/js/chunk-1.js'));
  assert.ok(refs.includes('https://a.com/static/js/vendor.js'));
  assert.ok(refs.includes('https://a.com/static/js/lazy.js?v=2'));
  assert.ok(refs.includes('https://a.com/js/chunk-1.js?x=1'));
  assert.equal(new Set(refs).size, refs.length, '要去重');
});

test('extractJsRefs：坏输入不炸（字符串 / 没 text / 空数组）', () => {
  assert.deepEqual(extractJsRefs([]), []);
  assert.deepEqual(extractJsRefs([{ url: 'https://a.com/x.js' }]), []);
  assert.deepEqual(extractJsRefs([{ url: 'https://a.com/x.js', text: 'no refs here' }]), []);
});
