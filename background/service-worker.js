// HuntLens service worker：消息路由、按需注入、抓取、提取、指纹匹配
import { buildCmsIndex, matchCms, buildFaviconIndex, matchFavicon, matchWappalyzer } from '../shared/fingerprint.js';
import { extractFromText, extractFromUrls, mergeFindings } from '../shared/classify.js';
import { pickJsToFetch, extractJsRefs } from '../shared/js-plan.js';
import { faviconHash } from '../shared/mmh3.js';
import { DOMAIN_BLACKLIST } from '../shared/patterns.js';
import { extractVueRoutesFromText, mergeVueRoutes } from '../shared/vue-routes.js';
import { findPassiveRisks, UNAUTH_PROBES, evaluateProbeResponse } from '../shared/unauth.js';

const RES_PREFIX = 'hl_res_';
const FETCH_TIMEOUT = 5000;
const CONCURRENCY = 4;
const WAPPALYZER_HTML_CAP = 300000; // Wappalyzer 只吃前 300KB HTML（指纹信号都在 head）
const FAVICON_MAX_BYTES = 300 * 1024;
const SCAN_BUDGET_MS = 20000; // 整轮扫描预算：超了就带着已抓到的部分出结果，别被 SW 生命周期掐死
const EXTRACT_MAX_CHARS = 8_000_000; // 所有待提取文本的总字符上限
const UNAUTHORIZED_CAP = 60; // 回传给 popup 的未授权 JS 条数上限
const SLIM_PER_CATEGORY = 200; // storage.session 存不下时每个分类保留多少条
const DEFAULT_SETTINGS = {
  maxJs: 30,
  maxJsBytes: 2 * 1024 * 1024,
  deep: false,
  blacklist: DOMAIN_BLACKLIST,
};

// ---------- 数据懒加载（SW 内存缓存 + in-flight 去重） ----------

let dataCache = null;
let dataPromise = null;

function loadData() {
  if (dataCache) return Promise.resolve(dataCache);
  if (!dataPromise) {
    dataPromise = (async () => {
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
    })();
    // 失败时清掉缓存允许下次重试；顺手挂个 handler 免得成未处理拒绝
    dataPromise.catch(() => { dataPromise = null; });
  }
  return dataPromise;
}

function numSetting(v, def, min = 0) {
  if (v === undefined || v === null || v === '') return def;
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return n < min ? min : n;
}

async function getSettings() {
  try {
    const stored = (await chrome.storage.local.get('hl_settings')).hl_settings ?? {};
    return {
      maxJs: numSetting(stored.maxJs, DEFAULT_SETTINGS.maxJs, 0),
      maxJsBytes: numSetting(stored.maxJsBytes, DEFAULT_SETTINGS.maxJsBytes, 1),
      deep: Boolean(stored.deep),
      blacklist: Array.isArray(stored.blacklist) ? stored.blacklist : DEFAULT_SETTINGS.blacklist,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

// ---------- 小工具 ----------

/** 超时用 AbortController 掐断：fetch 只等到响应头，body 读取也得在超时内 */
function abortAfter(ms) {
  const ac = new AbortController();
  // 显式带 reason：超时统一是 AbortError，调用方好区分「超时」和「被 CORS 拦」
  const timer = setTimeout(() => ac.abort(new DOMException('timeout', 'AbortError')), ms);
  return { ac, clear: () => clearTimeout(timer) };
}

/** 是不是超时（AbortError）而不是权限/网络问题 */
function isTimeoutError(e) {
  return e?.name === 'AbortError' || /abort|timeout/i.test(String(e?.message ?? ''));
}

/** 流式读 body，超过 maxBytes 立刻取消（chunked 没有 content-length，不能等读完再判） */
async function readBodyCapped(res, maxBytes) {
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    return buf.byteLength > maxBytes ? { over: buf.byteLength } : { buf };
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch { /* 忽略 */ }
      return { over: total };
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    buf.set(c, off);
    off += c.byteLength;
  }
  return { buf };
}

/**
 * GET + 读 body，**总耗时**（含读 body）不超过 ms；超了直接 abort
 * @returns {Promise<{res?:Response, buf?:Uint8Array, over?:number}>}
 */
async function fetchBytes(url, init, ms = FETCH_TIMEOUT, maxBytes = Infinity, parentSignal = null) {
  const { ac, clear } = abortAfter(ms);
  const onParentAbort = () => ac.abort(parentSignal?.reason ?? new DOMException('aborted', 'AbortError'));
  if (parentSignal) {
    if (parentSignal.aborted) onParentAbort();
    else parentSignal.addEventListener('abort', onParentAbort, { once: true });
  }
  try {
    const res = await fetch(url, { ...init, signal: ac.signal });
    if (!res.ok) {
      try {
        await res.body?.cancel();
      } catch { /* 忽略 */ }
      return { res };
    }
    const declared = Number(res.headers.get('content-length') || 0);
    if (declared && declared > maxBytes) {
      try {
        await res.body?.cancel();
      } catch { /* 忽略 */ }
      return { res, over: declared };
    }
    const { buf, over } = await readBodyCapped(res, maxBytes);
    return over ? { res, over } : { res, buf };
  } finally {
    if (parentSignal) parentSignal.removeEventListener('abort', onParentAbort);
    clear();
  }
}

function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

/** 结果太大存不下时，每个分类截断一批（note 由调用方已经塞进 logs） */
function slimState(state, note) {
  const result = state.result;
  const base = { status: state.status, url: state.url ?? result?.url ?? '', truncationWarning: note };
  if (!result) return { ...base, error: state.error ?? note };
  const categories = {};
  for (const [k, v] of Object.entries(result.categories ?? {})) {
    categories[k] = Array.isArray(v) ? v.slice(0, SLIM_PER_CATEGORY) : v;
  }
  return { ...base, result: { ...result, categories } };
}

async function setState(tabId, state) {
  const key = RES_PREFIX + tabId;
  try {
    await chrome.storage.session.set({ [key]: state });
    return true;
  } catch (e) {
    const note = `结果太大没存进 storage.session（${e?.message ?? e}），已截断保存`;
    // 只加一次：弹窗这次从 sendResponse 拿到的 result 也能看到
    if (state.result) state.result.logs = [...(state.result.logs ?? []), note];
    try {
      await chrome.storage.session.set({ [key]: slimState(state, note) });
      return false;
    } catch {
      // 再不行至少别把 scanning 留在那；且不能写成「没有 result 的 done」
      try {
        await chrome.storage.session.set({
          [key]: { status: 'error', url: state.url ?? '', error: note },
        });
      } catch { /* 真的没救了 */ }
      return false;
    }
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

/**
 * 读响应头。注意：这一步会重发一次页面 GET（MV3 没有别的拿头办法），
 * 所以尽量命中 HTTP 缓存，拿到头就立刻掐掉 body，别把整页再下一次
 */
async function fetchHeaders(pageUrl, logs) {
  const { ac, clear } = abortAfter(FETCH_TIMEOUT);
  try {
    const res = await fetch(pageUrl, {
      credentials: 'include',
      redirect: 'follow',
      cache: 'force-cache',
      signal: ac.signal,
    });
    const out = {};
    res.headers.forEach((v, k) => { out[k.toLowerCase()] = v; });
    try {
      await res.body?.cancel();
    } catch { /* 忽略 */ }
    return out;
  } catch (e) {
    logs.push(`读响应头失败（跨域重定向或网络问题）：${e.message}`);
    return {};
  } finally {
    clear();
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

/** 抓 favicon 算 fofa 口径的 hash（link rel=icon 优先，退回 /favicon.ico；并行试，最快成功者胜出） */
async function fetchFaviconHash(iconUrls, pageUrl, logs) {
  const candidates = [];
  for (const u of iconUrls ?? []) {
    if (candidates.length >= 3) break;
    if (!candidates.includes(u)) candidates.push(u);
  }
  try {
    const fallback = new URL('/favicon.ico', pageUrl).href;
    if (!candidates.includes(fallback)) candidates.push(fallback);
  } catch { /* 忽略 */ }

  const raceAc = new AbortController();
  const one = async (url) => {
    const r = await fetchBytes(url, { credentials: 'omit' }, FETCH_TIMEOUT, FAVICON_MAX_BYTES, raceAc.signal);
    if (!r.res?.ok || !r.buf || !r.buf.byteLength) throw new Error('skip');
    return { hash: faviconHash(r.buf), url };
  };

  if (!candidates.length) {
    logs.push('favicon 抓不到，跳过 favicon hash 匹配');
    return null;
  }
  try {
    return await Promise.any(candidates.map(one));
  } catch {
    logs.push('favicon 抓不到，跳过 favicon hash 匹配');
    return null;
  } finally {
    raceAc.abort(); // 胜出后立刻取消其余候选请求，别悬空到超时
  }
}

/** 并发抓 JS 文本（≤4 并发、单请求 5s 超时含读 body、单文件 ≤ maxBytes、受本轮 deadline 约束） */
async function fetchJsTexts(urls, maxBytes, logs, deadline) {
  const texts = [];
  const failedOrigins = new Set();
  let next = 0;
  let overBudget = false;
  const worker = async () => {
    while (next < urls.length) {
      if (deadline && Date.now() > deadline) {
        overBudget = true;
        return;
      }
      const url = urls[next++];
      try {
        const r = await fetchBytes(url, { credentials: 'omit' }, FETCH_TIMEOUT, maxBytes);
        if (!r.res) continue;
        if (!r.res.ok) {
          logs.push(`JS ${r.res.status} ${url}`);
          continue;
        }
        if (r.over) {
          logs.push(`JS 过大(>${maxBytes}) ${url}`);
          continue;
        }
        if (!r.buf) continue;
        texts.push({ url, text: new TextDecoder('utf-8').decode(r.buf) });
      } catch (e) {
        // 超时不算「没权限」：只是慢，别把这类 origin 塞进未授权列表反复催授权
        const timedOut = isTimeoutError(e);
        if (!timedOut) {
          const o = originOf(url);
          if (o) failedOrigins.add(o);
        }
        logs.push(`JS 抓取${timedOut ? '超时' : '失败'} ${url}：${e.message}`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, urls.length) }, worker));
  if (overBudget) logs.push('抓 JS 超出本轮时间预算，提前收手');
  return { texts, failedOrigins };
}

/** 已授权的第三方 origin（并行查，origins 数量封顶） */
async function grantedOriginsFor(urls) {
  const origins = [...new Set((urls ?? []).map(originOf).filter(Boolean))].slice(0, 50);
  const checks = await Promise.all(origins.map(async (o) => {
    try {
      return (await chrome.permissions.contains({ origins: [`${o}/*`] })) ? o : null;
    } catch {
      return null;
    }
  }));
  return checks.filter(Boolean);
}

/** 在主世界读取 Vue 2 / Vue 3 运行时 $router 路由表（最多 500 条、深度 8） */
async function readVueRoutes(tabId, logs) {
  try {
    const res = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: () => {
        const MAX_ROUTES = 500;
        const MAX_DEPTH = 8;
        const out = [];
        const seen = new Set();

        const norm = (raw) => {
          let p = String(raw ?? '').trim();
          if (!p) return '';
          if (!p.startsWith('/')) p = '/' + p;
          p = p.replace(/\/{2,}/g, '/');
          if (p.length > 1) p = p.replace(/\/+$/, '');
          return p;
        };
        const join = (parent, child) => {
          const c = String(child ?? '').trim();
          if (!c) return norm(parent);
          if (c.startsWith('/')) return norm(c);
          const p = norm(parent);
          if (!p || p === '/') return norm('/' + c);
          return norm(p + '/' + c);
        };
        const push = (path, name, source) => {
          if (out.length >= MAX_ROUTES) return;
          const p = norm(path);
          if (!p || p.length > 200 || seen.has(p)) return;
          seen.add(p);
          const item = { path: p, source };
          if (name && typeof name === 'string') item.name = name.trim().slice(0, 80);
          out.push(item);
        };
        const walk = (routes, parent, source, depth) => {
          if (!Array.isArray(routes) || depth > MAX_DEPTH || out.length >= MAX_ROUTES) return;
          for (const r of routes) {
            if (!r || typeof r !== 'object') continue;
            const full = join(parent, r.path);
            if (full) push(full, r.name, source);
            if (Array.isArray(r.children) && r.children.length) {
              walk(r.children, full || parent, source, depth + 1);
            }
          }
        };

        const candidates = [];
        for (const sel of ['#app', '#root', '#__nuxt', '#__layout']) {
          const el = document.querySelector(sel);
          if (el) candidates.push(el);
        }
        if (document.body?.firstElementChild) candidates.push(document.body.firstElementChild);

        const inspect = (el) => {
          if (!el) return false;
          let found = false;
          try {
            const v3 = el.__vue_app__;
            const r3 = v3?.config?.globalProperties?.$router;
            if (r3) {
              if (typeof r3.getRoutes === 'function') {
                for (const rt of r3.getRoutes() ?? []) {
                  if (rt?.path) push(rt.path, rt.name, 'runtime:vue3');
                }
                found = true;
              } else if (Array.isArray(r3.options?.routes)) {
                walk(r3.options.routes, '', 'runtime:vue3', 0);
                found = true;
              }
            }
          } catch { /* 忽略 */ }
          try {
            const v2 = el.__vue__;
            const r2 = v2?.$router;
            if (r2) {
              if (typeof r2.getRoutes === 'function') {
                for (const rt of r2.getRoutes() ?? []) {
                  if (rt?.path) push(rt.path, rt.name, 'runtime:vue2');
                }
                found = true;
              } else if (Array.isArray(r2.options?.routes)) {
                walk(r2.options.routes, '', 'runtime:vue2', 0);
                found = true;
              }
            }
          } catch { /* 忽略 */ }
          return found;
        };

        let hit = false;
        for (const el of candidates) {
          if (inspect(el)) hit = true;
        }
        if (!hit) {
          let checked = 0;
          for (const el of document.querySelectorAll('div, main, section')) {
            if (checked++ >= 40) break;
            if (inspect(el)) break;
          }
        }
        return out;
      },
    });
    return Array.isArray(res?.[0]?.result) ? res[0].result : [];
  } catch (e) {
    logs.push(`读 Vue 路由失败：${e.message}`);
    return [];
  }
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
            if (v !== undefined && v !== null) {
              const t = typeof v;
              if (t === 'string' || t === 'number' || t === 'boolean') {
                out[p] = String(v).slice(0, 200);
              } else if (t === 'object' || t === 'function') {
                // Wappalyzer 大部分 js 规则只判存在性（pattern 为 ""）
                out[p] = '';
              }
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

const scanningTabs = new Map(); // tabId → { url, token, promise }

/**
 * @param {number} tabId
 * @param {() => boolean} [isStale] 这一轮是否已被新的一轮取代（页面导航后又点了扫描）——是就不要写结果
 */
async function runScan(tabId, isStale = null) {
  const startedAt = Date.now();
  const logs = [];
  const deadline = startedAt + SCAN_BUDGET_MS;
  await setState(tabId, { status: 'scanning' });

  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    // 别把 scanning 留在 storage.session 里（tabId 可能被 onRemoved 漏掉）
    await setState(tabId, { status: 'error', error: '标签页不存在', url: '' });
    return { ok: false, error: '标签页不存在' };
  }
  const pageUrl = tab.url || tab.pendingUrl || '';
  if (!/^https?:/i.test(pageUrl)) {
    const error = '该页面不支持扫描（仅支持 http/https）';
    await setState(tabId, { status: 'error', error, url: pageUrl });
    return { ok: false, error };
  }

  const settings = await getSettings();
  const frames = await gatherFrames(tabId, logs);
  if (frames.length === 0) {
    const error = '页面没有可扫描的内容（可能是内建页面，或注入被拦）';
    await setState(tabId, { status: 'error', error, url: pageUrl });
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
  const first = await fetchJsTexts(plan.toFetch, settings.maxJsBytes, logs, deadline);
  let jsTexts = first.texts;

  const unauthorizedSet = new Set(plan.unauthorized);
  const pageOrigin = originOf(pageUrl);

  // 同站跨子域（如 static.a.com）虽然按同站放行，但 activeTab 只给顶层 origin 的 host 权限，
  // SW 的 fetch 会被 CORS 拦；抓失败的 origin 也塞进 unauthorized，用户才有一键授权的入口
  for (const u of plan.toFetch) {
    const o = originOf(u);
    if (!o || o === pageOrigin) continue;
    if (first.failedOrigins.has(o) && !granted.includes(o)) unauthorizedSet.add(u);
  }

  // 深一层递归：从已抓 JS 文本里再找 .js 引用，只加一层
  if (settings.deep) {
    if (Date.now() > deadline) {
      logs.push('深一层递归超出本轮时间预算，跳过');
    } else {
      const already = new Set(plan.toFetch);
      const refs = extractJsRefs(jsTexts).filter((u) => !already.has(u));
      const granted2 = await grantedOriginsFor(refs);
      const plan2 = pickJsToFetch(refs, pageUrl, granted2, { maxJs: settings.maxJs });
      if (plan2.toFetch.length) {
        const second = await fetchJsTexts(plan2.toFetch, settings.maxJsBytes, logs, deadline);
        jsTexts = jsTexts.concat(second.texts);
        for (const u of plan2.toFetch) {
          const o = originOf(u);
          if (o && o !== pageOrigin && second.failedOrigins.has(o) && !granted2.includes(o)) {
            unauthorizedSet.add(u);
          }
        }
      }
      for (const u of plan2.unauthorized) unauthorizedSet.add(u);
    }
  }

  const unauthorizedJs = [...unauthorizedSet].slice(0, UNAUTHORIZED_CAP);

  const { cmsEntries, cmsIndex, faviconIndex, techDb, jsVarPaths } = await loadData();
  const [jsVars, runtimeVueRoutes] = await Promise.all([
    readJsVars(tabId, jsVarPaths, logs),
    readVueRoutes(tabId, logs),
  ]);
  const iconUrls = [];
  for (const f of frames) for (const u of f.iconUrls ?? []) iconUrls.push(u);
  let favicon = null;
  if (Date.now() < deadline) {
    favicon = await fetchFaviconHash(iconUrls, pageUrl, logs);
  } else {
    logs.push('favicon 抓取超出本轮时间预算，跳过');
  }

  // 提取（所有文本总量封顶，避免 30×2MB JS + 5MB HTML 把 SW 拖死）
  const blacklist = Array.isArray(settings.blacklist) ? settings.blacklist : DOMAIN_BLACKLIST;
  const parts = [];
  let budget = EXTRACT_MAX_CHARS;
  let truncated = false;
  const take = (text, source) => {
    if (!text || budget <= 0) {
      if (text) truncated = true;
      return;
    }
    const slice = text.length > budget ? text.slice(0, budget) : text;
    if (slice.length < text.length) truncated = true;
    budget -= slice.length;
    parts.push(extractFromText(slice, source, { blacklist }));
  };
  for (const f of frames) take(f.html, 'page');
  for (const js of jsTexts) take(js.text, `js:${js.url}`);
  if (truncated) logs.push(`待提取文本超过 ${EXTRACT_MAX_CHARS} 字符，后面的已截断`);

  const allResourceUrls = [];
  for (const f of frames) {
    for (const u of f.resourceUrls ?? []) allResourceUrls.push(u);
    for (const u of f.scriptUrls ?? []) allResourceUrls.push(u);
  }
  parts.push(extractFromUrls(allResourceUrls, 'resource', { blacklist }));
  const categories = mergeFindings(parts);

  // 指纹
  // cookie 只有名字没值：matchCookies 遇到非空 pattern 会跳过，不拿空串去猜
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

  // Vue / SPA 路由（运行时 $router + 静态 JS 提取）
  const routeParts = [runtimeVueRoutes];
  for (const f of frames) {
    const ext = extractVueRoutesFromText(f.html, 'page');
    if (ext.routes.length) routeParts.push(ext.routes);
  }
  for (const js of jsTexts) {
    const ext = extractVueRoutesFromText(js.text, `js:${js.url}`);
    if (ext.routes.length) routeParts.push(ext.routes);
  }
  const vueRoutes = mergeVueRoutes(routeParts);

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
    unauthorizedJs,
    vueRoutes,
    passiveRisks: [],
    logs,
  };
  result.passiveRisks = findPassiveRisks(result);

  // 这一轮已经被新的一轮（页面导航后重扫）取代 → 别拿旧结果去覆盖新结果
  if (isStale?.()) return { ok: false, error: '页面已变化，这次扫描结果作废' };

  await setState(tabId, { status: 'done', result });
  return { ok: true, result };
}

/** 同一 tab 同一 URL 的扫描正在跑就复用；URL 变了（导航了）就新起一轮并作废旧轮 */
async function scanTab(tabId) {
  let url = '';
  try {
    const tab = await chrome.tabs.get(tabId);
    url = tab.url || tab.pendingUrl || '';
  } catch {
    /* 让 runScan 去报「标签页不存在」 */
  }

  const entry = scanningTabs.get(tabId);
  if (entry && entry.url === url) return entry.promise;

  const token = Symbol('scan');
  const isStale = () => scanningTabs.get(tabId)?.token !== token;
  const promise = runScan(tabId, isStale)
    .catch(async (e) => {
      const error = `扫描出错：${e?.message ?? e}`;
      if (!isStale()) await setState(tabId, { status: 'error', error, url });
      return { ok: false, error };
    })
    .finally(() => {
      if (scanningTabs.get(tabId)?.token === token) scanningTabs.delete(tabId);
    });
  scanningTabs.set(tabId, { url, token, promise });
  return promise;
}

// ---------- 手动触发的只读未授权探测（仅当前站点同源，GET + credentials: 'omit'） ----------

const PROBE_TIMEOUT_MS = 4000;
const PROBE_BUDGET_MS = 15000;
const PROBE_MAX_BYTES = 64 * 1024;

async function probeUnauth(tabId, opts = {}) {
  const withCookie = Boolean(opts.withCookie);
  const startedAt = Date.now();
  let pageUrl = '';
  try {
    const tab = await chrome.tabs.get(tabId);
    pageUrl = tab.url || tab.pendingUrl || '';
  } catch {
    return { ok: false, error: '标签页不存在' };
  }
  if (!/^https?:/i.test(pageUrl)) {
    return { ok: false, error: '仅支持 http/https 页面' };
  }
  const origin = originOf(pageUrl);
  if (!origin) return { ok: false, error: '无法解析站点地址' };

  const deadline = startedAt + PROBE_BUDGET_MS;
  const findings = [];
  let tested = 0;
  let next = 0;
  const decoder = new TextDecoder('utf-8');

  const worker = async () => {
    while (next < UNAUTH_PROBES.length) {
      if (Date.now() > deadline) return;
      const probe = UNAUTH_PROBES[next++];
      const url = origin + probe.path;
      tested++;
      try {
        const r = await fetchBytes(
          url,
          { credentials: withCookie ? 'include' : 'omit', redirect: 'manual' },
          PROBE_TIMEOUT_MS,
          PROBE_MAX_BYTES,
        );
        if (!r.res || r.res.status !== 200 || !r.buf) continue;
        const ct = r.res.headers.get('content-type') || '';
        const body = decoder.decode(r.buf);
        const hit = evaluateProbeResponse(probe, {
          status: r.res.status,
          contentType: ct,
          body,
          url,
        });
        if (hit) findings.push(withCookie ? { ...hit, withCookie: true } : hit);
      } catch {
        /* 单条失败跳过 */
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, UNAUTH_PROBES.length) }, worker));

  const state = await getState(tabId);
  if (state && state.status === 'done' && state.result && originOf(state.result.url) === origin) {
    state.result = { ...state.result, unauthFindings: findings };
    await setState(tabId, state);
  }

  return {
    ok: true,
    findings,
    tested,
    withCookie,
    durationMs: Date.now() - startedAt,
  };
}

// ---------- 消息 / 事件 ----------

async function handleGet(tabId) {
  const state = await getState(tabId);
  if (!state) return { status: 'none' };
  if (state.status === 'scanning') return { status: 'scanning' };
  if (state.status === 'error') {
    return { status: 'error', error: state.error ?? '扫描失败', url: state.url ?? '' };
  }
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
  if (msg.type === 'HL_PROBE_UNAUTH') {
    probeUnauth(msg.tabId, { withCookie: msg.withCookie }).then(sendResponse);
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
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && tab.id != null) scanTab(tab.id).catch(() => {});
  } catch { /* 忽略 */ }
});

// 方便在 SW DevTools 里手测
globalThis.__hl = { runScan, scanTab, handleGet, loadData };
