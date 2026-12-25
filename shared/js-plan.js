// JS 抓取规划：哪些 JS 可以抓文本（同源 / 同站 / 已授权），哪些只记 URL
import { isSkippedJs } from './classify.js';

/** 取主机名（失败返回空串） */
function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

/**
 * 是否同站：主机名相同、或一方是另一方的子域（不做完整 PSL，够用）
 * @param {string} a
 * @param {string} b
 */
export function sameSite(a, b) {
  const ha = hostOf(a);
  const hb = hostOf(b);
  if (!ha || !hb) return false;
  if (ha === hb) return true;
  return ha.endsWith('.' + hb) || hb.endsWith('.' + ha);
}

/**
 * 规划要抓文本的 JS 列表
 * @param {string[]} scriptUrls
 * @param {string} pageUrl
 * @param {string[]} grantedOrigins  用户已授权的 origin（如 'https://cdn.other.com'）
 * @param {{maxJs?: number}} [opts]
 * @returns {{toFetch: string[], unauthorized: string[]}}
 */
export function pickJsToFetch(scriptUrls, pageUrl, grantedOrigins = [], opts = {}) {
  const maxJs = opts.maxJs ?? 30;
  const pageOrigin = originOf(pageUrl);
  const granted = new Set((grantedOrigins ?? []).map((o) => String(o).toLowerCase()));

  const toFetch = [];
  const unauthorized = [];
  const seen = new Set();

  for (const raw of scriptUrls ?? []) {
    const url = String(raw ?? '').trim();
    if (!url || seen.has(url)) continue;
    seen.add(url);
    if (!/^https?:/i.test(url)) continue;
    if (isSkippedJs(url)) continue;

    const origin = originOf(url).toLowerCase();
    const allowed = origin === pageOrigin || sameSite(url, pageUrl) || granted.has(origin);
    if (allowed) {
      if (toFetch.length < maxJs) toFetch.push(url);
    } else {
      unauthorized.push(url);
    }
  }

  return { toFetch, unauthorized };
}

/**
 * 从已抓到的 JS 文本里再抠出一层 .js 引用（深一层递归用）
 * @param {Array<{url:string, text:string}>} jsTexts
 * @returns {string[]} 绝对 URL 去重后的列表
 */
export function extractJsRefs(jsTexts) {
  const out = [];
  const re = /['"`]([^'"`\s<>]+?\.js(?:\?[^'"`\s]*)?)['"`]/gi;
  for (const item of jsTexts ?? []) {
    if (!item) continue;
    const text = typeof item === 'string' ? item : item.text;
    const base = typeof item === 'string' ? undefined : item.url;
    if (typeof text !== 'string') continue;
    for (const m of text.matchAll(re)) {
      try {
        out.push(new URL(m[1], base).href);
      } catch {
        /* 忽略坏 URL */
      }
    }
  }
  return [...new Set(out)];
}
