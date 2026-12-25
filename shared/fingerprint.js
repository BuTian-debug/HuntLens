// 指纹匹配：GodEyes CMS 指纹（keyword）+ Wappalyzer 技术栈
import { isWeakCmsKeyword } from './patterns.js';

/** 把 tech.headers / meta 的 key 统一小写 */
function lowerKeys(obj) {
  const out = {};
  if (!obj) return out;
  for (const [k, v] of Object.entries(obj)) out[String(k).toLowerCase()] = String(v);
  return out;
}

// ---------- Aho–Corasick：body 关键词多（6k 条）+ HTML 大（可到 5MB），必须一次扫描 ----------

/**
 * 建自动机（trie + fail 指针 + 输出合并）
 * @param {Array<{word:string, idx:number}>} items
 * @returns {{ nodes: Array<{c: Record<string, number>, f: number, o: number[]|null}> }}
 */
function buildAhoCorasick(items) {
  const nodes = [{ c: Object.create(null), f: 0, o: null }];
  for (const { word, idx } of items) {
    let cur = 0;
    for (let i = 0; i < word.length; i++) {
      const ch = word[i];
      let nxt = nodes[cur].c[ch];
      if (nxt === undefined) {
        nxt = nodes.length;
        nodes.push({ c: Object.create(null), f: 0, o: null });
        nodes[cur].c[ch] = nxt;
      }
      cur = nxt;
    }
    if (nodes[cur].o === null) nodes[cur].o = [];
    if (!nodes[cur].o.includes(idx)) nodes[cur].o.push(idx);
  }

  // BFS 建 fail 指针，并把 fail 的输出并到自己身上
  const queue = [];
  for (const ch in nodes[0].c) {
    const n = nodes[0].c[ch];
    nodes[n].f = 0;
    queue.push(n);
  }
  for (let qi = 0; qi < queue.length; qi++) {
    const cur = queue[qi];
    for (const ch in nodes[cur].c) {
      const child = nodes[cur].c[ch];
      let f = nodes[cur].f;
      while (f && nodes[f].c[ch] === undefined) f = nodes[f].f;
      const cand = nodes[f].c[ch];
      nodes[child].f = cand !== undefined && cand !== child ? cand : 0;

      const failOut = nodes[nodes[child].f].o;
      if (failOut) {
        nodes[child].o = nodes[child].o ? nodes[child].o.concat(failOut) : failOut.slice();
      }
      queue.push(child);
    }
  }
  return { nodes };
}

/** 扫一遍文本，把命中的条目下标塞进 hits */
function scanAhoCorasick(ac, text, hits) {
  const nodes = ac.nodes;
  let state = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    while (state && nodes[state].c[ch] === undefined) state = nodes[state].f;
    const nxt = nodes[state].c[ch];
    state = nxt === undefined ? 0 : nxt;
    const out = nodes[state].o;
    if (out) for (const idx of out) hits.add(idx);
  }
}

/**
 * 预先建好 body 关键词的自动机（同一个 entries 只需建一次）
 * @param {Array<{cms:string,type:string,method:string,location:string,keyword:string[]}>} entries
 */
export function buildCmsIndex(entries) {
  const list = (entries ?? []).filter((e) => e && e.method === 'keyword');
  const bodyItems = [];
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    if ((e.location ?? 'body') !== 'body') continue;
    for (const kw of asArray(e.keyword)) {
      // 自动机走小写：数据里 3825 个 body 关键词带大写，页面写法不一定一致
      if (kw) bodyItems.push({ word: String(kw).toLowerCase(), idx: i });
    }
  }
  return { list, bodyAc: buildAhoCorasick(bodyItems) };
}

/**
 * 匹配 GodEyes CMS 指纹
 * @param {Array<{cms:string,type:string,method:string,location:string,keyword:string[]}>} entries
 * @param {{title?:string,html?:string,headers?:Record<string,string>}} ctx
 * @param {ReturnType<typeof buildCmsIndex>} [index] 预先建好的索引（不传就现建）
 * @returns {Array<{name:string,type:string,source:'godeyes',matchedBy:string}>}
 */
export function matchCms(entries, ctx = {}, index = undefined) {
  const idx = index ?? buildCmsIndex(entries);
  const list = idx.list;
  const htmlLower = (ctx.html ?? '').toLowerCase();
  const titleLower = (ctx.title ?? '').toLowerCase();
  const headerText = Object.values(ctx.headers ?? {}).join(' ').toLowerCase();

  // body：Aho–Corasick 一次扫完（自动机与文本都是小写）
  const hitIdx = new Set();
  if (htmlLower) scanAhoCorasick(idx.bodyAc, htmlLower, hitIdx);

  const hits = new Map();

  /** 这个条目是否命中：命中的关键词是强还是弱；一个都没命中返回 null
   *  haystack 已小写；弱/强判定与展示用原始关键词（'DouPHP' 不能被小写判成通用词） */
  const judge = (e, haystack, loc) => {
    let weakKeyword = null;
    for (const kw of asArray(e.keyword)) {
      if (!kw) continue;
      const original = String(kw);
      if (!haystack.includes(original.toLowerCase())) continue;
      if (!isWeakCmsKeyword(original)) return { weak: false, keyword: original };
      if (weakKeyword === null) weakKeyword = original;
    }
    return weakKeyword === null ? null : { weak: true, keyword: weakKeyword };
  };

  const take = (i, haystack, loc) => {
    const e = list[i];
    if (!e) return;
    const prev = hits.get(e.cms);
    if (prev && !prev.weak) return; // 已经有强命中，不再改
    const judged = judge(e, haystack, loc);
    if (!judged) return;
    hits.set(e.cms, {
      name: e.cms,
      type: e.type ?? '其他',
      source: 'godeyes',
      matchedBy: `${e.method}:${e.location ?? 'body'}`,
      weak: judged.weak,
      keyword: judged.keyword,
    });
  };

  // 先按原始顺序落 body 命中
  const ordered = [...hitIdx].sort((a, b) => a - b);
  for (const i of ordered) take(i, htmlLower, 'body');

  // title / header：关键词少、haystack 小，直接 includes
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    const loc = e.location ?? 'body';
    if (loc === 'body') continue;
    const haystack = loc === 'title' ? titleLower : loc === 'header' ? headerText : '';
    if (!haystack) continue;
    take(i, haystack, loc);
  }

  return [...hits.values()];
}

// ---------- favicon hash（GodEyes 里 580 条 method=faviconhash） ----------

/** 一串 hash 值转成「有符号 / 无符号」两种十进制写法，用来对上数据里的写法 */
function hashKeys(n) {
  const num = Number(n) | 0;
  return [String(num), String(num >>> 0)];
}

/**
 * 建 favicon hash 索引：hash 字符串 → 条目下标
 * @param {Array<{cms:string,type:string,method:string,keyword:string[]}>} entries
 */
export function buildFaviconIndex(entries) {
  const list = (entries ?? []).filter((e) => e && e.method === 'faviconhash');
  const byHash = new Map();
  for (let i = 0; i < list.length; i++) {
    for (const kw of asArray(list[i].keyword)) {
      const key = String(kw ?? '').trim();
      if (!key) continue;
      if (!byHash.has(key)) byHash.set(key, []);
      byHash.get(key).push(i);
    }
  }
  return { list, byHash };
}

/**
 * 用算出来的 favicon hash 匹配 CMS
 * @param {Array<{cms:string,type:string,method:string,keyword:string[]}>} entries
 * @param {number} hash faviconHash() 的结果（有符号 int32）
 * @param {ReturnType<typeof buildFaviconIndex>} [index]
 */
export function matchFavicon(entries, hash, index = undefined) {
  const idx = index ?? buildFaviconIndex(entries);
  if (hash === null || hash === undefined) return [];
  const hits = new Map();
  for (const key of hashKeys(hash)) {
    for (const i of idx.byHash.get(key) ?? []) {
      const e = idx.list[i];
      if (!e || hits.has(e.cms)) continue;
      hits.set(e.cms, {
        name: e.cms,
        type: e.type ?? '其他',
        source: 'godeyes',
        matchedBy: 'faviconhash',
      });
    }
  }
  return [...hits.values()];
}

// ---------- Wappalyzer ----------

const REGEX_CACHE = new Map();

/** Wappalyzer 的正则字符串 → RegExp（缓存编译结果；坏正则返回 null） */
function compile(raw, flags = 'i') {
  const key = flags + '|' + raw;
  if (REGEX_CACHE.has(key)) return REGEX_CACHE.get(key);
  let re = null;
  try {
    re = new RegExp(raw, flags);
  } catch {
    re = null;
  }
  REGEX_CACHE.set(key, re);
  return re;
}

/** 去掉 `;version:\1` 这种尾巴 */
function cleanPattern(raw) {
  return String(raw).split(/\\?;version:/)[0];
}

function asArray(v) {
  if (v == null) return [];
  return Array.isArray(v) ? v : [v];
}

/** 纯字面量模式（不含正则元字符）走 indexOf，比正则扫大 HTML 快得多 */
const REGEX_META = /[\\^$.*+?()[\]{}|]/;

function matchStringList(patterns, haystack, haystackLower = null) {
  if (!haystack) return false;
  for (const p of asArray(patterns)) {
    if (p === '') return true; // 空模式 = 只要存在就算
    const raw = cleanPattern(p);
    if (!REGEX_META.test(raw)) {
      const hay = haystackLower ?? haystack;
      if (hay.includes(raw.toLowerCase())) return true;
      continue;
    }
    const re = compile(raw);
    if (re && re.test(haystack)) return true;
  }
  return false;
}

function matchHeaders(spec, headers) {
  for (const [name, pattern] of Object.entries(spec)) {
    const key = String(name).toLowerCase();
    if (!Object.hasOwn(headers, key)) continue;
    const got = headers[key];
    if (pattern === '' || pattern === undefined) return true;
    const re = compile(cleanPattern(pattern));
    if (re && re.test(got)) return true;
  }
  return false;
}

/**
 * Cookie 维度：cookies 里 name → value，value 为空串表示「只知道名字、没读值」
 * （扩展只拿 cookie 名），非空 pattern 遇到没读到值的 cookie 就跳过，别拿空串去猜
 */
function matchCookies(spec, cookies) {
  const lower = {};
  for (const [k, v] of Object.entries(cookies ?? {})) lower[String(k).toLowerCase()] = String(v ?? '');
  for (const [name, pattern] of Object.entries(spec)) {
    const key = String(name).toLowerCase();
    if (!Object.hasOwn(lower, key)) continue;
    if (pattern === '' || pattern === undefined) return true;
    const got = lower[key];
    if (!got) continue; // 没读到值
    const re = compile(cleanPattern(pattern));
    if (re && re.test(got)) return true;
  }
  return false;
}

function matchMeta(spec, meta) {
  for (const [name, pattern] of Object.entries(spec)) {
    const key = String(name).toLowerCase();
    if (!Object.hasOwn(meta, key)) continue;
    const got = meta[key];
    if (pattern === '' || pattern === undefined) return true;
    const re = compile(cleanPattern(pattern));
    if (re && re.test(got)) return true;
  }
  return false;
}

function matchJsVars(spec, jsVars) {
  for (const [path, pattern] of Object.entries(spec)) {
    if (!Object.hasOwn(jsVars, path)) continue;
    const got = jsVars[path];
    if (got === undefined || got === null) continue;
    if (pattern === '' || pattern === undefined) return true;
    if (got === '') continue; // 全局变量存在但非字符串/数字/布尔（对象/函数），不拿空串去测非空 pattern
    const re = compile(cleanPattern(pattern));
    if (re && re.test(String(got))) return true;
  }
  return false;
}

/**
 * 匹配 Wappalyzer 技术栈
 * @param {{categories:Record<string,{name:string}>, technologies:Record<string,object>}} db
 * @param {{html?:string, headers?:Record<string,string>, cookies?:Record<string,string>, scriptUrls?:string[], meta?:Record<string,string>, url?:string, jsVars?:Record<string,string>}} ctx
 * @returns {Array<{name:string, source:'wappalyzer', categories:string[], matchedBy:string[]}>}
 */
export function matchWappalyzer(db, ctx = {}) {
  const techs = db?.technologies ?? {};
  const categories = db?.categories ?? {};
  const headers = lowerKeys(ctx.headers);
  const cookies = ctx.cookies ?? {};
  const meta = lowerKeys(ctx.meta);
  const html = ctx.html ?? '';
  const htmlLower = html ? html.toLowerCase() : '';
  const scriptSpace = (ctx.scriptUrls ?? []).join(' ');
  const scriptSpaceLower = scriptSpace.toLowerCase();
  const url = ctx.url ?? '';
  const urlLower = url.toLowerCase();
  const jsVars = ctx.jsVars ?? {};

  /** name → Set(matchedBy) */
  const hits = new Map();
  const add = (name, by) => {
    if (!hits.has(name)) hits.set(name, new Set());
    const set = hits.get(name);
    if (by) set.add(by);
  };

  for (const [name, tech] of Object.entries(techs)) {
    if (!tech || typeof tech !== 'object') continue;
    let matched = false;
    if (tech.headers && matchHeaders(tech.headers, headers)) { add(name, 'headers'); matched = true; }
    if (tech.cookies && matchCookies(tech.cookies, cookies)) { add(name, 'cookies'); matched = true; }
    if (tech.html && matchStringList(tech.html, html, htmlLower)) { add(name, 'html'); matched = true; }
    if (tech.scripts && matchStringList(tech.scripts, scriptSpace, scriptSpaceLower)) { add(name, 'scripts'); matched = true; }
    if (tech.meta && matchMeta(tech.meta, meta)) { add(name, 'meta'); matched = true; }
    if (tech.url && matchStringList(tech.url, url, urlLower)) { add(name, 'url'); matched = true; }
    if (tech.js && matchJsVars(tech.js, jsVars)) { add(name, 'js'); matched = true; }
    if (matched) {
      // implies：命中即带上依赖技术（最多展开 3 层，防环）
      expandImplies(name, tech, techs, add, 0);
    }
  }

  const results = [];
  for (const [name, bySet] of hits) {
    const tech = techs[name] ?? {};
    results.push({
      name,
      source: 'wappalyzer',
      categories: asArray(tech.cats)
        .map((id) => categories[String(id)]?.name)
        .filter(Boolean),
      matchedBy: [...bySet],
    });
  }
  return results;
}

function expandImplies(name, tech, techs, add, depth) {
  if (depth >= 3) return;
  for (const implied of asArray(tech.implies)) {
    if (!implied) continue;
    if (implied === name) continue;
    add(implied, 'implies');
    const impliedTech = techs[implied];
    if (impliedTech) expandImplies(implied, impliedTech, techs, add, depth + 1);
  }
}
