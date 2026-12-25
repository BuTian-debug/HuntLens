import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchCms, matchWappalyzer } from '../shared/fingerprint.js';

const CMS_ENTRIES = [
  { cms: '测试CMS', type: 'CMS', method: 'keyword', location: 'body', keyword: ['Powered by TestCMS'] },
  { cms: '标题系统', type: '其他', method: 'keyword', location: 'title', keyword: ['标题关键字'] },
  { cms: '无关系统', type: '其他', method: 'keyword', location: 'body', keyword: ['绝不出现的词'] },
];

test('matchCms：body 与 title 都命中，source 是 godeyes', () => {
  const r = matchCms(CMS_ENTRIES, {
    title: '标题关键字 - 首页',
    html: '<html>Powered by TestCMS</html>',
    headers: {},
  });
  assert.deepEqual(r.map((x) => x.name).sort(), ['测试CMS', '标题系统'].sort());
  assert.ok(r.every((x) => x.source === 'godeyes'));
});

test('matchWappalyzer：headers / html 命中 + implies 展开 + categories 映射', () => {
  const db = {
    categories: { 1: { name: 'CMS' }, 18: { name: 'Web frameworks' } },
    technologies: {
      TestTech: { cats: [1], headers: { 'X-Powered-By': 'TestTech' }, implies: 'PHP' },
      PHP: { cats: [18] },
      HtmlTech: { cats: [1], html: 'data-htmltech' },
    },
  };
  const r = matchWappalyzer(db, {
    html: '<div data-htmltech>',
    headers: { 'x-powered-by': 'TestTech 1.0' },
    cookies: {}, scriptUrls: [], meta: {}, url: 'https://e.com/', jsVars: {},
  });
  const names = r.map((x) => x.name);
  assert.ok(names.includes('TestTech'));
  assert.ok(names.includes('HtmlTech'));
  assert.ok(names.includes('PHP'), 'implies 要展开');
  const php = r.find((x) => x.name === 'PHP');
  assert.ok(php.categories.includes('Web frameworks'));
});

test('matchWappalyzer：空 ctx 不炸', () => {
  const db = { categories: {}, technologies: { X: { cats: [] } } };
  assert.deepEqual(matchWappalyzer(db, {}), []);
});
