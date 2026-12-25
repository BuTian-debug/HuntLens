import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractFromText, extractFromUrls, mergeFindings, isSkippedJs, CATEGORY_ORDER,
} from '../shared/classify.js';

const SAMPLE = `
  fetch("/api/v1/user/list");
  var u = "https://api.example.com:8443/v2/orders?id=1";
  var ip = "192.168.1.10:8080";
  var phone = "13800138000";
  var mail = "admin@example.com";
  var idcard = "110101199001011234";
  var jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
  var key = "AKIAIOSFODNN7EXAMPLE";
  var pwd = "password=hunter2";
  var a = "/static/js/app.3f2a1b.js";
  var b = "/files/report.pdf";
  var c = "/lib/xx.jar";
  var d = "https://www.w3.org/2000/svg";
`;

test('extractFromText 各类都能提取', () => {
  const r = extractFromText(SAMPLE, 'page');
  assert.ok(r.apis.some((f) => f.value.includes('/api/v1/user/list')));
  assert.ok(r.urls.some((f) => f.value === 'https://api.example.com:8443/v2/orders?id=1'));
  assert.ok(r.ips.some((f) => f.value === '192.168.1.10:8080'));
  assert.ok(r.phones.some((f) => f.value === '13800138000'));
  assert.ok(r.emails.some((f) => f.value === 'admin@example.com'));
  assert.ok(r.idcards.some((f) => f.value === '110101199001011234'));
  assert.ok(r.jwts.some((f) => f.value.startsWith('eyJhbGciOiJIUzI1NiJ9.')));
  assert.ok(r.idKeys.some((f) => f.value === 'AKIAIOSFODNN7EXAMPLE'));
  assert.ok(r.credentials.some((f) => f.value.includes('hunter2')));
  assert.ok(r.jsFiles.some((f) => f.value.includes('app.3f2a1b.js')));
  assert.ok(r.docFiles.some((f) => f.value === '/files/report.pdf'));
  assert.ok(r.moduleFiles.some((f) => f.value === '/lib/xx.jar'));
  assert.ok(r.urls.every((f) => f.source === 'page'));
});

test('黑名单域名被过滤（w3.org）', () => {
  const r = extractFromText(SAMPLE, 'page');
  assert.ok(!r.urls.some((f) => f.value.includes('w3.org')));
});

test('extractFromUrls：pathname 带 /api 归 apis，.js 归 jsFiles', () => {
  const r = extractFromUrls(['https://a.com/api/v1/x', 'https://a.com/static/app.js'], 'resource');
  assert.ok(r.apis.some((f) => f.value === '/api/v1/x'));
  assert.ok(r.jsFiles.some((f) => f.value === 'https://a.com/static/app.js'));
  assert.ok(r.urls.length >= 2);
});

test('mergeFindings 按 value 去重、保留先到的 source', () => {
  const a = { apis: [{ value: '/a', source: 'page' }] };
  const b = { apis: [{ value: '/a', source: 'js:x.js' }, { value: '/b', source: 'js:x.js' }] };
  const m = mergeFindings([a, b]);
  assert.equal(m.apis.length, 2);
  assert.equal(m.apis.find((f) => f.value === '/a').source, 'page');
});

test('isSkippedJs 识别公共库', () => {
  assert.equal(isSkippedJs('https://x.com/js/jquery-3.6.0.min.js'), true);
  assert.equal(isSkippedJs('https://x.com/js/vue.min.js'), true);
  assert.equal(isSkippedJs('https://x.com/js/app.3f2a1b.js'), false);
});

test('CATEGORY_ORDER 15 个 key', () => {
  assert.equal(CATEGORY_ORDER.length, 15);
});
