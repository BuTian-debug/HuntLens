// popup：状态机 + 渲染 + 导出 + 设置 + 按 origin 授权
import { isSamePage, toTxt, resolveFullUrl, filterItemsByQuery } from '../shared/popup-logic.js';
import { DOMAIN_BLACKLIST } from '../shared/patterns.js';
import { tagHighRisk } from '../shared/unauth.js';

const $ = (id) => document.getElementById(id);

const SENSITIVE_KEYS = ['idKeys', 'credentials', 'phones', 'emails', 'idcards', 'jwts', 'companies'];
const RESOURCE_KEYS = ['jsFiles', 'docFiles', 'moduleFiles', 'imageFiles'];
const API_KEYS = ['apis', 'urls', 'domains', 'ips'];
// 哪些日志算「真降级」（要亮角标）；JS 404 / favicon 抓不到 这类常规信息不算
const WARN_LOG_RE = /截断|预算|超时|过大|没存进|抓取失败/;

const GROUP_LABELS = {
  apis: '接口',
  urls: 'URL',
  domains: '域名',
  ips: 'IP',
  idKeys: '密钥',
  credentials: '凭据',
  phones: '手机号',
  emails: '邮箱',
  idcards: '身份证',
  jwts: 'JWT',
  companies: '公司',
  jsFiles: 'JS 文件',
  docFiles: '文档',
  moduleFiles: '组件',
  imageFiles: '图片 / 音视频',
};

const state = {
  tabId: null,
  tabUrl: '',
  result: null,
  scanning: false,
  probing: false,
  probeWithCookie: false,
  probeNote: '',
  error: '',
  currentTab: 'apis',
  query: '',
  settings: null,
};

// ---------- 小工具 ----------

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function send(message) {
  return chrome.runtime.sendMessage(message);
}

let toastTimer = 0;
function toast(text, ms) {
  const box = $('toast');
  const s = String(text ?? '');
  box.textContent = s;
  box.hidden = false;
  clearTimeout(toastTimer);
  const wait = ms ?? Math.min(4500, Math.max(1200, s.length * 35));
  toastTimer = setTimeout(() => { box.hidden = true; }, wait);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('已复制');
  } catch {
    // 剪贴板 API 不可用时退回 textarea
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.append(ta);
    ta.select();
    try {
      document.execCommand('copy');
      toast('已复制');
    } catch {
      toast('复制失败');
    }
    ta.remove();
  }
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return url || '—';
  }
}

// ---------- 设置 ----------

/** 数字型设置：0 是合法值（0 = 不抓 JS），只有空 / NaN 才回落默认 */
function numOr(v, def, min = 0) {
  if (v === undefined || v === null || v === '') return def;
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return n < min ? min : n;
}

async function loadSettings() {
  let stored = {};
  try {
    stored = (await chrome.storage.local.get('hl_settings')).hl_settings ?? {};
  } catch {
    stored = {};
  }
  return {
    maxJs: numOr(stored.maxJs, 30),
    maxJsBytes: numOr(stored.maxJsBytes, 2 * 1024 * 1024, 1),
    deep: Boolean(stored.deep),
    blacklist: Array.isArray(stored.blacklist) ? stored.blacklist : DOMAIN_BLACKLIST,
  };
}

async function saveSettings(next) {
  state.settings = next;
  await chrome.storage.local.set({ hl_settings: next });
  toast('已保存，下次扫描生效');
}

// ---------- 状态机 ----------

async function init() {
  bindEvents();
  state.settings = await loadSettings();

  let tab = null;
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch {
    tab = null;
  }
  if (!tab || tab.id == null) {
    renderHeader();
    $('summary').textContent = '没有可用的标签页';
    renderView();
    return;
  }
  state.tabId = tab.id;
  state.tabUrl = tab.url || tab.pendingUrl || '';
  renderHeader();

  let got = null;
  try {
    got = await send({ type: 'HL_GET', tabId: state.tabId });
  } catch (e) {
    state.error = `连接后台失败：${e?.message ?? e}`;
    renderAll();
    return;
  }

  if (got && got.status === 'done' && got.result && isSamePage(got.result.url, state.tabUrl)) {
    state.result = got.result;
    renderAll();
    return;
  }
  if (got && got.status === 'error') {
    // 只有「这一页」的旧错误才直接显示；别的页面的错误不能挡住自动扫描
    if (got.url && isSamePage(got.url, state.tabUrl)) {
      state.error = got.error || '扫描失败';
      renderAll();
      return;
    }
  }
  // none / scanning / 结果属于别的页面 → 直接扫（SW 会把已在跑的扫描复用）
  await doScan();
}

/** 刷新当前标签页 URL（SPA 跳路由 / 重定向后 tabUrl 会过时） */
async function refreshTabUrl() {
  try {
    const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (t && t.id === state.tabId) {
      const u = t.url || t.pendingUrl || '';
      if (u) state.tabUrl = u;
    }
  } catch { /* 忽略 */ }
}

async function doScan() {
  if (state.scanning || state.tabId == null) return;
  state.scanning = true;
  state.error = '';
  await refreshTabUrl();
  renderHeader();
  renderView();
  $('summary').textContent = '扫描中…';

  try {
    const res = await send({ type: 'HL_SCAN', tabId: state.tabId });
    if (res && res.ok && res.result) {
      // 结果就是这一轮扫到的页面；若扫描期间页面跳走了，把 tabUrl 跟到结果页，别留「永远失败」的死胡同
      state.tabUrl = res.result.url || state.tabUrl;
      state.result = res.result;
      state.error = '';
    } else {
      state.result = null;
      state.error = (res && res.error) || '扫描失败';
    }
  } catch (e) {
    state.result = null;
    state.error = `扫描失败：${e?.message ?? e}`;
  } finally {
    state.scanning = false;
  }
  renderAll();
}

// ---------- 渲染 ----------

function renderHeader() {
  $('host').textContent = hostOf(state.tabUrl);
  $('host').title = state.tabUrl;
  const status = $('status');
  if (state.scanning) status.textContent = '扫描中…';
  else if (state.result) status.textContent = `${((state.result.durationMs ?? 0) / 1000).toFixed(1)}s`;
  else if (state.error) status.textContent = '失败';
  else status.textContent = '';
  $('btn-rescan').disabled = state.scanning;
}

function counts() {
  const cats = state.result?.categories ?? {};
  const n = (keys) => keys.reduce((sum, k) => sum + (cats[k]?.length ?? 0), 0);
  return {
    apis: n(API_KEYS),
    sensitive: n(SENSITIVE_KEYS),
    fingerprints: state.result?.fingerprints?.length ?? 0,
    routes: state.result?.vueRoutes?.length ?? 0,
    resources: n(RESOURCE_KEYS),
    risks: state.result?.passiveRisks?.length ?? 0,
  };
}

function renderSummary() {
  const box = $('summary');
  if (state.scanning) { box.textContent = '扫描中…'; return; }
  if (state.error && !state.result) { box.textContent = ''; return; }
  if (!state.result) { box.textContent = '还没有扫描结果'; return; }
  const c = counts();
  box.textContent = `接口 ${c.apis} · 敏感 ${c.sensitive} · 指纹 ${c.fingerprints} · 路由 ${c.routes} · 资源 ${c.resources}`;
  if (c.risks) {
    box.append(el('span', 'risk-summary', ` · 高危 ${c.risks}`));
  }
  // 有降级日志（截断 / 超预算 / 抓取失败）就露个角标，别静默少数据；
  // 只对「真降级」报警，404 这类常规信息不点亮角标（否则天天亮，信号就废了）
  const logs = state.result.logs ?? [];
  const warnCount = logs.filter((l) => WARN_LOG_RE.test(l)).length;
  if (warnCount) {
    const hint = el('span', 'logs-hint', ` · ⚠ ${warnCount} 条提示`);
    hint.title = logs.join('\n');
    hint.style.cursor = 'pointer';
    hint.addEventListener('click', () => toast(logs.join('｜').slice(0, 260)));
    box.append(hint);
  }
}

function renderBanner() {
  const box = $('banner');
  box.textContent = '';
  const list = state.result?.unauthorizedJs ?? [];
  if (!list.length) { box.hidden = true; return; }

  const origins = [];
  for (const u of list) {
    try {
      const o = new URL(u).origin;
      if (!origins.includes(o)) origins.push(o);
    } catch { /* 忽略坏 URL */ }
  }
  const pick = origins.slice(0, 5);
  if (!pick.length) { box.hidden = true; return; }

  box.hidden = false;
  box.append(el('span', '', `发现 ${list.length} 个未授权 JS（${pick.length} 个域）`));
  const btn = el('button', '', '授权抓取');
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      const granted = await chrome.permissions.request({ origins: pick.map((o) => `${o}/*`) });
      if (granted) await doScan();
      else toast('未授权，保持当前结果');
    } catch (e) {
      toast(`授权失败：${e?.message ?? e}`);
    } finally {
      btn.disabled = false;
    }
  });
  box.append(btn);
}

function renderAll() {
  renderHeader();
  renderSummary();
  renderBanner();
  renderView();
  const sw = $('search-wrap');
  if (sw) sw.hidden = state.currentTab === 'settings';
  const sc = $('search-clear');
  if (sc) sc.hidden = !state.query;
  for (const b of $('tabs').querySelectorAll('.tab')) {
    b.classList.toggle('active', b.dataset.tab === state.currentTab);
  }
}

function actionButton(label, getText) {
  const btn = el('button', '', label);
  btn.addEventListener('click', (e) => {
    e.preventDefault(); // 避免在 <summary> 里顺手把 <details> 展开/收起
    e.stopPropagation();
    copyText(getText());
  });
  return btn;
}

function copyAllButton(getText) {
  return actionButton('复制全部', getText);
}

function rowFor(item, opts = {}) {
  const val = item.value ?? '';
  const risk = opts.highlightRisk ? tagHighRisk(val) : null;
  const row = el('div', risk ? `row risk-${risk.level}` : 'row');
  const valueEl = el('span', 'value', val);
  if (risk) {
    valueEl.append(el('span', `badge risk ${risk.level}`, risk.label));
  }
  row.append(valueEl);
  if (item.source) row.append(el('span', 'src', item.source));
  row.title = risk ? `高危路径（${risk.label}）· 点击复制` : '点击复制';
  row.addEventListener('click', () => copyText(val));
  return row;
}

function groupBlock(key, items, opts = {}) {
  const label = GROUP_LABELS[key] ?? key;
  const title = el('span', '', label);
  title.append(el('span', 'count', String(items.length)));

  const actions = el('span', 'group-actions');
  if (opts.copyUrl) {
    actions.append(actionButton('复制 URL', () => (
      items.map((f) => resolveFullUrl(f.value, state.result?.url)).join('\n')
    )));
  }
  actions.append(copyAllButton(() => items.map((f) => f.value).join('\n')));

  const body = el('div', 'group-body');
  const frag = document.createDocumentFragment();
  for (const it of items) frag.append(rowFor(it, { highlightRisk: opts.highlightRisk }));
  body.append(frag);

  if (opts.collapsed) {
    const wrap = el('details', 'group');
    const sum = el('summary', '', '');
    sum.append(title.cloneNode(true), actions);
    wrap.append(sum, body);
    return wrap;
  }
  const wrap = el('div', 'group');
  const head = el('div', 'group-head');
  head.append(title, actions);
  wrap.append(head, body);
  return wrap;
}

async function runUnauthProbe() {
  if (state.probing || state.tabId == null) return;
  const withCookie = Boolean(state.probeWithCookie);
  state.probing = true;
  state.probeNote = withCookie ? '探测中（含 Cookie）…' : '探测中…';
  renderView();
  try {
    const res = await send({ type: 'HL_PROBE_UNAUTH', tabId: state.tabId, withCookie });
    if (res && res.ok) {
      if (state.result) {
        state.result = { ...state.result, unauthFindings: res.findings ?? [] };
      }
      const n = res.findings?.length ?? 0;
      const modeLabel = res.withCookie ? '（含 Cookie）' : '';
      state.probeNote = n
        ? `已探测 ${res.tested} 项${modeLabel}，命中 ${n} 处疑似暴露`
        : `已探测 ${res.tested} 项${modeLabel}，未发现暴露`;
      toast(state.probeNote);
    } else {
      state.probeNote = (res && res.error) || '探测失败';
      toast(state.probeNote);
    }
  } catch (e) {
    state.probeNote = `探测失败：${e?.message ?? e}`;
    toast(state.probeNote);
  } finally {
    state.probing = false;
  }
  renderAll();
}

function renderRiskPanel(view) {
  const bar = el('div', 'probe-bar');
  const defaultInfo = state.probeWithCookie
    ? '只读 GET 探测（带 Cookie，测登录后暴露）'
    : '未授权探测：仅对当前站点发只读 GET（不带 Cookie）';
  const info = el('span', 'probe-info', state.probeNote || defaultInfo);

  const controls = el('span', 'probe-controls');
  const cookieLabel = el('label', 'probe-cookie');
  cookieLabel.title = '默认不带 Cookie 测未授权；勾选后携带登录态测登录后暴露/低权限越权';
  const cookieCb = document.createElement('input');
  cookieCb.type = 'checkbox';
  cookieCb.checked = state.probeWithCookie;
  cookieCb.disabled = state.probing || state.scanning;
  cookieCb.addEventListener('change', () => {
    state.probeWithCookie = cookieCb.checked;
    state.probeNote = '';
    renderView();
  });
  cookieLabel.append(cookieCb, el('span', '', '带 Cookie'));

  const btn = el('button', 'btn probe-btn', state.probing ? '探测中…' : '未授权探测');
  btn.disabled = state.probing || state.scanning;
  btn.addEventListener('click', runUnauthProbe);
  controls.append(cookieLabel, btn);
  bar.append(info, controls);
  view.append(bar);

  const findings = filterItemsByQuery(state.result.unauthFindings ?? [], state.query);
  if (findings.length) {
    const wrap = el('div', 'group risk-group');
    const head = el('div', 'group-head');
    const t = el('span', '', '未授权探测命中');
    t.append(el('span', 'count', String(findings.length)));
    head.append(t, copyAllButton(() => findings.map((f) => f.url).join('\n')));
    const body = el('div', 'group-body');
    for (const f of findings) {
      const row = el('div', 'row risk-high');
      const v = el('span', 'value', f.path);
      v.append(el('span', 'badge risk high', f.name));
      if (f.withCookie) v.append(el('span', 'badge with-cookie', '含 Cookie'));
      row.append(v, el('span', 'src', f.evidence || String(f.status)));
      row.title = `点击复制完整 URL：${f.url}`;
      row.addEventListener('click', () => copyText(f.url));
      body.append(row);
    }
    wrap.append(head, body);
    view.append(wrap);
  }

  const passive = filterItemsByQuery(state.result.passiveRisks ?? [], state.query);
  if (passive.length) {
    const wrap = el('details', 'group');
    wrap.open = passive.some((r) => r.level === 'high');
    const sum = el('summary', '', '');
    const t = el('span', '', '高危路径提示');
    t.append(el('span', 'count', String(passive.length)));
    const actions = el('span', 'group-actions');
    actions.append(actionButton('复制 URL', () => (
      passive.map((r) => resolveFullUrl(r.value, state.result?.url)).join('\n')
    )));
    actions.append(copyAllButton(() => passive.map((r) => r.value).join('\n')));
    sum.append(t, actions);

    const body = el('div', 'group-body');
    const frag = document.createDocumentFragment();
    for (const r of passive) {
      const row = el('div', `row risk-${r.level}`);
      const v = el('span', 'value', r.value);
      v.append(el('span', `badge risk ${r.level}`, r.label));
      row.append(v, el('span', 'src', r.source || ''));
      row.title = '点击复制';
      row.addEventListener('click', () => copyText(r.value));
      frag.append(row);
    }
    body.append(frag);
    wrap.append(sum, body);
    view.append(wrap);
  }
}

function renderRoutes(view) {
  const all = state.result.vueRoutes ?? [];
  const routes = filterItemsByQuery(all, state.query);
  if (!all.length) {
    view.append(el('div', 'placeholder', '没有提取到 Vue / 前端路由（可尝试在设置里开启深一层递归）'));
    return;
  }
  if (!routes.length) {
    view.append(el('div', 'placeholder', '没有匹配的路由'));
    return;
  }

  const wrap = el('div', 'group');
  const head = el('div', 'group-head');
  const t = el('span', '', 'Vue / 前端路由');
  t.append(el('span', 'count', String(routes.length)));
  const actions = el('span', 'group-actions');
  actions.append(actionButton('复制 URL', () => (
    routes.map((r) => resolveFullUrl(r.path, state.result?.url)).join('\n')
  )));
  actions.append(copyAllButton(() => routes.map((r) => r.path).join('\n')));
  head.append(t, actions);

  const body = el('div', 'group-body');
  const frag = document.createDocumentFragment();
  for (const r of routes) {
    const risk = tagHighRisk(r.path);
    const row = el('div', risk ? `row risk-${risk.level}` : 'row');
    const v = el('span', 'value', r.path);
    if (r.name) v.append(el('span', 'badge route-name', r.name));
    if (r.source?.startsWith('runtime:')) v.append(el('span', 'badge runtime', r.source.replace('runtime:', '')));
    if (risk) v.append(el('span', `badge risk ${risk.level}`, risk.label));
    row.append(v);
    if (r.source && !r.source.startsWith('runtime:')) row.append(el('span', 'src', r.source));
    row.title = '点击复制路由路径';
    row.addEventListener('click', () => copyText(r.path));
    frag.append(row);
  }
  body.append(frag);
  wrap.append(head, body);
  view.append(wrap);
}

function renderFingerprints(view) {
  const fps = state.result.fingerprints ?? [];
  const weak = state.result.weakCms ?? [];
  const headers = state.result.headers ?? {};
  const cookies = state.result.cookieNames ?? [];

  if (!fps.length && !weak.length) {
    view.append(el('div', 'placeholder', '没有命中指纹'));
  } else {
    const strongWrap = el('div', 'group');
    const body = el('div', 'group-body');
    const txt = () => fps.map((f) => `${f.name}${f.source ? ` (${f.source})` : ''}`).join('\n');
    const head = el('div', 'group-head');
    const title = el('span', '', '指纹');
    title.append(el('span', 'count', String(fps.length)));
    head.append(title, copyAllButton(txt));

    for (const f of fps) {
      const row = el('div', 'row');
      const value = el('span', 'value', f.name);
      if (f.source) value.append(el('span', `badge ${f.source}`, f.source));
      row.append(value);
      if (f.type || f.matchedBy) row.append(el('span', 'src', f.type || f.matchedBy || ''));
      row.title = '点击复制';
      row.addEventListener('click', () => copyText(f.name));
      body.append(row);
    }
    strongWrap.append(head, body);
    view.append(strongWrap);

    if (weak.length) {
      const weakWrap = el('details', 'group');
      const sum = el('summary', '', '');
      const wTitle = el('span', '', '弱命中（关键词太通用，可能不准）');
      wTitle.append(el('span', 'count', String(weak.length)));
      sum.append(wTitle);
      const wBody = el('div', 'group-body');
      for (const w of weak) {
        const row = el('div', 'row');
        const value = el('span', 'value', w.name);
        value.append(el('span', 'badge weak', '弱'));
        row.append(value);
        if (w.keyword) row.append(el('span', 'src', `命中「${w.keyword}」`));
        row.addEventListener('click', () => copyText(w.name));
        wBody.append(row);
      }
      weakWrap.append(sum, wBody);
      view.append(weakWrap);
    }
  }

  // favicon hash（fofa 语法 icon_hash="…" 直接用）
  if (state.result.faviconHash !== null && state.result.faviconHash !== undefined) {
    const wrap = el('div', 'group');
    const head = el('div', 'group-head');
    const t = el('span', '', 'favicon hash');
    head.append(t, copyAllButton(() => String(state.result.faviconHash)));
    const body = el('div', 'group-body');
    const row = el('div', 'row');
    row.append(el('span', 'value', String(state.result.faviconHash)));
    row.title = '点击复制（fofa: icon_hash="…"）';
    row.addEventListener('click', () => copyText(String(state.result.faviconHash)));
    body.append(row);
    wrap.append(head, body);
    view.append(wrap);
  }

  // 响应头
  const headerKeys = Object.keys(headers);
  if (headerKeys.length) {
    const wrap = el('details', 'group');
    const sum = el('summary', '', '');
    const t = el('span', '', '响应头');
    t.append(el('span', 'count', String(headerKeys.length)));
    sum.append(t);
    const body = el('div', 'group-body');
    for (const k of headerKeys) {
      const kv = el('div', 'kv');
      kv.append(el('span', 'k', k), el('span', 'v', headers[k]));
      kv.lastChild.addEventListener('click', () => copyText(headers[k]));
      body.append(kv);
    }
    wrap.append(sum, body);
    view.append(wrap);
  }

  // Cookie 名
  if (cookies.length) {
    const wrap = el('div', 'group');
    const head = el('div', 'group-head');
    const t = el('span', '', 'Cookie 名');
    t.append(el('span', 'count', String(cookies.length)));
    head.append(t, copyAllButton(() => cookies.join('\n')));
    const chips = el('div', 'chips');
    for (const name of cookies) {
      const chip = el('span', 'chip', name);
      chip.addEventListener('click', () => copyText(name));
      chips.append(chip);
    }
    wrap.append(head, chips);
    view.append(wrap);
  }
}

function renderSettings(view) {
  const s = state.settings ?? { maxJs: 30, maxJsBytes: 2 * 1024 * 1024, deep: false, blacklist: DOMAIN_BLACKLIST };
  const form = el('div', 'form');

  const mkLabel = (text) => {
    const wrap = el('label');
    wrap.append(el('span', 'label-text', text));
    return wrap;
  };

  const maxJsLabel = mkLabel('最大 JS 数（默认 30）');
  const maxJsInput = el('input');
  maxJsInput.type = 'number';
  maxJsInput.min = '0';
  maxJsInput.value = String(s.maxJs);
  maxJsLabel.append(maxJsInput);
  form.append(maxJsLabel);

  const bytesLabel = mkLabel('单文件大小上限（MB，默认 2）');
  const bytesInput = el('input');
  bytesInput.type = 'number';
  bytesInput.min = '0.1';
  bytesInput.step = '0.5';
  bytesInput.value = String(Math.round((s.maxJsBytes / (1024 * 1024)) * 10) / 10);
  bytesLabel.append(bytesInput);
  form.append(bytesLabel);

  const deepLabel = mkLabel('深一层递归（从已抓 JS 里再找一层 .js，默认关）');
  const deepRow = el('div', 'row-inline');
  const deepInput = el('input');
  deepInput.type = 'checkbox';
  deepInput.checked = Boolean(s.deep);
  deepRow.append(deepInput, el('span', '', '开启'));
  deepLabel.append(deepRow);
  form.append(deepLabel);

  const blLabel = mkLabel('结果过滤黑名单（一行一个，填域名片段）');
  const blInput = el('textarea');
  blInput.value = (s.blacklist ?? []).join('\n');
  blLabel.append(blInput);
  form.append(blLabel);

  const btns = el('div', 'btns');
  const saveBtn = el('button', 'btn', '保存设置');
  saveBtn.addEventListener('click', async () => {
    const mb = numOr(bytesInput.value, 2, 0.1);
    const blacklist = blInput.value
      .split(/\r?\n/)
      .map((x) => x.trim())
      .filter(Boolean);
    await saveSettings({
      maxJs: numOr(maxJsInput.value, 30), // 0 = 不抓 JS，别当成没填
      maxJsBytes: Math.round(mb * 1024 * 1024),
      deep: deepInput.checked,
      blacklist,
    });
  });
  btns.append(saveBtn, el('span', 'hint', '存 chrome.storage.local，下次扫描生效'));

  const resetBtn = el('button', 'btn', '恢复默认黑名单');
  resetBtn.addEventListener('click', () => { blInput.value = DOMAIN_BLACKLIST.join('\n'); });
  btns.append(resetBtn);

  form.append(btns);
  view.append(form);
}

function renderView() {
  const view = $('view');
  view.textContent = '';

  if (state.currentTab === 'settings') {
    renderSettings(view);
    return;
  }
  if (state.scanning) {
    view.append(el('div', 'placeholder', '扫描中，请稍候…'));
    return;
  }
  if (state.error && !state.result) {
    const box = el('div', 'placeholder error', state.error);
    view.append(box);
    return;
  }
  if (!state.result) {
    view.append(el('div', 'placeholder', '还没有扫描结果'));
    return;
  }

  const cats = state.result.categories ?? {};
  if (state.currentTab === 'apis') {
    renderRiskPanel(view);
    let any = false;
    for (const k of API_KEYS) {
      const items = filterItemsByQuery(cats[k] ?? [], state.query);
      if (!items.length) continue;
      any = true;
      view.append(groupBlock(k, items, {
        copyUrl: k === 'apis',
        highlightRisk: k === 'apis' || k === 'urls',
      }));
    }
    if (!any) view.append(el('div', 'placeholder', state.query ? '没有匹配的接口 / URL' : '没有发现接口 / URL'));
    return;
  }
  if (state.currentTab === 'sensitive') {
    let any = false;
    for (const k of SENSITIVE_KEYS) {
      const items = filterItemsByQuery(cats[k] ?? [], state.query);
      if (!items.length) continue;
      any = true;
      view.append(groupBlock(k, items));
    }
    if (!any) view.append(el('div', 'placeholder', state.query ? '没有匹配的敏感信息' : '没有发现敏感信息'));
    return;
  }
  if (state.currentTab === 'fingerprints') {
    renderFingerprints(view);
    return;
  }
  if (state.currentTab === 'routes') {
    renderRoutes(view);
    return;
  }
  if (state.currentTab === 'resources') {
    let any = false;
    for (const k of RESOURCE_KEYS) {
      const items = filterItemsByQuery(cats[k] ?? [], state.query);
      if (!items.length) continue;
      any = true;
      view.append(groupBlock(k, items, { collapsed: k === 'imageFiles' && !state.query }));
    }
    if (!any) view.append(el('div', 'placeholder', state.query ? '没有匹配的资源文件' : '没有发现资源文件'));
  }
}

// ---------- 导出 ----------

function download(name, text, mime) {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function exportAs(kind) {
  if (!state.result) { toast('还没有结果可导出'); return; }
  const base = `huntlens-${hostOf(state.result.url).replace(/[^\w.-]/g, '_')}-${stamp()}`;
  if (kind === 'json') {
    const payload = {
      url: state.result.url,
      scannedAt: state.result.scannedAt,
      categories: state.result.categories,
      fingerprints: state.result.fingerprints,
      weakCms: state.result.weakCms,
      vueRoutes: state.result.vueRoutes,
      passiveRisks: state.result.passiveRisks,
      unauthFindings: state.result.unauthFindings,
      faviconHash: state.result.faviconHash,
      headers: state.result.headers,
      cookieNames: state.result.cookieNames,
      frames: state.result.frames,
      unauthorizedJs: state.result.unauthorizedJs,
    };
    download(`${base}.json`, JSON.stringify(payload, null, 2), 'application/json');
  } else {
    download(`${base}.txt`, toTxt(state.result), 'text/plain');
  }
  toast(`已导出 ${kind.toUpperCase()}`);
}

// ---------- 事件 ----------

function bindEvents() {
  $('btn-rescan').addEventListener('click', () => doScan());

  $('btn-export').addEventListener('click', (e) => {
    e.stopPropagation();
    const menu = $('export-menu');
    menu.hidden = !menu.hidden;
  });
  $('export-menu').addEventListener('click', (e) => {
    const kind = e.target?.dataset?.export;
    if (!kind) return;
    $('export-menu').hidden = true;
    exportAs(kind);
  });
  document.addEventListener('click', () => { $('export-menu').hidden = true; });

  $('tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('.tab');
    if (!btn) return;
    state.currentTab = btn.dataset.tab;
    renderAll();
  });

  const search = $('search');
  const clearBtn = $('search-clear');
  search.addEventListener('input', () => {
    state.query = search.value;
    clearBtn.hidden = !state.query;
    renderView();
  });
  clearBtn.addEventListener('click', () => {
    search.value = '';
    state.query = '';
    clearBtn.hidden = true;
    renderView();
    search.focus();
  });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
      if (state.currentTab !== 'settings') {
        e.preventDefault();
        search.focus();
        search.select();
      }
    }
  });
}

// 方便在 popup 的 DevTools 里手测：__hlPopup.state / __hlPopup.renderAll()
globalThis.__hlPopup = { state, renderAll };

init().catch((e) => {
  try {
    $('summary').textContent = `初始化失败：${e?.message ?? e}`;
  } catch { /* 忽略 */ }
});
