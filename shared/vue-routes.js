// Vue / SPA 前端路由提取（静态 JS 解析 + 运行时 $router 结果合并）

const SKIP_ROUTE_EXT_RE = /\.(js|mjs|cjs|jsx|ts|tsx|css|less|scss|map|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|eot|otf|mp3|mp4|pdf|zip)(?:\?|$)/i;
const ROUTE_PATH_RE = /\bpath\s*:\s*['"`](\/[a-zA-Z0-9_\-/:*.]*)['"`](?:[^{}]{0,120}\bname\s*:\s*['"`]([^'"`\s]{1,60})['"`])?/g;
const ROUTER_CALL_RE = /(?:\$router|router)\s*\.\s*(?:push|replace)\s*\(\s*(?:['"`](\/[a-zA-Z0-9_\-/:*.?]*)['"`]|\{[^{}]{0,120}\bpath\s*:\s*['"`](\/[a-zA-Z0-9_\-/:*.?]*)['"`])/g;
const DYNAMIC_IMPORT_RE = /\bimport\s*\(\s*['"`]([^'"`\s<>]+\.(?:js|mjs)(?:\?[^'"`\s]*)?)['"`]\s*\)/g;

/** 规范化路由路径（去掉末尾多余斜杠，根路径保留 '/'） */
export function normalizeRoutePath(raw) {
  let p = String(raw ?? '').trim();
  if (!p) return '';
  if (!p.startsWith('/')) p = '/' + p;
  p = p.replace(/\/{2,}/g, '/');
  if (p.length > 1) p = p.replace(/\/+$/, '');
  return p;
}

/** 拼接父子路由路径 */
export function joinRoutePath(parent, child) {
  const c = String(child ?? '').trim();
  if (!c) return normalizeRoutePath(parent);
  if (c.startsWith('/')) return normalizeRoutePath(c);
  const p = normalizeRoutePath(parent);
  if (!p || p === '/') return normalizeRoutePath('/' + c);
  return normalizeRoutePath(`${p}/${c}`);
}

function isGoodRoute(path) {
  if (!path || path.length > 200) return false;
  if (path === '/*') return false;
  if (SKIP_ROUTE_EXT_RE.test(path)) return false;
  if (/[\s<>(){}\\;,]/.test(path)) return false;
  if (path.length > 1 && !/[a-zA-Z0-9]/.test(path)) return false;
  return true;
}

/**
 * 从 JS / HTML 文本中静态提取 Vue / SPA 路由与懒加载 chunk
 * @param {string} text
 * @param {string} source
 * @returns {{ routes: Array<{path:string, name?:string, source:string}>, chunks: string[] }}
 */
export function extractVueRoutesFromText(text, source = 'js') {
  const routes = [];
  const chunks = [];
  if (typeof text !== 'string' || !text) return { routes, chunks };

  const seenRoute = new Map();
  const pushRoute = (rawPath, name) => {
    const path = normalizeRoutePath(rawPath);
    if (!isGoodRoute(path)) return;
    const prev = seenRoute.get(path);
    if (prev) {
      if (!prev.name && name) prev.name = String(name).trim();
      return;
    }
    const item = { path, source };
    if (name) item.name = String(name).trim();
    seenRoute.set(path, item);
    routes.push(item);
  };

  for (const m of text.matchAll(ROUTE_PATH_RE)) {
    pushRoute(m[1], m[2]);
  }
  for (const m of text.matchAll(ROUTER_CALL_RE)) {
    pushRoute(m[1] || m[2], undefined);
  }

  const chunkSet = new Set();
  for (const m of text.matchAll(DYNAMIC_IMPORT_RE)) {
    const ref = m[1];
    if (ref && !chunkSet.has(ref)) {
      chunkSet.add(ref);
      chunks.push(ref);
    }
  }

  return { routes, chunks };
}

/**
 * 合并多份路由列表（运行时来源优先，保留有 name 的条目）
 * @param {Array<Array<{path:string, name?:string, source:string}>>} parts
 * @param {number} [limit]
 */
export function mergeVueRoutes(parts, limit = 500) {
  const byPath = new Map();
  const isRuntime = (src) => String(src ?? '').startsWith('runtime:');

  for (const list of parts ?? []) {
    for (const raw of list ?? []) {
      if (!raw || !raw.path) continue;
      const path = normalizeRoutePath(raw.path);
      if (!isGoodRoute(path)) continue;
      const name = raw.name ? String(raw.name).trim() : '';
      const source = String(raw.source ?? '');
      const prev = byPath.get(path);
      if (!prev) {
        if (byPath.size >= limit) continue;
        byPath.set(path, name ? { path, name, source } : { path, source });
        continue;
      }
      if (!prev.name && name) prev.name = name;
      if (!isRuntime(prev.source) && isRuntime(source)) prev.source = source;
    }
  }

  return [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
}
