// 冒烟：在 Node 里用假的 chrome / DOM / fetch 跑一遍 service worker 的扫描编排
// 用法：node scripts/smoke-sw.mjs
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
<script src="https://cdn.other.test/lib.js"></script>
</head><body><div class="powered">Powered by WordPress</div></body></html>`;
const APP_JS = `
  fetch("/api/v1/user/profile");
  const u = "https://api.target.test:8443/v2/orders?id=7";
  const awsKey = "AKIAIOSFODNN7EXAMPLE";
  var password = "hunter2pass";
  const ip = "10.1.2.3:8080";
`;
const OTHER_JS = `console.log('third party')`;
const JQUERY_JS = `/*! jQuery v3.6.0 */`;

// ---- 假 DOM（给 scanner.js 用） ----
function scannerResult() {
  const sandbox = {
    document: {
      title: '测试站 - 首页',
      documentElement: { outerHTML: PAGE_HTML },
      cookie: 'PHPSESSID=abc; lang=zh',
      querySelectorAll(sel) {
        if (sel === 'script[src]') {
          return [
            { src: 'https://target.test/static/js/app.9f8e7d6c.js' },
            { src: 'https://target.test/static/js/jquery-3.6.0.min.js' },
            { src: 'https://cdn.other.test/lib.js' },
          ];
        }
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
globalThis.window = { jQuery: { fn: { jquery: '3.6.0' } } };
globalThis.chrome = {
  runtime: {
    getURL: (p) => `hl-ext://${p}`,
    onMessage: { addListener() {} },
  },
  tabs: {
    get: async (id) => ({ id, url: PAGE_URL }),
    query: async () => [],
    onRemoved: { addListener() {} },
  },
  scripting: {
    executeScript: async ({ files, func, args }) => {
      if (files) return [{ result: await scannerResult() }];
      return [{ result: func(...args) }];
    },
  },
  cookies: { getAll: async () => [{ name: 'SESSION' }, { name: 'csrftoken' }] },
  storage: {
    session: {
      get: async (k) => ({ [k]: sessionStore[k] }),
      set: async (o) => Object.assign(sessionStore, o),
      remove: async (k) => { delete sessionStore[k]; },
    },
    local: { get: async () => ({}) },
  },
  permissions: { contains: async () => false },
  commands: { onCommand: { addListener() {} } },
};

// ---- 假 fetch ----
const realFetch = globalThis.fetch;
globalThis.fetch = async (url) => {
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
  if (u.endsWith('lib.js')) return new Response(OTHER_JS);
  return new Response('not found', { status: 404 });
};
void realFetch;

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
assert.deepEqual(r.unauthorizedJs, ['https://cdn.other.test/lib.js'], '第三方 JS 只记 URL 不抓文本');
assert.ok(r.headers.server === 'nginx', '应拿到响应头');
assert.ok(r.cookieNames.includes('SESSION') && r.cookieNames.includes('PHPSESSID'), '应合并 cookie 名');
assert.ok((await handleGet(1)).status === 'done', '状态应落成 done');

// 深一层递归开关：把 settings.deep 打开再扫一次，chunk-abc.js 这种 resource 已在候选里，这里只验证不炸
sessionStore['hl_settings'] = { deep: true };
const res2 = await runScan(1);
assert.ok(res2.ok, 'deep 模式应能跑完');

console.log('SMOKE OK');
