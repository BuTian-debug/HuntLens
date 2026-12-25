# HuntLens Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 做一个轻量 MV3 浏览器扩展 HuntLens：点一下图标才按需注入，扫当前页并输出接口 / 敏感信息 / 两套指纹（GodEyes CMS + Wappalyzer 技术栈）。

**Architecture:** manifest 不声明 `content_scripts` / `host_permissions`，靠 `activeTab` + `scripting` 在用户点击时注入 `content/scanner.js`；service worker 收 DOM/HTML、响应头、cookie 名、同源 JS 文本，交给 `shared/` 的纯函数模块（patterns / classify / fingerprint / mmh3）提取与匹配；结果存 `chrome.storage.session`，popup 渲染。纯函数模块与 scanner（用 `node:vm` 伪造 DOM）用 Node 22 内置 `node --test` 单测。

**Tech Stack:** 原生 JS（ES modules）+ Chrome/Edge MV3 + Node 22 `node --test`；零构建、零运行时依赖。

**Spec:** `D:\ctf\插件\HuntLens\docs\2026-12-25-huntlens-design.md`

## Global Constraints

- 项目根：`D:\ctf\插件\HuntLens\`；Node v22.13.1（`node --test` 直接跑 ESM 测试）；`package.json` 写 `"type": "module"`
- 纯原生 JS/HTML/CSS，**不装任何 npm 依赖**（没有 `dependencies` / `devDependencies`）
- `manifest.json` 里**禁止**出现 `content_scripts`；`host_permissions` 必须为空数组或不存在；`optional_host_permissions` 恰好 `["*://*/*"]`
- `permissions` 恰好 `["activeTab","scripting","storage","cookies"]`（少一个不行，多一个违规）
- 所有数据本地，不外发
- 扫描限额（常量写在各处）：≤30 个 JS；单 JS ≤2MB；并发 ≤4；单请求超时 5s；scanner 回传 HTML ≤5,000,000 字符
- 注释用中文，标识符用英文
- 数据源只读，不许改：
  - `D:\ctf\插件\GodEyes-V0.2.0\finger.json`（13839 条）
  - `D:\ctf\webtool\ApolloScanner-master\Assets\wappalyzer\data\technologies.json`（1422 个技术）
- 每个 Task 末尾 `git commit`（仓库在 Task 1 里 `git init`）
- 测试命令统一 `node --test tests/`（或 `node --test tests/<file>.test.mjs`）

## Review Focus

1. **超大 HTML / 超大 JS**：gamekee 那种页面 `documentElement.outerHTML` 有数 MB —— scanner 必须在返回前 `slice` 到 5,000,000 字符（Task 6 测），JS fetch 必须按 2MB 上限截断（Task 7 测 `fetchJsTexts` 的纯逻辑部分）。
2. **跨域 iframe**：`allFrames: true` 时某 frame 注入失败不能让整次扫描 reject（Task 7 的 `gatherFrames` 要逐 frame catch）。
3. **非 http(s) 页面**（`chrome://`、`edge://`、`about:blank`）：`executeScript` 会抛错，要显示中文提示，不允许一直挂在「扫描中」（Task 8 状态机要处理 `error` 状态）。
4. **`chrome.cookies.getAll` 失败**：必须 catch 成 `[]`，不能让整次扫描变成 0 结果（Task 7）。
5. **URL 变了判定**：比较「结果是否过期」用 `origin + pathname`（不含 hash、不含 query）——同页锚点滚动不该触发重扫（Task 8 的 `isSamePage(resultUrl, currentUrl)` 要测）。

---

### Task 1: 项目骨架 + manifest 契约测试

**Files:**
- Create: `package.json`
- Create: `manifest.json`
- Create: `background/service-worker.js`（空壳，Task 7 再填）
- Create: `popup/popup.html`、`popup/popup.css`、`popup/popup.js`（空壳，Task 8 再填）
- Test: `tests/manifest.test.mjs`

**Interfaces:**
- Consumes: 无
- Produces: `manifest.json`（后续 Task 扩展其内容时不得违反下面测试断言）

- [ ] **Step 1: 写失败的测试 `tests/manifest.test.mjs`**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const manifest = JSON.parse(
  readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'),
);

test('MV3', () => {
  assert.equal(manifest.manifest_version, 3);
});

test('不声明全站 content_scripts', () => {
  assert.equal(manifest.content_scripts, undefined);
});

test('不声明 host_permissions', () => {
  assert.ok(!manifest.host_permissions || manifest.host_permissions.length === 0);
});

test('权限恰好是这四个', () => {
  assert.deepEqual([...manifest.permissions].sort(),
    ['activeTab', 'cookies', 'scripting', 'storage'].sort());
});

test('optional_host_permissions 恰好是 *://*/*', () => {
  assert.deepEqual(manifest.optional_host_permissions, ['*://*/*']);
});

test('popup / service worker / 快捷键 / 入口', () => {
  assert.equal(manifest.action.default_popup, 'popup/popup.html');
  assert.equal(manifest.background.service_worker, 'background/service-worker.js');
  assert.equal(manifest.background.type, 'module');
  assert.ok(manifest.commands['scan-page'], '需要 scan-page 快捷键');
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test tests/manifest.test.mjs`
Expected: FAIL（`ENOENT ... manifest.json`）

- [ ] **Step 3: 建 manifest 与骨架**

`manifest.json` 全文：

```json
{
  "manifest_version": 3,
  "name": "HuntLens",
  "version": "0.1.0",
  "description": "按需注入的被动信息收集 + 指纹识别",
  "action": { "default_popup": "popup/popup.html", "default_title": "HuntLens" },
  "background": { "service_worker": "background/service-worker.js", "type": "module" },
  "permissions": ["activeTab", "scripting", "storage", "cookies"],
  "optional_host_permissions": ["*://*/*"],
  "commands": {
    "scan-page": {
      "suggested_key": { "default": "Alt+Shift+S" },
      "description": "扫描当前标签页"
    }
  }
}
```

`package.json` 全文：

```json
{
  "name": "huntlens",
  "private": true,
  "type": "module",
  "scripts": { "test": "node --test tests/" }
}
```

`background/service-worker.js` 先写一行 `// HuntLens service worker（Task 7 实现）`。

`popup/popup.html` 先写一个最小壳：

```html
<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="utf-8"><link rel="stylesheet" href="popup.css"></head>
<body><div id="app">HuntLens</div><script type="module" src="popup.js"></script></body>
</html>
```

`popup/popup.css` 写 `body { width: 520px; }`；`popup/popup.js` 写 `// Task 8 实现`。

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test tests/manifest.test.mjs`
Expected: 全部 6 个 test PASS

- [ ] **Step 5: `git init` 并提交**

```bash
cd D:\ctf\插件\HuntLens
git init
git add -A
git commit -m "chore: HuntLens skeleton with manifest contract tests"
```

- [ ] **Step 6: 手动加载验证（Edge）**

`edge://extensions` → 开发者模式 → 加载解压缩的扩展 → 选 `D:\ctf\插件\HuntLens` → 确认无红色报错，扩展图标在工具栏出现。

---

### Task 2: 指纹数据预处理（build-data + 数据测试）

**Files:**
- Create: `scripts/build-data.mjs`
- Create: `data/finger-cms.json`（脚本生成，别手写）
- Create: `data/technologies.json`（脚本复制）
- Test: `tests/data.test.mjs`

**Interfaces:**
- Consumes: 无
- Produces:
  - `data/finger-cms.json` 结构 `{ version: 1, count: number, entries: Array<{cms:string, type:string, method:'keyword'|'faviconhash', location:'body'|'title'|'header', keyword:string[]}> }`
  - `data/technologies.json` = Wappalyzer 原样 `{ categories: Record<string,{name:string}>, technologies: Record<string,{cats:number[], headers?:object, cookies?:object, html?:string|string[], scripts?:string|string[], js?:object, meta?:object, url?:string, implies?:string|string[]}> }`
  - `scripts/build-data.mjs` 导出 `export function trimFingerEntries(entries)`
  - CLI：`node scripts/build-data.mjs` 读默认路径写 `data/`

- [ ] **Step 1: 写失败的测试 `tests/data.test.mjs`**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';

const fingerUrl = new URL('../data/finger-cms.json', import.meta.url);
const techUrl = new URL('../data/technologies.json', import.meta.url);

test('finger-cms.json 存在且条数正确', () => {
  const j = JSON.parse(readFileSync(fingerUrl, 'utf8'));
  assert.equal(j.version, 1);
  assert.equal(j.count, 13839);
  assert.equal(j.entries.length, 13839);
  assert.ok(statSync(fingerUrl).size < 3_500_000, '精简后应小于 3.5MB');
});

test('finger-cms 条目字段精简为 5 个', () => {
  const j = JSON.parse(readFileSync(fingerUrl, 'utf8'));
  for (const e of j.entries.slice(0, 100)) {
    assert.deepEqual(Object.keys(e).sort(), ['cms', 'keyword', 'location', 'method', 'type']);
  }
  assert.ok(j.entries.every((e) => Array.isArray(e.keyword) && e.keyword.length > 0));
});

test('technologies.json 可解析且技术数为 1422', () => {
  const db = JSON.parse(readFileSync(techUrl, 'utf8'));
  assert.equal(Object.keys(db.technologies).length, 1422);
  assert.ok(Object.keys(db.categories).length > 50);
  assert.ok(db.technologies['1C-Bitrix']);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test tests/data.test.mjs`
Expected: FAIL（`ENOENT ... data/finger-cms.json`）

- [ ] **Step 3: 写 `scripts/build-data.mjs` 并生成数据**

要点（可自写实现细节）：

```js
// 导出：trimFingerEntries(entries) —— 把每条只保留 cms/type/method/location/keyword
// 默认源：D:/ctf/插件/GodEyes-V0.2.0/finger.json
// 默认源2：D:/ctf/webtool/ApolloScanner-master/Assets/wappalyzer/data/technologies.json
// 默认输出：data/finger-cms.json、data/technologies.json
// 跑法：node scripts/build-data.mjs
```

执行：`node scripts/build-data.mjs`，确认 `data/` 下两个文件生成。

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test tests/data.test.mjs`
Expected: 3 个 test PASS

- [ ] **Step 5: 提交**

```bash
git add -A
git commit -m "feat: preprocess GodEyes CMS fingerprints and copy Wappalyzer technologies"
```

---

### Task 3: 提取规则与分类（patterns.js + classify.js）

**Files:**
- Create: `shared/patterns.js`
- Create: `shared/classify.js`
- Test: `tests/classify.test.mjs`

**Interfaces:**
- Consumes: 无
- Produces:
  - `shared/patterns.js` 导出：`CATEGORIES: string[]`、`SKIP_JS_PATTERNS: RegExp[]`、`DOMAIN_BLACKLIST: string[]`
  - `shared/classify.js` 导出（**后续 Task 6/7/8 按这些签名用**）：
    ```js
    /**
     * @typedef {{ value: string, source: string }} Finding
     * @param {string} text
     * @param {string} source        // 'page' | 'js:<url>' | 'resource' | 'header' | 'cookie'
     * @param {{ blacklist?: string[] }} [opts]
     * @returns {Record<string, Finding[]>}
     */
    export function extractFromText(text, source, opts = {})

    /**
     * @param {string[]} urls
     * @param {string} source
     * @returns {Record<string, Finding[]>}
     */
    export function extractFromUrls(urls, source)

    /**
     * @param {Array<Record<string, Finding[]>>} parts
     * @returns {Record<string, Finding[]>}
     */
    export function mergeFindings(parts)

    /** @param {string} url @returns {boolean} */
    export function isSkippedJs(url)

    /** 分类固定展示顺序 */
    export const CATEGORY_ORDER
    ```

分类 key（`CATEGORY_ORDER` 就是这串）：

```
apis, urls, domains, ips, jsFiles, docFiles, moduleFiles, imageFiles, idKeys, credentials, phones, emails, idcards, jwts, companies
```

- [ ] **Step 1: 写失败的测试 `tests/classify.test.mjs`**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractFromText, extractFromUrls, mergeFindings, isSkippedJs, CATEGORY_ORDER,
} from '../shared/classify.js';

const SAMPLE = `
  fetch("/api/v1/user/list");
  var u = "https://api.example.com:8443/v2/orders?id=1";
  var ip = "192.168.1.10:8080";
  var phone = "13800138000";
  var mail = "admin@example.com";
  var idcard = "110101199001011234";
  var jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
  var key = "AKIAIOSFODNN7EXAMPLE";
  var pwd = "password=hunter2";
  var a = "/static/js/app.3f2a1b.js";
  var b = "/files/report.pdf";
  var c = "/lib/xx.jar";
  var d = "https://www.w3.org/2000/svg";
`;

test('extractFromText 各类都能提取', () => {
  const r = extractFromText(SAMPLE, 'page');
  assert.ok(r.apis.some((f) => f.value.includes('/api/v1/user/list')));
  assert.ok(r.urls.some((f) => f.value === 'https://api.example.com:8443/v2/orders?id=1'));
  assert.ok(r.ips.some((f) => f.value === '192.168.1.10:8080'));
  assert.ok(r.phones.some((f) => f.value === '13800138000'));
  assert.ok(r.emails.some((f) => f.value === 'admin@example.com'));
  assert.ok(r.idcards.some((f) => f.value === '110101199001011234'));
  assert.ok(r.jwts.some((f) => f.value.startsWith('eyJhbGciOiJIUzI1NiJ9.')));
  assert.ok(r.idKeys.some((f) => f.value === 'AKIAIOSFODNN7EXAMPLE'));
  assert.ok(r.credentials.some((f) => f.value.includes('hunter2')));
  assert.ok(r.jsFiles.some((f) => f.value.includes('app.3f2a1b.js')));
  assert.ok(r.docFiles.some((f) => f.value === '/files/report.pdf'));
  assert.ok(r.moduleFiles.some((f) => f.value === '/lib/xx.jar'));
  assert.ok(r.urls.every((f) => f.source === 'page'));
});

test('黑名单域名被过滤（w3.org）', () => {
  const r = extractFromText(SAMPLE, 'page');
  assert.ok(!r.urls.some((f) => f.value.includes('w3.org')));
});

test('extractFromUrls：pathname 带 /api 归 apis，.js 归 jsFiles', () => {
  const r = extractFromUrls(['https://a.com/api/v1/x', 'https://a.com/static/app.js'], 'resource');
  assert.ok(r.apis.some((f) => f.value === '/api/v1/x'));
  assert.ok(r.jsFiles.some((f) => f.value === 'https://a.com/static/app.js'));
  assert.ok(r.urls.length >= 2);
});

test('mergeFindings 按 value 去重、保留先到的 source', () => {
  const a = { apis: [{ value: '/a', source: 'page' }] };
  const b = { apis: [{ value: '/a', source: 'js:x.js' }, { value: '/b', source: 'js:x.js' }] };
  const m = mergeFindings([a, b]);
  assert.equal(m.apis.length, 2);
  assert.equal(m.apis.find((f) => f.value === '/a').source, 'page');
});

test('isSkippedJs 识别公共库', () => {
  assert.equal(isSkippedJs('https://x.com/js/jquery-3.6.0.min.js'), true);
  assert.equal(isSkippedJs('https://x.com/js/vue.min.js'), true);
  assert.equal(isSkippedJs('https://x.com/js/app.3f2a1b.js'), false);
});

test('CATEGORY_ORDER 15 个 key', () => {
  assert.equal(CATEGORY_ORDER.length, 15);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test tests/classify.test.mjs`
Expected: FAIL（`Cannot find module ... shared/classify.js`）

- [ ] **Step 3: 实现 `shared/patterns.js` 与 `shared/classify.js`**

参考来源（压缩代码，只用来抄规则，别整段搬）：
- `D:\ctf\插件\GodEyes-V0.2.0\content.js` 里的 `SCANNER_CONFIG`（正则）、`SCANNER_FILTER`（过滤/黑名单）、`SKIP_JS_PATTERNS`、`DOMAIN_BLACKLIST`、`SHORT_VALUES`/`MEDIUM_VALUES`/`LONG_VALUES`/`KEY_BLACKLIST`、`CHINESE_BLACKLIST`

规则要求（可自选实现细节，但必须让上面测试通过）：
- `apis`：引号里的 `/xxx/yyy` 路径（长度 > 4，非纯数字/符号、非文件扩展名结束）
- `urls`：`http(s)://...`；命中 `DOMAIN_BLACKLIST`（`w3.org`、`schema.org`、`ns.adobe.com` 等）的丢弃
- `domains`：域名（`xxx.com` 那种），同理黑名单过滤
- `ips`：IPv4（可带端口）；去掉 `0.0.0.0`、`255.255.255.255`
- `jsFiles` / `docFiles` / `moduleFiles` / `imageFiles`：按扩展名（`js|jsx|ts|tsx|css`，`pdf|doc(x)|xls(x)|ppt(x)|zip|rar|sql|bak|txt|csv`，`jar|war|ear|class|dll|so|dylib|lib`，`jpg|png|gif|svg|webp|mp4|mp3|...`）
- `idKeys`：`AKIA[0-9A-Z]{16}`、`LTAI[a-z0-9]{12,30}`、`AKID[a-z0-9]{13,40}`、`ghp_|gho_|ghu_|ghs_|ghr_|github_pat_`、`AIza[0-9A-Za-z_-]{35}`、`glpat-` 等；加通用 key 模式（`key/secret/token/ak` = 引号里值长 ≥16）
- `credentials`：`password|passwd|pwd|pass|user(name)?|login|account|token|secret|api_?key` 后跟 `:` 或 `=` 和引号值（值长度 ≥4，且不是纯中文）
- `phones`：`(?<!\d)(1[3-9]\d{9})(?!\d)`
- `emails`：常规邮箱正则
- `idcards`：18 位（`110101199001011234` 这种）和 15 位
- `jwts`：`eyJ...` 三段式
- `companies`：中文公司名（含 `公司|集团|科技|中心|软件` 等），照 GodEyes 的中文黑名单过滤
- `extractFromUrls(urls, source)`：全 URL 进 `urls`，`pathname + search` 进 `apis`（只有 pathname 不以文件扩展名结尾时才进），带扩展名的进对应文件类
- `mergeFindings`：`value` 为 key 去重，保留先到的 `source`
- `isSkippedJs(url)`：URL 文件名匹配 `SKIP_JS_PATTERNS`（jQuery、Vue、React、Bootstrap、layui、element-ui、echarts、lodash、moment、axios、…从 GodEyes 抄）
- `CATEGORY_ORDER`：上面 15 个 key 的数组

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test tests/classify.test.mjs`
Expected: 6 个 test PASS

- [ ] **Step 5: 提交**

```bash
git add -A
git commit -m "feat: merge GodEyes + FindSomething extraction rules into shared/classify"
```

---

### Task 4: 指纹匹配（fingerprint.js）

**Files:**
- Create: `shared/fingerprint.js`
- Test: `tests/fingerprint.test.mjs`

**Interfaces:**
- Consumes: `data/finger-cms.json` 的 `entries` 形状（Task 2）；`data/technologies.json` 的 db 形状（Task 2）
- Produces:
  ```js
  /**
   * @param {Array<{cms:string,type:string,method:string,location:string,keyword:string[]}>} entries
   * @param {{title?:string, html?:string, headers?:Record<string,string>}} ctx
   * @returns {Array<{name:string, type:string, source:'godeyes', matchedBy:string}>}
   */
  export function matchCms(entries, ctx)

  /**
   * @param {{categories:Record<string,{name:string}>, technologies:Record<string,object>}} db
   * @param {{html?:string, headers?:Record<string,string>, cookies?:Record<string,string>, scriptUrls?:string[], meta?:Record<string,string>, url?:string, jsVars?:Record<string,string>}} ctx
   * @returns {Array<{name:string, source:'wappalyzer', categories:string[], matchedBy:string[]}>}
   */
  export function matchWappalyzer(db, ctx)
  ```

- [ ] **Step 1: 写失败的测试 `tests/fingerprint.test.mjs`**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchCms, matchWappalyzer } from '../shared/fingerprint.js';

const CMS_ENTRIES = [
  { cms: '测试CMS', type: 'CMS', method: 'keyword', location: 'body', keyword: ['Powered by TestCMS'] },
  { cms: '标题系统', type: '其他', method: 'keyword', location: 'title', keyword: ['标题关键字'] },
  { cms: '无关系统', type: '其他', method: 'keyword', location: 'body', keyword: ['绝不出现的词'] },
];

test('matchCms：body 与 title 都命中，source 是 godeyes', () => {
  const r = matchCms(CMS_ENTRIES, {
    title: '标题关键字 - 首页',
    html: '<html>Powered by TestCMS</html>',
    headers: {},
  });
  assert.deepEqual(r.map((x) => x.name).sort(), ['测试CMS', '标题系统'].sort());
  assert.ok(r.every((x) => x.source === 'godeyes'));
});

test('matchWappalyzer：headers / html 命中 + implies 展开 + categories 映射', () => {
  const db = {
    categories: { 1: { name: 'CMS' }, 18: { name: 'Web frameworks' } },
    technologies: {
      TestTech: { cats: [1], headers: { 'X-Powered-By': 'TestTech' }, implies: 'PHP' },
      PHP: { cats: [18] },
      HtmlTech: { cats: [1], html: 'data-htmltech' },
    },
  };
  const r = matchWappalyzer(db, {
    html: '<div data-htmltech>',
    headers: { 'x-powered-by': 'TestTech 1.0' },
    cookies: {}, scriptUrls: [], meta: {}, url: 'https://e.com/', jsVars: {},
  });
  const names = r.map((x) => x.name);
  assert.ok(names.includes('TestTech'));
  assert.ok(names.includes('HtmlTech'));
  assert.ok(names.includes('PHP'), 'implies 要展开');
  const php = r.find((x) => x.name === 'PHP');
  assert.ok(php.categories.includes('Web frameworks'));
});

test('matchWappalyzer：空 ctx 不炸', () => {
  const db = { categories: {}, technologies: { X: { cats: [] } } };
  assert.deepEqual(matchWappalyzer(db, {}), []);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test tests/fingerprint.test.mjs`
Expected: FAIL（缺 `shared/fingerprint.js`）

- [ ] **Step 3: 实现 `shared/fingerprint.js`**

要点：
- `matchCms(entries, ctx)`：
  - `location: 'body'` → 在 `ctx.html` 里 `includes` 任一 keyword
  - `location: 'title'` → 在 `ctx.title` 里
  - `location: 'header'` → 在 `ctx.headers` 的 value 拼起来的字符串里
  - `method: 'faviconhash'` → **跳过**（v1 不匹配，交给 Task 5 后面接）
  - 性能：13k 条要对 300ms 内（先用简单循环 + `includes`，如果慢再改 Aho–Corasick —— 实测后再定）
- `matchWappalyzer(db, ctx)`：支持这些维度（其它字段忽略）
  - `headers`：key 用 lowercase 比；值是正则字符串（可能带 `\;version:\1` 尾巴，取 `split(/\\?;version:/)[0]`）
  - `cookies`：`cookies[name]` 存在即算（值为空字符串时），否则用正则比 `cookies[name]`
  - `html`：string 或 string[]，正则比 `ctx.html`
  - `scripts`：string 或 string[]，正则比 `ctx.scriptUrls.join(' ')`
  - `meta`：`[name, regex]`，正则比 `ctx.meta[name.toLowerCase()]`
  - `url`：正则比 `ctx.url`
  - `js`：`[varPath, regex]`，`ctx.jsVars[varPath]` 存在即算（空字符串）否则正比比它
  - `implies`：string 或 string[]，命中后把这些名字也加进结果（`matchedBy: ['implies']`，递归 ≤ 3 层，防环）
  - 结果 `categories`：`cats.map(id => db.categories[id]?.name).filter(Boolean)`
- 正则编译要 `try/catch`（数据里可能有坏正则）

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test tests/fingerprint.test.mjs`
Expected: 3 个 test PASS

- [ ] **Step 5: 实测 13k 指针对大 HTML 的耗时**

Run: `node -e "const {matchCms}=await import('./shared/fingerprint.js');const j=await import('./data/finger-cms.json',{with:{type:'json'}});const html='x'.repeat(500000);const t=Date.now();matchCms(j.default.entries,{html,title:'',headers:{}});console.log(Date.now()-t,'ms')" --input-type=module`
（若这条命令因 `import ... with { type: 'json' }` 版本差异报错，用 `readFileSync` + `JSON.parse` 起个临时 mjs 跑同样的事）
Expected: 打印的 ms < 300；否则改用 Aho–Corasick 实现再测一次

- [ ] **Step 6: 提交**

```bash
git add -A
git commit -m "feat: CMS + Wappalyzer fingerprint matchers"
```

---

### Task 5: mmh3 / favicon hash

**Files:**
- Create: `shared/mmh3.js`
- Test: `tests/mmh3.test.mjs`

**Interfaces:**
- Consumes: 无
- Produces:
  ```js
  /** 标准 MurmurHash3 x86 32-bit（有符号 int32） @param {string|Uint8Array} input @param {number} [seed] */
  export function murmur3_32(input, seed = 0)

  /** fofa 口径的 favicon hash：base64 每 76 字符插 \n + 结尾 \n 后做 mmh3(seed 0) @param {Uint8Array} bytes */
  export function faviconHash(bytes)
  ```

- [ ] **Step 1: 写失败的测试 `tests/mmh3.test.mjs`**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { murmur3_32, faviconHash } from '../shared/mmh3.js';

test('murmur3_32 标准测试向量', () => {
  assert.equal(murmur3_32(''), 0);
  assert.equal(murmur3_32('foo'), -156908512);
  assert.equal(murmur3_32('hello'), 613153351);
  assert.equal(murmur3_32('The quick brown fox jumps over the lazy dog'), 776992547);
});

test('faviconHash = mmh3(base64 每 76 字换行 + 结尾换行)', () => {
  const bytes = new TextEncoder().encode('a'.repeat(100));
  const b64 = Buffer.from(bytes).toString('base64').replace(/(.{76})/g, '$1\\n') + '\\n';
  assert.equal(faviconHash(bytes), murmur3_32(b64));
});

test('murmur3_32 接受 Uint8Array 与字符串一致', () => {
  const bytes = new TextEncoder().encode('foo');
  assert.equal(murmur3_32(bytes), -156908512);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test tests/mmh3.test.mjs`
Expected: FAIL（缺 `shared/mmh3.js`）

- [ ] **Step 3: 实现 `shared/mmh3.js`**

- `murmur3_32`：标准 MurmurHash3 x86_32（用 `Math.imul`，seed 默认 0），返回**有符号** int32（`h | 0`）
- `faviconHash(bytes)`：把 `bytes` base64 编码（浏览器/Node 都能用的实现——纯 JS 写 base64，别依赖 `Buffer`，Node 22 里 `btoa` 也能用）→ 每 76 字符插 `\n` → 结尾补 `\n` → `murmur3_32(...)`

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test tests/mmh3.test.mjs`
Expected: 3 个 test PASS

- [ ] **Step 5: 提交**

```bash
git add -A
git commit -m "feat: murmur3_32 + fofa-style favicon hash"
```

---

### Task 6: content/scanner.js（被注入的扫描器）

**Files:**
- Create: `content/scanner.js`
- Test: `tests/scanner.test.mjs`

**Interfaces:**
- Consumes: 无（**必须是经典脚本**：`executeScript({files})` 不支持 `import`）
- Produces: 文件最后一条语句是 `(async () => { ... return {...}; })()`，返回值形状：
  ```js
  {
    url: string,              // location.href
    title: string,            // document.title
    html: string,             // documentElement.outerHTML，最多 5,000,000 字符
    scriptUrls: string[],     // <script src> 的绝对 URL
    resourceUrls: string[],   // performance.getEntriesByType('resource').map(e => e.name)
    meta: Record<string,string>, // meta 的 name|property|http-equiv(小写) -> content
    cookieNames: string[]     // document.cookie 里的 key
  }
  ```

- [ ] **Step 1: 写失败的测试 `tests/scanner.test.mjs`（用 `node:vm` 伪造 DOM）**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const code = readFileSync(new URL('../content/scanner.js', import.meta.url), 'utf8');

function fakeSandbox(overrides = {}) {
  return {
    document: {
      title: '示例标题',
      documentElement: { outerHTML: '<html>hi</html>' },
      cookie: 'a=1; b=2',
      querySelectorAll(sel) {
        if (sel === 'script[src]') return [{ src: 'https://a.com/app.js' }];
        if (sel === 'meta') return [{ getAttribute: (k) => ({ name: 'description', content: 'd' }[k] ?? null) }];
        return [];
      },
    },
    performance: { getEntriesByType: () => [{ name: 'https://a.com/api/x' }] },
    location: { href: 'https://a.com/p' },
    ...overrides,
  };
}

test('scanner 返回约定形状', async () => {
  const r = await vm.runInNewContext(code, fakeSandbox());
  assert.equal(r.url, 'https://a.com/p');
  assert.equal(r.title, '示例标题');
  assert.equal(r.html, '<html>hi</html>');
  assert.deepEqual(r.scriptUrls, ['https://a.com/app.js']);
  assert.deepEqual(r.resourceUrls, ['https://a.com/api/x']);
  assert.deepEqual(r.cookieNames, ['a', 'b']);
  assert.equal(r.meta.description, 'd');
});

test('html 超过 5,000,000 字符时被截断', async () => {
  const big = 'x'.repeat(5_500_000);
  const r = await vm.runInNewContext(code, fakeSandbox({
    document: {
      title: 't',
      documentElement: { outerHTML: big },
      cookie: '',
      querySelectorAll: () => [],
    },
  }));
  assert.equal(r.html.length, 5_000_000);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test tests/scanner.test.mjs`
Expected: FAIL（缺 `content/scanner.js`）

- [ ] **Step 3: 实现 `content/scanner.js`**

按上面的 Produces 形状写，结尾必须是 async IIFE 的返回值（`executeScript` 会 await Promise 并把它当 result）。要点：
- 行首别写 `import`/`export`
- `scriptUrls` 用 `[...document.querySelectorAll('script[src]')].map(s => s.src).filter(Boolean)`
- `meta` 的 key 小写
- `cookieNames` 用 `document.cookie.split(';')` 切 key 并去重（`document.cookie` 为空时返回 `[]`）
- `html` 截断到 5,000,000 字符

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test tests/scanner.test.mjs`
Expected: 2 个 test PASS

- [ ] **Step 5: 提交**

```bash
git add -A
git commit -m "feat: on-demand injected content scanner"
```

---

### Task 7: background/service-worker.js（扫描编排）

**Files:**
- Modify: `background/service-worker.js`（Task 1 的空壳）
- Create: `tests/sw-helpers.test.mjs`（对可移植的纯逻辑：`pickJsToFetch`、`isUnauthorized` 等）

**Interfaces:**
- Consumes: `shared/classify.js`（`extractFromText`、`extractFromUrls`、`mergeFindings`、`isSkippedJs`、`CATEGORY_ORDER`）、`shared/fingerprint.js`（`matchCms`、`matchWappalyzer`）、`content/scanner.js` 的返回形状、`data/*.json`
- Produces:
  - 消息协议（popup 用）：
    - `{ type: 'HL_GET', tabId }` → `{ status: 'none'|'scanning'|'done'|'error', result?: ScanResult, error?: string }`
    - `{ type: 'HL_SCAN', tabId }` → `{ ok: true, result } | { ok: false, error }`
  - storage.session key：`hl_res_${tabId}`
  - `ScanResult` 形状（Task 8 按这个渲染）：
    ```js
    {
      url: string,
      scannedAt: number,      // Date.now()
      durationMs: number,
      categories: Record<string, Finding[]>,   // 15 类（CATEGORY_ORDER）
      fingerprints: Array<{name:string, type?:string, source:'godeyes'|'wappalzer', matchedBy:string|string[]}>,
      headers: Record<string,string>,          // 全部小写 key
      cookieNames: string[],
      frames: string[],                         // 各 frame 的 url
      unauthorizedJs: string[],                 // 因没授权没抓到文本的 JS 完整 URL
      logs: string[]
    }
    ```

**扫描流程（`async function runScan(tabId)`）**：
1. `chrome.tabs.get(tabId)` 取 `tab.url`；不是 `http(s):` 就直接返回 `{ok:false, error:'该页面不支持扫描（仅支持 http/https）'}`（Review Focus 3）
2. `chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['content/scanner.js'] })` → 每个 frame 一个结果；**逐 frame 用 try/catch 包**（跨域 frame 注入失败不能炸整个扫描，Review Focus 2）
3. `fetch(tab.url, { credentials: 'include' })` 拿响应头 → `Object.fromEntries([...r.headers].map(([k,v]) => [k.toLowerCase(), v]))`；fetch 失败就给 `{}`
4. `chrome.cookies.getAll({ url: tab.url })` 拿 cookie 名 → 失败 catch 成 `[]`（Review Focus 4）
5. JS 列表：所有 frame 的 `scriptUrls` 去重 → 用 `isSkippedJs` 过滤公共库 → 截到 30 个
   - 「默认抓」的判定：`sameOrigin = origin === tab 的 origin`；`sameSite = eTLD+1 相同`（不需要 PSL，用「剥掉最左一段后的域名」近似就够了）
   - 不满足的进 `unauthorizedJs`（除非 `chrome.permissions.contains({origins:[origin+'/*']})` 为 true）
6. `fetchJsTexts(urls)`：并发 4，超时 5s，单文件 ≤ 2MB（读 `arrayBuffer` 后按大小截断/跳过）
7. 提取：每 frame 的 `html` 跑 `extractFromText(html, 'page')`；每段 JS 文本跑 `extractFromText(text, 'js:' + url)`；`resourceUrls` 跑 `extractFromUrls(urls, 'resource')`；`headers` 里挑出 Server / X-Powered-By 等作为一条 `headers` 展示（可选）→ 全部 `mergeFindings`
8. 指纹：
   - `matchCms(fingerCms.entries, { title, html, headers })`（多 frame 就每 frame 各自 match 再合并）
   - `matchWappalyzer(techDb, { html, headers, cookies, scriptUrls, meta, url, jsVars })`
   - `jsVars`：另起一次 `chrome.scripting.executeScript({ target:{tabId}, world:'MAIN', func: (paths) => {…}, args: [paths] })`（`paths` = 所有技术 `js` 字段的 key 列表；`func` 里用 `path.split('.').reduce((o,k)=>o?.[k], window)` 取到值再 `String(v).slice(0,200)`；整体 try/catch）
9. 组装 `ScanResult`，写 `chrome.storage.session.set({['hl_res_'+tabId]: result})`
10. `chrome.tabs.onRemoved` 时删 key；`chrome.commands.onCommand` 触发当前 tab 的 `runScan`
11. 把 `runScan` 暴露到 `globalThis.__hl = { runScan }` 方便在 Service Worker DevTools 里手测

**可移植纯逻辑（写进 `tests/sw-helpers.test.mjs` 的部分）**：
- `pickJsToFetch(scriptUrls, pageUrl, grantedOrigins)` → `{ toFetch: string[], unauthorized: string[] }`（去重、`isSkippedJs` 过滤、同源/同站放行、其余看 `grantedOrigins`、最多 30 个）
- `sameSite(a, b)`：剥掉最左一段比较（`a.b.com` → `b.com`）

- [ ] **Step 1: 写失败的测试 `tests/sw-helpers.test.mjs`**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sameSite, pickJsToFetch } from '../shared/js-plan.js';

test('sameSite 用剥一段的近似', () => {
  assert.equal(sameSite('https://static.a.com/x.js', 'https://a.com/'), true);
  assert.equal(sameSite('https://b.com/x.js', 'https://a.com/'), false);
});

test('pickJsToFetch：同源放行、公共库跳过、未授权进 unauthorized、最多 30 个', () => {
  const page = 'https://a.com/page';
  const urls = [
    'https://a.com/app.js',
    'https://a.com/js/jquery-3.6.0.min.js',
    'https://static.a.com/main.js',
    'https://cdn.other.com/lib.js',
    ...Array.from({ length: 40 }, (_, i) => `https://a.com/js/chunk${i}.js`),
  ];
  const { toFetch, unauthorized } = pickJsToFetch(urls, page, []);
  assert.equal(toFetch.length, 30);
  assert.ok(toFetch.includes('https://a.com/app.js'));
  assert.ok(toFetch.includes('https://static.a.com/main.js'));
  assert.ok(!toFetch.some((u) => u.includes('jquery')));
  assert.ok(unauthorized.includes('https://cdn.other.com/lib.js'));
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test tests/sw-helpers.test.mjs`
Expected: FAIL（缺 `shared/js-plan.js`）

- [ ] **Step 3: 实现 `shared/js-plan.js`（`sameSite` + `pickJsToFetch`），再写 `background/service-worker.js` 全部流程**

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test tests/sw-helpers.test.mjs`
Expected: 2 个 test PASS

- [ ] **Step 5: 手动验证（Service Worker DevTools）**

1. `edge://extensions` → 重新加载 HuntLens
2. 点「Service Worker」打开 DevTools → Console 里跑：
   ```js
   __hl.runScan((await chrome.tabs.query({active:true,currentWindow:true}))[0].id)
   ```
（先切到一个普通 https 页面再跑）
3. 看返回的 `ScanResult`：`categories.apis.length > 0`、`fingerprints.length >= 0`、`durationMs` 合理
4. 切到 `edge://settings` 再跑一次 → 应返回 `{ok:false, error:'该页面不支持扫描（仅支持 http/https）'}`，不挂住

- [ ] **Step 6: 提交**

```bash
git add -A
git commit -m "feat: service worker scan orchestration"
```

---

### Task 8: popup UI（状态机 / 渲染 / 导出 / 设置 / 授权）

**Files:**
- Modify: `popup/popup.html`、`popup/popup.css`、`popup/popup.js`
- Test: `tests/popup-logic.test.mjs`（`isSamePage`、导出格式）

**Interfaces:**
- Consumes: `HL_GET` / `HL_SCAN` 消息协议 + `ScanResult` 形状（Task 7）
- Produces:
  - `popup/popup.js` 导出（放 `shared/popup-logic.js` 里方便测）：`isSamePage(resultUrl, currentUrl): boolean`、`toTxt(result): string`

**行为（对 Spec §5.2.1 / §5.5）**：
- 打开 popup：`chrome.tabs.query({active:true,currentWindow:true})` 拿 tabId/tabUrl → 发 `HL_GET`
  - `status === 'none'` → 自动 `HL_SCAN`
  - `status === 'done'` 且 `isSamePage(result.url, tabUrl)` → 渲染上次结果
  - `status === 'done'` 且 URL 变了 → 自动 `HL_SCAN`
  - `status === 'scanning'` → 显示「扫描中…」
  - `status === 'error'` → 显示错误文本（中文）
- 顶部：域名 + 计数摘要（`接口 12 · 敏感 3 · 指纹 4 · 资源 20`）+ 「重新扫描」按钮 + 「导出 ▾」（JSON / TXT）
- 标签页：接口 / 敏感 / 指纹 / 资源 / 设置
  - 接口：`apis` + `urls`（合并展示或分两栏都行）
  - 敏感：`idKeys` `credentials` `phones` `emails` `idcards` `jwts` `companies`
  - 指纹：`fingerprints`（展示 name + source 标签 `godeyes`/`wappalyzer` + categories）
  - 资源：`jsFiles` `docFiles` `moduleFiles` `imageFiles`（imageFiles 默认折叠）
  - 设置：`maxJs`（默认 30）、`maxJsBytes`（默认 2MB）、`deep`（默认 false）、`blacklist`（文本框，一行一个）、存 `chrome.storage.local`
- 每条：`value` + `source`（小的灰字）+ 点一下复制
- 「复制全部」；导出 JSON（`{url, scannedAt, categories, fingerprints}` 原样）/ TXT（`toTxt(result)`：`【接口】\n/api/x\n...`）
- 顶部条：`result.unauthorizedJs.length > 0` → 「发现 N 个未授权 JS [授权抓取]」→ 点击调 `chrome.permissions.request({origins:[...前5个 origin+'/*']})`，成功后重发 `HL_SCAN`
- 需要 `isSamePage` 规则：比较 `new URL(a)` 与 `new URL(b)` 的 `origin + pathname`（**不含 hash、不含 search**，Review Focus 5）

- [ ] **Step 1: 写失败的测试 `tests/popup-logic.test.mjs`**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isSamePage, toTxt } from '../shared/popup-logic.js';

test('isSamePage 忽略 hash 与 query', () => {
  assert.equal(isSamePage('https://a.com/p?x=1#top', 'https://a.com/p?y=2'), true);
  assert.equal(isSamePage('https://a.com/p', 'https://a.com/q'), false);
});

test('toTxt 按分类输出', () => {
  const txt = toTxt({
    url: 'https://a.com',
    categories: { apis: [{ value: '/api/x', source: 'page' }] },
    fingerprints: [{ name: 'Nginx', source: 'wappalyzer' }],
  });
  assert.ok(txt.includes('【接口】'));
  assert.ok(txt.includes('/api/x'));
  assert.ok(txt.includes('Nginx'));
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test tests/popup-logic.test.mjs`
Expected: FAIL（缺 `shared/popup-logic.js`）

- [ ] **Step 3: 实现 `shared/popup-logic.js` + 重写 `popup/popup.html` / `popup.css` / `popup.js`**

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test tests/popup-logic.test.mjs`
Expected: 2 个 test PASS

- [ ] **Step 5: 手动验收（对 Spec §7）**

1. 重新加载扩展 → 打开任意 https 页 → 点图标 → 自动扫描 → 结果出来（接口 / JS / 指纹至少一类非空）
2. 打开 gamekee 那篇 572 图的攻略 → 点图标 → 计时：**出结果 ≤ 5 秒**，页面不卡
3. `edge://extensions` → 该扩展的「检查视图: Service Worker」和 Chrome 任务管理器里看：不点图标时没有任何 content script 在跑
4. 同一页内滚动（hash 变化）→ 再点图标不应触发重扫
5. 切到 `edge://settings` → 点图标 → 显示中文错误提示，不卡「扫描中」

- [ ] **Step 6: 提交**

```bash
git add -A
git commit -m "feat: popup UI with state machine, export, settings, per-origin JS authorization"
```

---

### Task 9: 收尾——README + 全量测试 + 真站验收

**Files:**
- Create: `README.md`
- 可能修：上面任何 task 里发现的问题

**Interfaces:** 无

- [ ] **Step 1: 写 `README.md`**

内容：一句话介绍、怎么加载（`edge://extensions` → 开发者模式 → 加载解压缩的扩展 → 选 `D:\ctf\插件\HuntLens`）、怎么用（点图标 / `Alt+Shift+S`）、设置项说明、数据来源（GodEyes finger.json / Wappalyzer technologies.json）、性能说明（不点不注入）。

- [ ] **Step 2: 跑全部测试**

Run: `node --test tests/`
Expected: 所有 test PASS

- [ ] **Step 3: 真站验收（Spec §7）**

- [ ] 加载无报错
- [ ] 任意 SRC 目标站扫描有结果
- [ ] 不点扩展时无 content script 常驻
- [ ] gamekee 重页面 ≤ 5 秒出结果、页面不卡
- [ ] 指纹：至少命中一个（例如 Nginx / PHP / 某 CMS）

- [ ] **Step 4: 提交**

```bash
git add -A
git commit -m "docs: README + full test pass"
```
