import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeRoutePath,
  joinRoutePath,
  extractVueRoutesFromText,
  mergeVueRoutes,
} from '../shared/vue-routes.js';

test('normalizeRoutePath & joinRoutePath', () => {
  assert.equal(normalizeRoutePath('//admin/users/'), '/admin/users');
  assert.equal(normalizeRoutePath('/'), '/');
  assert.equal(joinRoutePath('/admin', 'users'), '/admin/users');
  assert.equal(joinRoutePath('/admin', '/login'), '/login');
});

test('extractVueRoutesFromText 提取静态路由、push 调用与动态 chunk', () => {
  const js = `
    const routes = [
      { path: '/dashboard', name: 'Dashboard', component: () => import('./chunk-dash.js') },
      { path: '/admin/users', name: 'Users' },
      { path: '/static/app.js' },
    ];
    this.$router.push('/settings/profile');
    router.replace({ path: '/logout' });
  `;
  const { routes, chunks } = extractVueRoutesFromText(js, 'js:app.js');
  const paths = routes.map((r) => r.path);
  assert.ok(paths.includes('/dashboard'));
  assert.ok(paths.includes('/admin/users'));
  assert.ok(paths.includes('/settings/profile'));
  assert.ok(paths.includes('/logout'));
  assert.ok(!paths.includes('/static/app.js'), '静态资源文件不算路由');
  assert.equal(routes.find((r) => r.path === '/dashboard').name, 'Dashboard');
  assert.deepEqual(chunks, ['./chunk-dash.js']);
});

test('mergeVueRoutes 去重且运行时来源优先', () => {
  const merged = mergeVueRoutes([
    [{ path: '/admin', source: 'js:app.js' }],
    [{ path: '/admin/', name: 'AdminHome', source: 'runtime:vue3' }],
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].path, '/admin');
  assert.equal(merged[0].name, 'AdminHome');
  assert.equal(merged[0].source, 'runtime:vue3');
});
