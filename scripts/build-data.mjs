// 数据预处理：GodEyes CMS 指纹精简 + Wappalyzer 技术栈原样复制
// 用法：node scripts/build-data.mjs [GodEyes 的 finger.json] [Wappalyzer 的 technologies.json]
// 也可以用环境变量 CMS_SRC / TECH_SRC 指定源文件（这两个上游文件不在本仓库里）
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');

const DEFAULT_CMS_SRC = process.env.CMS_SRC || 'vendor/GodEyes/finger.json';
const DEFAULT_TECH_SRC = process.env.TECH_SRC || 'vendor/ApolloScanner/Assets/wappalyzer/data/technologies.json';
const OUT_CMS = resolve(ROOT, 'data/finger-cms.json');
const OUT_TECH = resolve(ROOT, 'data/technologies.json');

/**
 * 把 GodEyes 的指纹条目精简成 5 个字段
 * @param {Array<Record<string, any>>} entries
 * @returns {Array<{cms:string,type:string,method:string,location:string,keyword:string[]}>}
 */
export function trimFingerEntries(entries) {
  const out = [];
  for (const raw of entries ?? []) {
    if (!raw) continue;
    const keyword = Array.isArray(raw.keyword)
      ? raw.keyword.map((k) => String(k)).filter((k) => k.length > 0)
      : [];
    if (keyword.length === 0) continue;
    out.push({
      cms: String(raw.cms ?? '').trim() || '（未命名）',
      type: String(raw.type ?? '').trim() || '其他',
      method: String(raw.method ?? 'keyword'),
      location: String(raw.location ?? 'body'),
      keyword,
    });
  }
  return out;
}

/** 主流程：读源数据、写 data/ 下的两个文件 */
export function buildData(cmsSrc = DEFAULT_CMS_SRC, techSrc = DEFAULT_TECH_SRC) {
  const cmsRaw = JSON.parse(readFileSync(cmsSrc, 'utf8'));
  const entries = trimFingerEntries(cmsRaw.fingerprint ?? cmsRaw);
  const cmsOut = { version: 1, count: entries.length, entries };

  mkdirSync(resolve(ROOT, 'data'), { recursive: true });
  writeFileSync(OUT_CMS, JSON.stringify(cmsOut), 'utf8');
  writeFileSync(OUT_TECH, readFileSync(techSrc, 'utf8'), 'utf8');
  return { cmsCount: entries.length };
}

// 作为 CLI 运行时直接执行
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = buildData(process.argv[2], process.argv[3]);
  console.log(`[build-data] finger-cms.json: ${r.cmsCount} 条`);
  console.log(`[build-data] technologies.json: 已复制`);
}
