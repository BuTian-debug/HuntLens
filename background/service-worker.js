// HuntLens service worker：消息路由、按需注入、抓取、提取、指纹匹配
import { buildCmsIndex, matchCms, buildFaviconIndex, matchFavicon, matchWappalyzer } from '../shared/fingerprint.js';
import { extractFromText, extractFromUrls, mergeFindings } from '../shared/classify.js';
import { pickJsToFetch } from '../shared/js-plan.js';
import { faviconHash } from '../shared/mmh3.js';
import { DOMAIN_BLACKLIST } from '../shared/patterns.js';

const RES_PREFIX = 'hl_res_';
const FETCH_TIMEOUT = 5000;
const CONCURRENCY = 4;
const WAPPALYZER_HTML_CAP = 300000; // Wappalyzer 只吃前 300KB HTML（指纹信号都在 head）
const DEFAULT_SETTINGS = {
  maxJs: 30,
  maxJsBytes: 2 * 1024 * 1024,
  deep: false,
  blacklist: DOMAIN_BLACKLIST,
};

// ---------- 数据懒加载（SW 内存缓存） ----------

let dataCache = null;

async function loadData() {
  if (dataCache) return dataCache;
  const cmsRaw = await (await fetch(chrome.runtime.getURL('data/finger-cms.json'))).json();
  const techDb = await (await fetch(chrome.runtime.getURL('data/technologies.json'))).json();
  const jsVarPaths = new Set();
  for (const tech of Object.values(techDb.technologies ?? {})) {
    if (tech && tech.js && typeof tech.js === 'object') {
      for (const path of Object.keys(tech.js)) jsVarPaths.add(path);
    }
  }
  dataCache = {
    cmsEntries: cmsRaw.entries ?? [],
    cmsIndex: buildCmsIndex(cmsRaw.entries ?? []),
    faviconIndex: buildFaviconIndex(cmsRaw.entries ?? []),
    techDb,
    jsVarPaths: [...jsVarPaths],
  };
  return dataCache;
}

async function getSettings() {
  try {
    const stored = await chrome.storage.local.get('hl_settings');
    return { ...DEFAULT_SETTINGS, ...(stored.hl_settings ?? {}) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

// ---------- 小工具 ----------

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} 超时 ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function fetchWithTimeout(url, init, ms = FETCH_TIMEOUT) {
  return withTimeout(fetch(url, init), ms, url);
}

function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

async function setState(tabId, state) {
  try {
    await chrome.storage.session.set({ [RES_PREFIX + tabId]: state });
  } catch {
    /* storage.session 不可用就忽略 */
  }
}

async function getState(tabId) {
  try {
    const got = await chrome.storage.session.get(RES_PREFIX + tabId);
    return got[RES_PREFIX + tabId] ?? null;
  } catch {
    return null;
  }
}

// ---------- 扫描各步 ----------

/** 注入 scanner（allFrames；失败退回顶层 frame） */
async function gatherFrames(tabId, logs) {
  const out = [];
  const collect = (res) => {
    for (const r of res ?? []) {
      if (r && r.result) out.push(r.result);
    }
  };
  try {
    collect(await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: ['content/scanner.js'],
    }));
  } catch (e) {
    logs.push(`allFrames 注入失败，退回顶层 frame：${e.message}`);
    try {
      collect(await chrome.scripting.executeScript({
        target: { tabId },
        files: ['content/scanner.js'],
      }));
    } catch (e2) {
      logs.push(`注入失败：${e2.message}`);
    }
  }
  return out;
}

async function fetchHeaders(pageUrl, logs) {
  try {
    const res = await fetchWithTimeout(pageUrl, { credentials: 'include', redirect: 'follow' });
    const out = {};
    res.headers.forEach((v, k) => { out[k.toLowerCase()] = v; });
    return out;
  } catch (e) {
    logs.push(`读响应头失败：${e.message}`);
    return {};
  }
}

async function fetchCookieNames(pageUrl, frames, logs) {
  const names = new Set();
  try {
    const list = await chrome.cookies.getAll({ url: pageUrl });
    for (const c of list ?? []) if (c.name) names.add(c.name);
  } catch (e) {
    logs.push(`读 cookie 失败：${e.message}`);
  }
  for (const f of frames) for (const n of f.cookieNames ?? []) names.add(n);
  return [...names];
}

/** 抓 favicon 算 fofa 口径的 hash（页面 link rel=icon 优先，退回 /favicon.ico） */
async function fetchFaviconHash(iconUrls, pageUrl, logs) {
  const tried = [];
  for (const u of iconUrls ?? []) {
    if (tried.length >= 3) break;
    tried.push(u);
  }
  try {
    tried.push(new URL('/favicon.ico', pageUrl).href);
  } catch { /* 忽略 */ }

  for (const url of tried) {
    try {
      const res = await fetchWithTimeout(url, { credentials: 'omit' }, FETCH_TIMEOUT);
      if (!res.ok) continue;
      const ab = await res.arrayBuffer();
      if (!ab.byteLength || ab.byteLength > 300 * 1024) continue;
      return { hash: faviconHash(new Uint8Array(ab)), url };
    } catch { /* 试下一个 */ }
  }
  logs.push('favicon 抓不到，跳过 favicon hash 匹配');
  return null;
}

/** 并发抓 JS 文本（≤4 并发、5s 超时、单文件 ≤ maxBytes） */
async function fetchJsTexts(urls, maxBytes, logs) {
  const queue = [...urls];
  const results = [];
  const worker = async () => {
    while (queue.length) {
      const url = queue.shift();
      try {
        const res = await fetchWithTimeout(url, { credentials: 'omit' }, FETCH_TIMEOUT);
        if (!res.ok) { logs.push(`JS ${res.status} ${url}`); continue; }
        const declared = Number(res.headers.get('content-length') || 0);
        if (declared && declared > maxBytes) { logs.push(`JS 过大(${declared}) ${url}`); continue; }
        const buf = await res.arrayBuffer();
        if (buf.byteLength > maxBytes) { logs.push(`JS 过大(${buf.byteLength}) ${url}`); continue; }
        results.push({ url, text: new TextDecoder('utf-8').decode(buf) });
      } catch (e) {
        logs.push(`JS 抓取失败 ${url}：${e.message}`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
  return results;
}

/** 已授权的第三方 origin */
async function grantedOriginsFor(urls) {
  const origins = [...new Set(urls.map(originOf).filter(Boolean))];
  const granted = [];
  for (const o of origins) {
    try {
      if (await chrome.permissions.contains({ origins: [`${o}/*`] })) granted.push(o);
    } catch {
      /* 忽略 */
    }
  }
  return granted;
}

/** 从 JS 文本里再抠出 .js 引用（深一层递归用） */
function extractJsRefs(texts) {
  const out = [];
  const re = /['"`]([^'"`\s<>]+?\.js(?:\?[^'"`\s]*)?)['"`]/gi;
  for (const t of texts) {
    for (const m of t.matchAll(re)) {
      try {
        out.push(new URL(m[1], t.url).href);
      } catch {
        /* 忽略坏 URL */
      }
    }
  }
  return [...new Set(out)];
}

/** 在主世界读 Wappalyzer js 变量 */
async function readJsVars(tabId, paths, logs) {
  if (!paths?.length) return {};
  try {
    const res = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: (list) => {
        const out = {};
        for (const p of list) {
          try {
            const v = String(p).split('.').reduce((o, k) => (o == null ? undefined : o[k]), window);
            if (v !== undefined && v !== null && (typeof v === 'string' || typeof v === 'number')) {
              out[p] = String(v).slice(0, 200);
            }
          } catch {
            /* 忽略 */
          }
        }
        return out;
      },
      args: [paths],
    });
    return res?.[0]?.result ?? {};
  } catch (e) {
    logs.push(`读 JS 变量失败：${e.message}`);
    return {};
  }
}

// ---------- 主扫描 ----------

const scanningTabs = new Map();

async function runScan(tabId) {
  const startedAt = Date.now();
  const logs = [];
  await setState(tabId, { status: 'scanning' });

  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    return { ok: false, error: '标签页不存在' };
  }
  const pageUrl = tab.url || tab.pendingUrl || '';
  if (!/^https?:/i.test(pageUrl)) {
    const error = '该页面不支持扫描（仅支持 http/https）';
    await setState(tabId, { status: 'error', error });
    return { ok: false, error };
  }

  const settings = await getSettings();
  const frames = await gatherFrames(tabId, logs);
  if (frames.length === 0) {
    const error = '页面没有可扫描的内容（可能是内建页面，或注入被拦）';
    await setState(tabId, { status: 'error', error });
    return { ok: false, error };
  }

  const headers = await fetchHeaders(pageUrl, logs);
  const cookieNames = await fetchCookieNames(pageUrl, frames, logs);

  // JS 候选：各 frame 的 script src + 运行时 resource 里的 .js
  const candidateJs = [];
  for (const f of frames) {
    for (const u of f.scriptUrls ?? []) candidateJs.push(u);
    for (const u of f.resourceUrls ?? []) if (/\.js(?:\?|$)/i.test(u)) candidateJs.push(u);
  }
  const granted = await grantedOriginsFor(candidateJs);
  const plan = pickJsToFetch(candidateJs, pageUrl, granted, { maxJs: settings.maxJs });
  let jsTexts = await fetchJsTexts(plan.toFetch, settings.maxJsBytes, logs);

  // 深一层递归：从已抓 JS 文本里再找 .js 引用，只加一层
  if (settings.deep) {
    const refs = extractJsRefs(jsTexts);
    const granted2 = await grantedOriginsFor(refs);
    const plan2 = pickJsToFetch(refs, pageUrl, granted2, { maxJs: settings.maxJs });
    const already = new Set(plan.toFetch);
    const more = plan2.toFetch.filter((u) => !already.has(u));
    if (more.length) {
      jsTexts = jsTexts.concat(await fetchJsTexts(more, settings.maxJsBytes, logs));
    }
  }

  const { cmsEntries, cmsIndex, faviconIndex, techDb, jsVarPaths } = await loadData();
  const jsVars = await readJsVars(tabId, jsVarPaths, logs);
  const iconUrls = [];
  for (const f of frames) for (const u of f.iconUrls ?? []) iconUrls.push(u);
  const favicon = await fetchFaviconHash(iconUrls, pageUrl, logs);

  // 提取
  const blacklist = Array.isArray(settings.blacklist) ? settings.blacklist : DOMAIN_BLACKLIST;
  const parts = [];
  for (const f of frames) parts.push(extractFromText(f.html, 'page', { blacklist }));
  for (const js of jsTexts) parts.push(extractFromText(js.text, `js:${js.url}`, { blacklist }));
  const allResourceUrls = [];
  for (const f of frames) {
    for (const u of f.resourceUrls ?? []) allResourceUrls.push(u);
    for (const u of f.scriptUrls ?? []) allResourceUrls.push(u);
  }
  parts.push(extractFromUrls(allResourceUrls, 'resource', { blacklist }));
  const categories = mergeFindings(parts);

  // 指纹
  const cookieMap = {};
  for (const n of cookieNames) cookieMap[n] = '';
  const fingerprints = [];
  const weakCms = []; // 关键词太通用（js/app、body…）的弱命中，单独列，不混进正式指纹
  const fpSeen = new Set();
  const pushFp = (fp) => {
    const key = `${fp.source}:${fp.name}`;
    if (fpSeen.has(key)) return;
    fpSeen.add(key);
    fingerprints.push(fp);
  };
  for (const f of frames) {
    for (const hit of matchCms(cmsEntries, { title: f.title, html: f.html, headers }, cmsIndex)) {
      if (hit.weak) {
        if (!weakCms.some((w) => w.name === hit.name)) {
          weakCms.push({ name: hit.name, type: hit.type, keyword: hit.keyword });
        }
        continue;
      }
      pushFp(hit);
    }
    for (const hit of matchWappalyzer(techDb, {
      html: (f.html ?? '').slice(0, WAPPALYZER_HTML_CAP),
      headers,
      cookies: cookieMap,
      scriptUrls: f.scriptUrls ?? [],
      meta: f.meta ?? {},
      url: f.url ?? pageUrl,
      jsVars,
    })) pushFp(hit);
  }

  if (favicon) {
    for (const hit of matchFavicon(cmsEntries, favicon.hash, faviconIndex)) pushFp(hit);
  }

  const result = {
    url: pageUrl,
    scannedAt: Date.now(),
    durationMs: Date.now() - startedAt,
    categories,
    fingerprints,
    weakCms,
    faviconHash: favicon?.hash ?? null,
    headers,
    cookieNames,
    frames: frames.map((f) => f.url).filter(Boolean),
    unauthorizedJs: plan.unauthorized,
    logs,
  };

  await setState(tabId, { status: 'done', result });
  return { ok: true, result };
}

/** 同一 tab 的扫描正在跑就复用 */
function scanTab(tabId) {
  if (scanningTabs.has(tabId)) return scanningTabs.get(tabId);
  const p = runScan(tabId)
    .catch((e) => {
      const error = `扫描出错：${e?.message ?? e}`;
      setState(tabId, { status: 'error', error });
      return { ok: false, error };
    })
    .finally(() => scanningTabs.delete(tabId));
  scanningTabs.set(tabId, p);
  return p;
}

// ---------- 消息 / 事件 ----------

async function handleGet(tabId) {
  const state = await getState(tabId);
  if (!state) return { status: 'none' };
  if (state.status === 'scanning') return { status: 'scanning' };
  if (state.status === 'error') return { status: 'error', error: state.error ?? '扫描失败' };
  return { status: 'done', result: state.result };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string') return undefined;
  if (msg.type === 'HL_GET') {
    handleGet(msg.tabId).then(sendResponse);
    return true;
  }
  if (msg.type === 'HL_SCAN') {
    scanTab(msg.tabId).then(sendResponse);
    return true;
  }
  return undefined;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  scanningTabs.delete(tabId);
  chrome.storage.session.remove(RES_PREFIX + tabId).catch(() => {});
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'scan-page') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab && tab.id != null) scanTab(tab.id);
});

// 方便在 SW DevTools 里手测
globalThis.__hl = { runScan, scanTab, handleGet, loadData };
