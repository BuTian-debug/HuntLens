// 冒烟：在 Node 里用假的 chrome / DOM / fetch 跑一遍 service worker 的扫描编排
// 用法：node scripts/smoke-sw.mjs
// 覆盖：基本扫描、弱 CMS 分流、同站跨子域 fetch 失败 → unauthorized、深一层递归、body 卡住 → 超时收场
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const scannerCode = readFileSync(ROOT + 'content/scanner.js', 'utf8');

const PAGE_URL = 'https://target.test/page';
const PAGE_HTML = `<!DOCTYPE html><html><head><title>测试站 - 首页</title>
<meta name="generator" content="WordPress 6.5">
<script src="https://target.test/static/js/app.9f8e7d6c.js"></script>
<script src="https://target.test/static/js/jquery-3.6.0.min.js"></script>
<script src="https://target.test/static/js/hang.js"></script>
<script src="https://static.target.test/sub.js"></script>
<script src="https://slow.target.test/slow.js"></script>
<script src="https://cdn.other.test/lib.js"></script>
</head><body><div class="powered">Powered by WordPress</div></body></html>`;
const APP_JS = `
  fetch("/api/v1/user/profile");
  const u = "https://api.target.test:8443/v2/orders?id=7";
  const awsKey = "AKIAIOSFODNN7EXAMPLE";
  var password = "hunter2pass";
  const ip = "10.1.2.3:8080";
  const lazy = "/static/js/deep-1.js";
`;
const DEEP_JS = `fetch("/api/v2/deep-layer");`;
const OTHER_JS = `console.log('third party')`;
const JQUERY_JS = `/*! jQuery v3.6.0 */`;

// ---- 假 DOM（给 scanner.js 用） ----
function scannerResult() {
  const scripts = [
    'https://target.test/static/js/app.9f8e7d6c.js',
    'https://target.test/static/js/jquery-3.6.0.min.js',
    'https://target.test/static/js/hang.js',
    'https://static.target.test/sub.js',
    'https://slow.target.test/slow.js',
    'https://cdn.other.test/lib.js',
  ];
  const sandbox = {
    document: {
      title: '测试站 - 首页',
      documentElement: { outerHTML: PAGE_HTML },
      cookie: 'PHPSESSID=abc; lang=zh',
      querySelectorAll(sel) {
        if (sel === 'script[src]') return scripts.map((src) => ({ src }));
        if (sel === 'meta') {
          return [{ getAttribute: (k) => ({ name: 'generator', content: 'WordPress 6.5' }[k] ?? null) }];
        }
        return [];
      },
    },
    performance: {
      getEntriesByType: () => [
        { name: 'https://target.test/api/v1/bootstrap' },
        { name: 'https://target.test/static/js/chunk-abc.js' },
      ],
    },
    location: { href: PAGE_URL },
  };
  return vm.runInNewContext(scannerCode, sandbox);
}

// ---- 假 chrome ----
const sessionStore = {};
const localStore = {};
globalThis.window = { jQuery: { fn: { jquery: '3.6.0' } } };
globalThis.chrome = {
  runtime: {
    getURL: (p) => `hl-ext://${p}`,
    onMessage: { addListener() {} },
  },
  tabs: {
    get: async (id) => {
      if (id === 500) return { id, url: 'about:blank' }; // 非 http(s) 页面
      if (id === 999) throw new Error('No tab with id: 999');
      return { id, url: PAGE_URL };
    },
    query: async () => [],
    onRemoved: { addListener() {} },
  },
  scripting: {
    executeScript: async ({ files, func, args }) => {
      if (files) return [{ result: await scannerResult() }];
      return [{ result: func(...(args ?? [])) }];
    },
  },
  cookies: { getAll: async () => [{ name: 'SESSION' }, { name: 'csrftoken' }] },
  storage: {
    session: {
      get: async (k) => ({ [k]: sessionStore[k] }),
      set: async (o) => Object.assign(sessionStore, o),
      remove: async (k) => { delete sessionStore[k]; },
    },
    local: {
      get: async (k) => (k === 'hl_settings' ? { hl_settings: localStore.hl_settings } : {}),
      set: async (o) => Object.assign(localStore, o),
    },
  },
  permissions: { contains: async () => false },
  commands: { onCommand: { addListener() {} } },
};

// ---- 假 fetch ----
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u === 'hl-ext://data/finger-cms.json') {
    return new Response(readFileSync(ROOT + 'data/finger-cms.json', 'utf8'));
  }
  if (u === 'hl-ext://data/technologies.json') {
    return new Response(readFileSync(ROOT + 'data/technologies.json', 'utf8'));
  }
  if (u === PAGE_URL) {
    return new Response(PAGE_HTML, { headers: { server: 'nginx', 'x-powered-by': 'PHP/8.1' } });
  }
  if (u.endsWith('app.9f8e7d6c.js')) return new Response(APP_JS, { headers: { 'content-length': String(APP_JS.length) } });
  if (u.endsWith('jquery-3.6.0.min.js')) return new Response(JQUERY_JS);
  if (u.endsWith('chunk-abc.js')) return new Response('const x = "/api/v1/chunk-endpoint";');
  if (u.endsWith('deep-1.js')) return new Response(DEEP_JS);
  if (u.endsWith('lib.js')) return new Response(OTHER_JS);
  if (u.endsWith('sub.js')) throw new TypeError('Failed to fetch'); // 模拟同站跨子域被 CORS 拦
  if (u.endsWith('slow.js')) {
    // 同站跨子域但只是慢：超时不能算成「未授权」
    const stream = new ReadableStream({
      start(controller) {
        init.signal?.addEventListener('abort', () => controller.error(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      },
      pull() { return new Promise(() => {}); }
    });
    return new Response(stream);
  }
  if (u.endsWith('hang.js')) {
    // 响应头回来了、body 永远不吐数据：必须靠 signal 超时掐断
    const stream = new ReadableStream({
      start(controller) {
        init.signal?.addEventListener('abort', () => controller.error(new Error('aborted')));
      },
      pull() {
        return new Promise(() => {});
      },
    });
    return new Response(stream);
  }
  return new Response('not found', { status: 404 });
};

// ---- 跑 ----
await import('../background/service-worker.js');
const { handleGet, runScan } = globalThis.__hl;
assert.deepEqual(await handleGet(1), { status: 'none' }, '未扫描时应是 none');

const t0 = Date.now();
const res = await runScan(1);
console.log(`runScan ok=${res.ok} durationMs=${res.result?.durationMs} wall=${Date.now() - t0}ms`);
if (!res.ok) {
  console.error('扫描失败:', res.error);
  process.exit(1);
}

const r = res.result;
const counts = Object.fromEntries(Object.entries(r.categories).map(([k, v]) => [k, v.length]).filter(([, n]) => n > 0));
console.log('分类:', JSON.stringify(counts));
console.log('指纹:', r.fingerprints.map((f) => `${f.name}(${f.source})`).join(', '));
console.log('cookieNames:', r.cookieNames.join(', '));
console.log('unauthorizedJs:', r.unauthorizedJs.join(', '));
console.log('logs:', r.logs.length ? r.logs : '(无)');

assert.ok(r.categories.apis.some((f) => f.value.includes('/api/v1/user/profile')), '应提取到 JS 里的接口');
assert.ok(r.categories.apis.some((f) => f.value.includes('/api/v1/bootstrap')), '应提取到运行时 resource 接口');
assert.ok(r.categories.jsFiles.length > 0, '应有 js 文件');
assert.ok(r.categories.idKeys.some((f) => f.value === 'AKIAIOSFODNN7EXAMPLE'), '应提取到 AKIA 密钥');
assert.ok(r.categories.ips.some((f) => f.value === '10.1.2.3:8080'), '应提取到内网 IP');
assert.ok(r.fingerprints.length > 0, '应至少命中一个指纹');
assert.ok(r.fingerprints.some((f) => f.source === 'wappalyzer' && f.name === 'WordPress'), '应命中 WordPress');
assert.ok(r.fingerprints.some((f) => f.source === 'godeyes' && f.name === 'wordpress'), '应命中 wordpress 这个强 CMS 指纹');
assert.ok(!r.fingerprints.some((f) => f.name === 'Canal Admin'), '通用词 js/app 命中的噪声不该进正式指纹');
assert.ok(r.weakCms.some((w) => w.name === 'Canal Admin'), '弱命中应落到 weakCms');
assert.ok(r.unauthorizedJs.includes('https://cdn.other.test/lib.js'), '第三方 JS 只记 URL 不抓文本');
assert.ok(r.unauthorizedJs.includes('https://static.target.test/sub.js'), '同站跨子域抓失败也要进 unauthorized（用户才有授权入口）');
assert.ok(r.logs.some((l) => l.includes('hang.js')), 'body 卡住的 JS 应按超时收场');
assert.ok(r.logs.some((l) => l.includes('超时') && l.includes('slow.js')), '慢 JS 应记成超时');
assert.ok(!r.unauthorizedJs.includes('https://slow.target.test/slow.js'), '超时不算未授权，别反复催用户授权');
assert.ok(r.headers.server === 'nginx', '应拿到响应头');
assert.ok(r.cookieNames.includes('SESSION') && r.cookieNames.includes('PHPSESSID'), '应合并 cookie 名');
assert.ok((await handleGet(1)).status === 'done', '状态应落成 done');
assert.ok(!r.categories.apis.some((f) => f.value.includes('/api/v2/deep-layer')), 'deep 关着时不该去抓第二层 JS');

// 深一层递归：把 settings.deep 写进 chrome.storage.local，应该抓到 deep-1.js 并抽出里面的接口
localStore.hl_settings = { deep: true };
const res2 = await runScan(1);
assert.ok(res2.ok, 'deep 模式应能跑完');
assert.ok(
  res2.result.categories.apis.some((f) => f.value.includes('/api/v2/deep-layer')),
  'deep 模式应抓到第二层 JS 里的接口',
);

// 失败态要带 url（popup 靠它判断这是不是「当前这一页」的旧错误）
const resBad = await runScan(500);
assert.equal(resBad.ok, false);
assert.equal(resBad.error, '该页面不支持扫描（仅支持 http/https）');
const errState = sessionStore['hl_res_500'];
assert.equal(errState?.status, 'error');
assert.equal(errState?.url, 'about:blank', 'error 状态必须带上出错的页面 URL');
const gotBad = await handleGet(500);
assert.equal(gotBad.status, 'error');
assert.equal(gotBad.url, 'about:blank', 'HL_GET 回给 popup 的 error 也要带 url');

// 标签页没了 → 直接失败（不写状态）
const resGone = await runScan(999);
assert.equal(resGone.ok, false);
assert.equal(resGone.error, '标签页不存在');

console.log('SMOKE OK');
