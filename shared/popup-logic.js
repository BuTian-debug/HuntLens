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
 * 把扫描结果转成 TXT（分类标题 + 每行一条）
 * @param {{url?:string, categories?:Record<string,Array<{value:string,source?:string}>>, fingerprints?:Array<{name:string,source?:string}>, weakCms?:Array<{name:string}>}} result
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

  const fps = result?.fingerprints ?? [];
  const weak = result?.weakCms ?? [];
  if (fps.length || weak.length) {
    lines.push('', '【指纹】');
    for (const f of fps) lines.push(f.name ? `${f.name}${f.source ? ` (${f.source})` : ''}` : '');
    for (const w of weak) lines.push(`${w.name} (弱命中)`);
  }
  return lines.join('\n');
}
