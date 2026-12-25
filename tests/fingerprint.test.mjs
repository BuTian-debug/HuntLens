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

test('matchCms：body / title 也不区分大小写，但强弱判定仍用原始关键词', () => {
  const entries = [
    { cms: 'DouPHP', type: 'CMS', method: 'keyword', location: 'body', keyword: ['DouPHP'] },
    { cms: '标题站', type: '其他', method: 'keyword', location: 'title', keyword: ['MyTitle'] },
  ];
  const r = matchCms(entries, { html: '<p>powered by douphp</p>', title: 'mytitle - 首页' });
  assert.deepEqual(r.map((x) => x.name).sort(), ['DouPHP', '标题站'].sort());
  // 小写后 'douphp' 会被当成通用英文词，必须仍按原始关键词判强
  assert.ok(r.every((x) => x.weak === false), 'DouPHP / MyTitle 都算强命中');
  assert.equal(r.find((x) => x.name === 'DouPHP').keyword, 'DouPHP', '展示用原始写法');
});

test('matchWappalyzer：cookie 只知道名字时不拿空值去匹配非空 pattern', () => {
  const db = {
    categories: {},
    technologies: {
      NameOnly: { cats: [], cookies: { PHPSESSID: '' } },
      NeedValue: { cats: [], cookies: { PHPSESSID: '^abc123$' } },
      MatchEmpty: { cats: [], cookies: { PHPSESSID: '.*' } },
    },
  };
  const names = matchWappalyzer(db, { cookies: { PHPSESSID: '' } }).map((x) => x.name);
  assert.ok(names.includes('NameOnly'), '只按名字判的应当命中');
  assert.ok(!names.includes('NeedValue'), '没有值就别拿空串去跑 pattern');
  assert.ok(!names.includes('MatchEmpty'), '能匹配空串的 pattern 也不该对未知值恒真');
});

test('matchCookies：cookie 名别用原型链属性误命中（constructor / toString）', () => {
  const db = {
    categories: {},
    technologies: {
      Proto: { cats: [], cookies: { constructor: '', toString: '' } },
    },
  };
  const names = matchWappalyzer(db, { cookies: { PHPSESSID: '' } }).map((x) => x.name);
  assert.deepEqual(names, []);
});

test('matchWappalyzer：js 变量支持对象/函数存在性匹配且不误命原型链', () => {
  const db = {
    categories: {},
    technologies: {
      ExistsOnly: { cats: [], js: { 'React.version': '' } },
      NeedsValue: { cats: [], js: { 'AppObj': '^1\\.0' } },
      WithVersion: { cats: [], js: { 'jQuery.fn.jquery': '^3\\.' } },
      Proto: { cats: [], js: { constructor: '', toString: '' } },
    },
  };
  const names = matchWappalyzer(db, {
    jsVars: { 'React.version': '', 'AppObj': '', 'jQuery.fn.jquery': '3.6.0' },
  }).map((x) => x.name);
  assert.ok(names.includes('ExistsOnly'), '存在性检查应命中');
  assert.ok(names.includes('WithVersion'), '带值的正则检查应命中');
  assert.ok(!names.includes('NeedsValue'), '对象无字符串值时不应拿空串测非空正则');
  assert.ok(!names.includes('Proto'), '不应误命原型链属性');
});