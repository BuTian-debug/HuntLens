// 高危路径被动高亮 + 手动触发的只读未授权探测（严格 GET + 特征校验防 SPA 误报）

/** 被动高危路径规则（从已提取的 apis / urls / vueRoutes 里直接标出，零额外请求） */
export const HIGH_RISK_RULES = [
  { re: /(?:^|\/)actuator(?:\/|$|\?)/i, level: 'high', label: 'Actuator' },
  { re: /(?:^|\/)(?:swagger-ui|swagger-resources|v[23]\/api-docs|api-docs|knife4j|doc\.html)(?:\/|$|\?)/i, level: 'high', label: 'Swagger/API文档' },
  { re: /(?:^|\/)druid(?:\/|$|\?)/i, level: 'high', label: 'Druid' },
  { re: /(?:^|\/)nacos(?:\/|$|\?)/i, level: 'high', label: 'Nacos' },
  { re: /(?:^|\/)(?:jolokia|h2-console|heapdump|threaddump|env)(?:\/|$|\?)/i, level: 'high', label: '调试/敏感端点' },
  { re: /(?:^|\/)(?:\.git|\.svn|\.hg)(?:\/|$|\?)/i, level: 'high', label: '源码泄露' },
  { re: /(?:^|\/)\.env(?:\.|$|\?)/i, level: 'high', label: '环境配置' },
  { re: /(?:^|\/)(?:phpinfo|server-status|server-info|metrics|pprof)(?:\.php)?(?:\/|$|\?)/i, level: 'high', label: '状态/监控' },
  { re: /(?:^|\/)(?:graphql|graphiql|playground)(?:\/|$|\?)/i, level: 'medium', label: 'GraphQL' },
  { re: /(?:^|\/)(?:admin|manage|backend|console|dashboard|backup|export|debug|upload)(?:\/|$|\?)/i, level: 'medium', label: '后台/敏感入口' },
];

/** 对单条路径/URL 做被动风险打标 */
export function tagHighRisk(value) {
  const s = String(value ?? '').trim();
  if (!s) return null;
  let target = s;
  try {
    if (/^https?:/i.test(s)) target = new URL(s).pathname;
  } catch { /* 按原文匹配 */ }
  for (const rule of HIGH_RISK_RULES) {
    if (rule.re.test(target)) {
      return { level: rule.level, label: rule.label };
    }
  }
  return null;
}

/** 从扫描结果汇总被动命中的高危路径（去重） */
export function findPassiveRisks(result) {
  const out = [];
  const seen = new Set();
  const push = (value, source) => {
    const v = String(value ?? '').trim();
    if (!v || seen.has(v)) return;
    const tag = tagHighRisk(v);
    if (!tag) return;
    seen.add(v);
    out.push({ value: v, source, level: tag.level, label: tag.label });
  };

  const cats = result?.categories ?? {};
  for (const it of cats.apis ?? []) push(it.value, it.source);
  for (const it of cats.urls ?? []) push(it.value, it.source);
  for (const r of result?.vueRoutes ?? []) push(r.path, r.source);

  out.sort((a, b) => (a.level === b.level ? a.value.localeCompare(b.value) : a.level === 'high' ? -1 : 1));
  return out;
}

/**
 * 精选只读未授权探测字典（仅用户手动点击按钮后对当前同源执行）
 * 每个条目必须带响应体特征，避免把 200 的 SPA 回落页 / 自定义 404 当成命中
 */
export const UNAUTH_PROBES = [
  { path: '/actuator', name: 'Spring Boot Actuator', expect: 'json', sig: /"_links"\s*:/ },
  { path: '/actuator/env', name: 'Actuator Env', expect: 'json', sig: /"propertySources"\s*:|"activeProfiles"\s*:/ },
  { path: '/actuator/health', name: 'Actuator Health', expect: 'json', sig: /"status"\s*:\s*"(?:UP|DOWN|OUT_OF_SERVICE)"/i },
  { path: '/actuator/mappings', name: 'Actuator Mappings', expect: 'json', sig: /"dispatcherServlets"\s*:|"contexts"\s*:/ },
  { path: '/v2/api-docs', name: 'Swagger v2 API Docs', expect: 'json', sig: /"swagger"\s*:\s*"2\./i },
  { path: '/v3/api-docs', name: 'OpenAPI v3 Docs', expect: 'json', sig: /"openapi"\s*:\s*"3\./i },
  { path: '/swagger-resources', name: 'Swagger Resources', expect: 'json', sig: /"swaggerVersion"\s*:|"location"\s*:\s*"\/v[23]\/api-docs"/i },
  { path: '/swagger-ui.html', name: 'Swagger UI', expect: 'html', sig: /swagger-ui|SwaggerUIBundle/i },
  { path: '/doc.html', name: 'Knife4j / Swagger Doc', expect: 'html', sig: /knife4j|swagger-bootstrap-ui|doc\.html/i },
  { path: '/druid/index.html', name: 'Druid Console', expect: 'html', sig: /druid\.common|Druid Stat Index|druid/i },
  { path: '/druid/websession.json', name: 'Druid WebSession', expect: 'json', sig: /"ResultCode"\s*:|"Content"\s*:/ },
  { path: '/metrics', name: 'Prometheus Metrics', expect: 'text', sig: /^#\s+(?:HELP|TYPE)\s+\w+/m },
  { path: '/.git/HEAD', name: 'Git HEAD 泄露', expect: 'text', sig: /^ref:\s+refs\/|^[0-9a-f]{40}\s*$/m },
  { path: '/.git/config', name: 'Git Config 泄露', expect: 'text', sig: /\[core\]/i },
  { path: '/.env', name: '.env 配置文件泄露', expect: 'text', sig: /^[A-Z][A-Z0-9_]{2,}\s*=\s*.+/m },
  { path: '/server-status', name: 'Apache Server Status', expect: 'html', sig: /Apache Server Status/i },
  { path: '/phpinfo.php', name: 'phpinfo()', expect: 'html', sig: /<title>phpinfo\(\)<\/title>|PHP Version/i },
  { path: '/openapi.json', name: 'OpenAPI JSON', expect: 'json', sig: /"openapi"\s*:\s*"3\.|"paths"\s*:\s*\{/i },
];

function looksLikeHtmlDoc(body) {
  return /^\s*(?:<!doctype\s+html|<html\b)/i.test(body);
}

/**
 * 判断一次只读 GET 探测是否真的命中未授权暴露（防 SPA 回落页误报）
 * @param {{path:string, name:string, expect:'json'|'html'|'text', sig:RegExp}} probe
 * @param {{status:number, contentType?:string, body?:string, url:string}} res
 */
export function evaluateProbeResponse(probe, res) {
  if (!res || res.status !== 200) return null;
  const body = String(res.body ?? '');
  const ct = String(res.contentType ?? '').toLowerCase();
  if (!body.trim()) return null;

  if (probe.expect === 'json') {
    if (looksLikeHtmlDoc(body)) return null;
    if (ct.includes('text/html')) return null;
  } else if (probe.expect === 'text') {
    if (looksLikeHtmlDoc(body)) return null;
    if (ct.includes('text/html')) return null;
  }

  const m = body.match(probe.sig);
  if (!m) return null;

  const evidence = m[0].replace(/\s+/g, ' ').trim().slice(0, 80);
  return {
    path: probe.path,
    name: probe.name,
    status: res.status,
    url: res.url,
    evidence,
  };
}
