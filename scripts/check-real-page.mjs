// 真站代理验收：node scripts/check-real-page.mjs <url> [--js]
// Node 里没有 DOM，用正则近似 content/scanner.js 的输出，再跑真实提取 + 指纹，看耗时与结果
import { readFileSync } from 'node:fs';
import { buildCmsIndex, matchCms, matchWappalyzer } from '../shared/fingerprint.js';
import { extractFromText, extractFromUrls, mergeFindings } from '../shared/classify.js';
import { pickJsToFetch } from '../shared/js-plan.js';

const url = process.argv[2];
const wantJs = process.argv.includes('--js');
if (!url) {
  console.error('用法：node scripts/check-real-page.mjs <url> [--js]');
  process.exit(1);
}

const cms = JSON.parse(readFileSync(new URL('../data/finger-cms.json', import.meta.url), 'utf8'));
const tech = JSON.parse(readFileSync(new URL('../data/technologies.json', import.meta.url), 'utf8'));

const t0 = Date.now();

const res = await fetch(url, { redirect: 'follow', headers: { 'user-agent': 'Mozilla/5.0 HuntLens-check' } });
const headers = {};
res.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
const html = (await res.text()).slice(0, 5_000_000);
const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '').trim();
const scriptUrls = [...new Set([...html.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)]
  .map((m) => { try { return new URL(m[1], url).href; } catch { return null; } })
  .filter(Boolean))];
const meta = {};
for (const m of html.matchAll(/<meta[^>]+>/gi)) {
  const tag = m[0];
  const name = tag.match(/(?:name|property|http-equiv)=["']([^"']+)["']/i)?.[1];
  const content = tag.match(/content=["']([^"']*)["']/i)?.[1];
  if (name) meta[name.toLowerCase()] ??= content ?? '';
}
const fetchedMs = Date.now() - t0;

// 抓同源/同站 JS（限 30 个，这里只看耗时，不递归）
let jsTexts = [];
if (wantJs) {
  const plan = pickJsToFetch(scriptUrls, url, []);
  const queue = plan.toFetch.slice(0, 30);
  const buf = [];
  const worker = async () => {
    while (queue.length) {
      const u = queue.shift();
      try {
        const r = await fetch(u, { credentials: 'omit' });
        if (!r.ok) continue;
        const ab = await r.arrayBuffer();
        if (ab.byteLength > 2 * 1024 * 1024) continue;
        buf.push({ url: u, text: new TextDecoder('utf-8').decode(ab) });
      } catch { /* 忽略 */ }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker));
  jsTexts = buf;
}

const t1 = Date.now();
const parts = [extractFromText(html, 'page')];
for (const js of jsTexts) parts.push(extractFromText(js.text, `js:${js.url}`));
parts.push(extractFromUrls([...scriptUrls], 'resource'));
const categories = mergeFindings(parts);
const extractMs = Date.now() - t1;

const t2 = Date.now();
const index = buildCmsIndex(cms.entries);
const buildMs = Date.now() - t2;

const t3 = Date.now();
const cmsHits = matchCms(cms.entries, { title, html, headers }, index);
const cmsMs = Date.now() - t3;

const t4 = Date.now();
const techHits = matchWappalyzer(tech, { html: html.slice(0, 300000), headers, cookies: {}, scriptUrls, meta, url, jsVars: {} });
const techMs = Date.now() - t4;

const strong = cmsHits.filter((h) => !h.weak);
const weak = cmsHits.filter((h) => h.weak);

console.log(`URL: ${url}`);
console.log(`HTML ${(html.length / 1024).toFixed(0)}KB 标题「${title.slice(0, 60)}」 JS ${scriptUrls.length} 个`);
console.log(`耗时: 拉页面 ${fetchedMs}ms | 提取 ${extractMs}ms | 建 AC 索引 ${buildMs}ms | CMS 匹配 ${cmsMs}ms | Wappalyzer ${techMs}ms`);
const counts = Object.fromEntries(Object.entries(categories).map(([k, v]) => [k, v.length]).filter(([, n]) => n > 0));
console.log('分类:', JSON.stringify(counts));
console.log('CMS 强命中:', strong.length ? strong.map((h) => `${h.name}(${h.keyword})`).join(', ') : '(无)');
console.log('CMS 弱命中:', weak.length ? weak.slice(0, 12).map((h) => `${h.name}(${h.keyword})`).join(', ') + (weak.length > 12 ? ` …共${weak.length}` : '') : '(无)');
console.log('技术栈:', techHits.map((h) => h.name).join(', ') || '(无)');
