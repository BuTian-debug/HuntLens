import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchCms } from '../shared/fingerprint.js';
import { isWeakCmsKeyword } from '../shared/patterns.js';

test('短/通用关键词算弱命中，长关键词算强命中', () => {
  const entries = [
    { cms: '弱CMS', type: '其他', method: 'keyword', location: 'body', keyword: ['body'] },
    { cms: '强CMS', type: '其他', method: 'keyword', location: 'body', keyword: ['Powered by StrongCMS 2.0'] },
  ];
  const r = matchCms(entries, { html: '<html><body>Powered by StrongCMS 2.0</body></html>' });
  assert.equal(r.find((x) => x.name === '弱CMS').weak, true);
  assert.equal(r.find((x) => x.name === '强CMS').weak, false);
});

test('同一 CMS 既有弱关键词又有强关键词命中时不算弱', () => {
  const entries = [
    {
      cms: '混合CMS', type: '其他', method: 'keyword', location: 'body',
      keyword: ['body', 'Static Public License 2020'],
    },
  ];
  const r = matchCms(entries, { html: '<html><body>Static Public License 2020</body></html>' });
  assert.equal(r.length, 1);
  assert.equal(r[0].weak, false);
});

test('isWeakCmsKeyword 判断', () => {
  assert.equal(isWeakCmsKeyword('body'), true);
  assert.equal(isWeakCmsKeyword('js/app'), true);
  assert.equal(isWeakCmsKeyword('Powered by'), true);
  assert.equal(isWeakCmsKeyword('name="generator"'), true);
  assert.equal(isWeakCmsKeyword('35'), true);
  assert.equal(isWeakCmsKeyword('宝塔'), false);
  assert.equal(isWeakCmsKeyword('Powered by StrongCMS 2.0'), false);
  assert.equal(isWeakCmsKeyword('wp-content/themes'), false);
});

test('isWeakCmsKeyword 挡住代码片段 / 通用英文单词 / 中文通用词', () => {
  assert.equal(isWeakCmsKeyword('location.href'), true);
  assert.equal(isWeakCmsKeyword('window.location'), true);
  assert.equal(isWeakCmsKeyword('theme'), true);
  assert.equal(isWeakCmsKeyword('redirect'), true);
  assert.equal(isWeakCmsKeyword('欢迎'), true);
  assert.equal(isWeakCmsKeyword('管理系统'), true);
  // 专名仍然算强
  assert.equal(isWeakCmsKeyword('DouPHP'), false);
  assert.equal(isWeakCmsKeyword('ThinkPHP'), false);
  assert.equal(isWeakCmsKeyword('baidu-site-verification'), false);
});

test('isWeakCmsKeyword 挡住文件名 / HTML 头泛词 / 前后端泛词', () => {
  assert.equal(isWeakCmsKeyword('login.js'), true);
  assert.equal(isWeakCmsKeyword('favicon.png'), true);
  assert.equal(isWeakCmsKeyword('FrontEnd'), true);
  assert.equal(isWeakCmsKeyword('x-ua-compatible'), true);
  assert.equal(isWeakCmsKeyword('ns-cache'), true);
});
