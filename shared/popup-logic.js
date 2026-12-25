// popup 的纯逻辑（不碰 DOM，方便 node 单测）

/**
 * 是不是同一页：比较 origin + pathname（不看 hash / search）
 * @param {string} resultUrl
 * @param {string} currentUrl
 */
export function isSamePage(resultUrl, currentUrl) {
  try {
    const a = new URL(resultUrl);
    const b = new URL(currentUrl);
    return a.origin === b.origin && a.pathname === b.pathname;
  } catch {
    return false;
  }
}

/** TXT 导出分组：接口 / 域名 / IP / 敏感 / 资源 / 指纹 */
const TXT_GROUPS = [
  ['接口', ['apis', 'urls']],
  ['域名', ['domains']],
  ['IP', ['ips']],
  ['敏感', ['idKeys', 'credentials', 'phones', 'emails', 'idcards', 'jwts', 'companies']],
  ['资源', ['jsFiles', 'docFiles', 'moduleFiles', 'imageFiles']],
];

/**
 * 把相对路径拼成完整 URL（绝对 URL 原样返回）
 * @param {string} value
 * @param {string} baseUrl
 */
export function resolveFullUrl(value, baseUrl) {
  const v = String(value ?? '').trim();
  if (!v) return '';
  if (/^(?:https?|wss?|ftp):/i.test(v)) return v;
  try {
    return new URL(v, baseUrl).href;
  } catch {
    return v;
  }
}

/**
 * 按关键字过滤列表（不区分大小写，匹配 value/source/path/name/label/evidence）
 * @template T
 * @param {T[]} items
 * @param {string} query
 * @returns {T[]}
 */
export function filterItemsByQuery(items, query) {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return Array.isArray(items) ? items : [];
  return (items ?? []).filter((it) => {
    if (!it) return false;
    if (typeof it === 'string') return it.toLowerCase().includes(q);
    return [it.value, it.source, it.path, it.name, it.label, it.evidence, it.keyword, it.type, it.url]
      .some((f) => f && String(f).toLowerCase().includes(q));
  });
}

/**
 * 把扫描结果转成 TXT（分类标题 + 每行一条）
 * @param {{url?:string, categories?:Record<string,Array<{value:string,source?:string}>>, fingerprints?:Array<{name:string,source?:string}>, weakCms?:Array<{name:string}>, vueRoutes?:Array<{path:string,name?:string,source?:string}>, unauthFindings?:Array<{name:string,url:string}>, passiveRisks?:Array<{value:string,label:string}>}} result
 */
export function toTxt(result) {
  const lines = [];
  const url = result?.url ?? '';
  if (url) lines.push(`# ${url}`);
  const cats = result?.categories ?? {};

  for (const [title, keys] of TXT_GROUPS) {
    const items = [];
    for (const k of keys) {
      for (const f of cats[k] ?? []) {
        if (f && f.value) items.push(f.value);
      }
    }
    if (!items.length) continue;
    lines.push('', `【${title}】`);
    for (const v of items) lines.push(v);
  }

  const routes = result?.vueRoutes ?? [];
  if (routes.length) {
    lines.push('', '【Vue 路由】');
    for (const r of routes) lines.push(r.name ? `${r.path} (${r.name})` : r.path);
  }

  const unauth = result?.unauthFindings ?? [];
  if (unauth.length) {
    lines.push('', '【未授权探测命中】');
    for (const u of unauth) lines.push(`${u.name}${u.withCookie ? ' (含 Cookie)' : ''}: ${u.url}`);
  }

  const risks = result?.passiveRisks ?? [];
  if (risks.length) {
    lines.push('', '【高危路径提示】');
    for (const r of risks) lines.push(`[${r.label}] ${r.value}`);
  }

  const fps = result?.fingerprints ?? [];
  const weak = result?.weakCms ?? [];
  if (fps.length || weak.length) {
    lines.push('', '【指纹】');
    for (const f of fps) lines.push(f.name ? `${f.name}${f.source ? ` (${f.source})` : ''}` : '');
    for (const w of weak) lines.push(`${w.name} (弱命中)`);
  }
  return lines.join('\n');
}
