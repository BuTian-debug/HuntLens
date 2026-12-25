// 指纹匹配耗时基准：按 service worker 的真实用法（索引建一次、扫多次）
// 用法：node scripts/bench-fingerprint.mjs [html字节数]
import { readFileSync } from 'node:fs';
import { matchCms, buildCmsIndex, matchWappalyzer } from '../shared/fingerprint.js';

const size = Number(process.argv[2] ?? 500_000);
const cms = JSON.parse(readFileSync(new URL('../data/finger-cms.json', import.meta.url), 'utf8'));
const tech = JSON.parse(readFileSync(new URL('../data/technologies.json', import.meta.url), 'utf8'));

const html = 'x'.repeat(size) + '<html>Powered by WordPress 6.0 <script src="/wp-includes/js/jquery.js"></script>';
const ctx = { html, title: '首页', headers: { server: 'nginx', 'x-powered-by': 'PHP/8.1' } };

let t = Date.now();
const index = buildCmsIndex(cms.entries);
console.log(`buildCmsIndex  ${Date.now() - t}ms（一次）`);

t = Date.now();
const cmsHits = matchCms(cms.entries, ctx, index);
console.log(`matchCms  ${Date.now() - t}ms  hits=${cmsHits.length}  (${cmsHits.map((h) => h.name).join(', ')})`);

t = Date.now();
const techHits = matchWappalyzer(tech, {
  html,
  headers: { server: 'nginx', 'x-powered-by': 'PHP/8.1' },
  cookies: { PHPSESSID: 'abc' },
  scriptUrls: ['/wp-includes/js/jquery.js'],
  meta: {}, url: 'https://example.com/', jsVars: {},
});
console.log(`matchWappalyzer  ${Date.now() - t}ms  hits=${techHits.length}  (${techHits.map((h) => h.name).slice(0, 8).join(', ')})`);
