import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const code = readFileSync(new URL('../content/scanner.js', import.meta.url), 'utf8');

function fakeSandbox(overrides = {}) {
  return {
    document: {
      title: '示例标题',
      documentElement: { outerHTML: '<html>hi</html>' },
      cookie: 'a=1; b=2',
      querySelectorAll(sel) {
        if (sel === 'script[src]') return [{ src: 'https://a.com/app.js' }];
        if (sel === 'meta') return [{ getAttribute: (k) => ({ name: 'description', content: 'd' }[k] ?? null) }];
        return [];
      },
    },
    performance: { getEntriesByType: () => [{ name: 'https://a.com/api/x' }] },
    location: { href: 'https://a.com/p' },
    ...overrides,
  };
}

// executeScript 会把返回值结构化克隆一遍，这里用 JSON 往返模拟（跨 realm 数组原型不同）
const run = async (sandbox) => JSON.parse(JSON.stringify(await vm.runInNewContext(code, sandbox)));

test('scanner 返回约定形状', async () => {
  const r = await run(fakeSandbox());
  assert.equal(r.url, 'https://a.com/p');
  assert.equal(r.title, '示例标题');
  assert.equal(r.html, '<html>hi</html>');
  assert.deepEqual(r.scriptUrls, ['https://a.com/app.js']);
  assert.deepEqual(r.resourceUrls, ['https://a.com/api/x']);
  assert.deepEqual(r.cookieNames, ['a', 'b']);
  assert.equal(r.meta.description, 'd');
});

test('html 超过 5,000,000 字符时被截断', async () => {
  const big = 'x'.repeat(5_500_000);
  const r = await run(fakeSandbox({
    document: {
      title: 't',
      documentElement: { outerHTML: big },
      cookie: '',
      querySelectorAll: () => [],
    },
  }));
  assert.equal(r.html.length, 5_000_000);
});
