// 分类提取：把页面 / JS 文本、URL 列表归到 15 个分类里
import {
  CATEGORIES, QUOTED_PATH_RE, URL_RE, DOMAIN_RE, IP_RE, PHONE_RE, EMAIL_RE,
  IDCARD_RE, JWT_RE, COMPANY_RE, KEY_PATTERNS, GENERIC_KEY_RE, CRED_RE,
  KEY_BLACKLIST, CHINESE_BLACKLIST, DOMAIN_BLACKLIST, FILTERED_CONTENT_TYPES,
  DOMAIN_NOISE, SKIP_JS_PATTERNS,
  JS_EXT, DOC_EXT, MODULE_EXT, FONT_EXT, IMAGE_EXT,
} from './patterns.js';

/** 分类固定展示顺序 */
export const CATEGORY_ORDER = CATEGORIES;

/** 空结果骨架（15 个 key 都在） */
function emptyBuckets() {
  const out = {};
  for (const key of CATEGORY_ORDER) out[key] = [];
  return out;
}

/** 造一个按 value 去重的 push 函数 */
function makePush(out) {
  const seen = new Map(CATEGORY_ORDER.map((k) => [k, new Set()]));
  return (cat, value, source) => {
    const v = String(value ?? '').trim();
    if (!v || v.length > 2000) return;
    const set = seen.get(cat);
    if (!set || set.has(v)) return;
    set.add(v);
    out[cat].push({ value: v, source });
  };
}

function isBlacklisted(value, blacklist) {
  const v = String(value).toLowerCase();
  return blacklist.some((b) => b && v.includes(String(b).toLowerCase()));
}

/** 路径是否会落到某个"文件"分类（是就不算接口） */
function fileCategoryOf(value) {
  if (JS_EXT.test(value)) return 'jsFiles';
  if (MODULE_EXT.test(value)) return 'moduleFiles';
  if (DOC_EXT.test(value)) return 'docFiles';
  if (IMAGE_EXT.test(value)) return 'imageFiles';
  if (FONT_EXT.test(value)) return 'font';
  return null;
}

/** 引号里的路径/资源 token → 对应分类 */
function classifyToken(rawValue, source, push, blacklist) {
  const v = String(rawValue ?? '').trim();
  if (!v || v.length < 2) return;
  if (isBlacklisted(v, blacklist)) return;
  if (FILTERED_CONTENT_TYPES.includes(v.toLowerCase())) return;

  const fileCat = fileCategoryOf(v);
  if (fileCat === 'font') return;
  if (fileCat) return push(fileCat, v, source);

  // 剩下的当接口路径：太短、没有字母的都丢掉
  if (v.length <= 4) return;
  if (!/[a-zA-Z]/.test(v)) return;
  push('apis', v, source);
}

/** 完整 URL → urls + 对应文件类 / 接口（pathname+search） */
function classifyUrl(url, source, push, blacklist) {
  const v = String(url ?? '').trim();
  if (!v) return;
  if (isBlacklisted(v, blacklist)) return;
  push('urls', v, source);

  let u;
  try {
    u = new URL(v);
  } catch {
    return;
  }
  const pathWithQuery = u.pathname + (u.search || '');

  const fileCat = fileCategoryOf(u.pathname);
  if (fileCat === 'font') return;
  if (fileCat) {
    push(fileCat, v, source);
    return;
  }
  // pathname 不是文件 且 长得像路径 → 进接口
  if (u.pathname.length > 1 && !/\.[a-z0-9]{1,6}$/i.test(u.pathname)) {
    push('apis', pathWithQuery, source);
  }
}

/**
 * 从一段文本里提取（页面 HTML / JS 文本 / 响应头拼串）
 * @param {string} text
 * @param {string} source  'page' | 'js:<url>' | 'resource' | 'header' | 'cookie'
 * @param {{ blacklist?: string[] }} [opts]
 */
export function extractFromText(text, source, opts = {}) {
  const out = emptyBuckets();
  if (typeof text !== 'string' || text.length === 0) return out;

  const blacklist = opts.blacklist ?? DOMAIN_BLACKLIST;
  const push = makePush(out);

  // 1. 引号里的路径
  for (const m of text.matchAll(QUOTED_PATH_RE)) {
    classifyToken(m[1], source, push, blacklist);
  }

  // 2. 完整 URL
  for (const m of text.matchAll(URL_RE)) {
    classifyUrl(m[0], source, push, blacklist);
  }

  // 3. 域名
  for (const m of text.matchAll(DOMAIN_RE)) {
    const d = m[0].toLowerCase();
    if (isBlacklisted(d, blacklist)) continue;
    if (DOMAIN_NOISE.some((n) => d.includes(n))) continue;
    push('domains', d, source);
  }

  // 4. IP（去掉特殊地址）
  for (const m of text.matchAll(IP_RE)) {
    const ip = m[0];
    if (ip.startsWith('0.0.0.0') || ip.startsWith('255.255.255.255')) continue;
    push('ips', ip, source);
  }

  // 5. 手机号 / 邮箱 / 身份证 / JWT
  for (const m of text.matchAll(PHONE_RE)) push('phones', m[0], source);
  for (const m of text.matchAll(EMAIL_RE)) push('emails', m[0], source);
  for (const m of text.matchAll(IDCARD_RE)) push('idcards', m[0], source);
  for (const m of text.matchAll(JWT_RE)) push('jwts', m[0], source);

  // 6. 密钥
  for (const { re } of KEY_PATTERNS) {
    for (const m of text.matchAll(re)) push('idKeys', m[0], source);
  }
  for (const m of text.matchAll(GENERIC_KEY_RE)) {
    const v = m[1] ?? m[2] ?? m[3] ?? '';
    if (!v || KEY_BLACKLIST.has(v.toLowerCase())) continue;
    if (/^[\u4e00-\u9fa5]+$/.test(v)) continue;
    push('idKeys', v, source);
  }

  // 7. 凭证（user=/pass= 之类）
  for (const m of text.matchAll(CRED_RE)) {
    const value = (m[1] ?? m[2] ?? m[3] ?? '').trim();
    if (!value || value.length < 4) continue;
    if (/^[\u4e00-\u9fa5]+$/.test(value)) continue;
    if (/^coord/i.test(value) || /^(true|false|register|signUp|basic)$/i.test(value)) continue;
    if (/^\/|^https?:/i.test(value)) continue;
    if (/^[a-z0-9]+(?:[A-Z][a-z]+)+$/.test(value)) continue; // camelCase 变量名
    const keyName = m[0].split(/[:=]/)[0].replace(/['"]/g, '').trim();
    push('credentials', `${keyName}=${value}`, source);
  }

  // 8. 中文公司名
  for (const m of text.matchAll(COMPANY_RE)) {
    const v = m[0].trim();
    if (v.length < 4) continue;
    if (CHINESE_BLACKLIST.has(v)) continue;
    if (v.includes('的')) continue;
    push('companies', v, source);
  }

  return out;
}

/**
 * 从 URL 列表提取（performance resource / script src）
 * @param {string[]} urls
 * @param {string} source
 */
export function extractFromUrls(urls, source, opts = {}) {
  const out = emptyBuckets();
  if (!Array.isArray(urls) || urls.length === 0) return out;
  const blacklist = opts.blacklist ?? DOMAIN_BLACKLIST;
  const push = makePush(out);
  for (const u of urls) {
    if (typeof u !== 'string') continue;
    if (/^(https?:|wss?:)/i.test(u)) {
      classifyUrl(u, source, push, blacklist);
    } else if (u.startsWith('/') || u.startsWith('./') || u.startsWith('../')) {
      classifyToken(u, source, push, blacklist);
    }
  }
  return out;
}

/**
 * 合并多份结果：按 value 去重，保留先到的 source
 * @param {Array<Record<string, Array<{value:string, source:string}>>>} parts
 */
export function mergeFindings(parts) {
  const out = emptyBuckets();
  const push = makePush(out);
  for (const part of parts ?? []) {
    if (!part) continue;
    for (const cat of CATEGORY_ORDER) {
      for (const item of part[cat] ?? []) {
        if (!item) continue;
        push(cat, item.value, item.source);
      }
    }
  }
  return out;
}

/** 公共 JS 库（jQuery / Vue 之类）不值得抓文本 */
export function isSkippedJs(url) {
  let name = '';
  try {
    name = new URL(url).pathname.split('/').pop() || '';
  } catch {
    name = String(url).split(/[?#]/)[0].split('/').pop() || '';
  }
  if (!name) return false;
  return SKIP_JS_PATTERNS.some((re) => re.test(name));
}
