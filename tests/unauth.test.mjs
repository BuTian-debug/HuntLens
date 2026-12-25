import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tagHighRisk, findPassiveRisks, evaluateProbeResponse, UNAUTH_PROBES } from '../shared/unauth.js';

test('tagHighRisk 识别高危与中危路径', () => {
  assert.equal(tagHighRisk('/actuator/env')?.level, 'high');
  assert.equal(tagHighRisk('https://a.com/v2/api-docs')?.level, 'high');
  assert.equal(tagHighRisk('/admin/users')?.level, 'medium');
  assert.equal(tagHighRisk('/api/articles/list'), null);
});

test('findPassiveRisks 汇总 apis / urls / vueRoutes 并去重', () => {
  const risks = findPassiveRisks({
    categories: {
      apis: [{ value: '/actuator/health', source: 'js:a.js' }, { value: '/api/home', source: 'page' }],
      urls: [{ value: 'https://a.com/druid/index.html', source: 'page' }],
    },
    vueRoutes: [
      { path: '/admin/panel', source: 'runtime:vue3' },
      { path: '/actuator/health', source: 'runtime:vue3' },
    ],
  });
  assert.equal(risks.length, 3);
  assert.equal(risks[0].level, 'high', '高危排在前面');
});

test('evaluateProbeResponse 拦截 SPA HTML 回落页误报并识别真实命中', () => {
  const envProbe = UNAUTH_PROBES.find((p) => p.path === '/actuator/env');
  assert.equal(
    evaluateProbeResponse(envProbe, {
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><html><body>"propertySources":{}</body></html>',
      url: 'https://a.com/actuator/env',
    }),
    null,
    'SPA 回落 HTML 不能误报',
  );

  const hit = evaluateProbeResponse(envProbe, {
    status: 200,
    contentType: 'application/vnd.spring-boot.actuator.v3+json',
    body: '{"activeProfiles":["prod"],"propertySources":[]}',
    url: 'https://a.com/actuator/env',
  });
  assert.ok(hit);
  assert.equal(hit.path, '/actuator/env');

  const gitProbe = UNAUTH_PROBES.find((p) => p.path === '/.git/HEAD');
  assert.ok(evaluateProbeResponse(gitProbe, {
    status: 200,
    contentType: 'text/plain',
    body: 'ref: refs/heads/main\n',
    url: 'https://a.com/.git/HEAD',
  }));
});
