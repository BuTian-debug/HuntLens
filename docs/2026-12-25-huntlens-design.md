# HuntLens 设计文档

日期：2026-12-25
状态：待批准

## 1. 意图与背景

**做什么**：一个新的浏览器扩展（Chrome / Edge，MV3），把三个扩展的能力合到一起：

| 来源 | 借鉴的能力 |
|---|---|
| GodEyes（D:\ctf\插件\GodEyes-V0.2.0） | 「信息搜集」20 类结果（apis / absoluteApis / domains / ips / phones / emails / idcards / jwts / credentials / idKeys / urls / companies / cookie 名 / 各类文件），以及 CMS 指纹（finger.json：12,098 个 CMS，13,259 条 keyword + 580 条 faviconhash） |
| Wappalyzer | 技术栈指纹（technologies.json：1,422 个技术，按 headers / cookies / html / js / scripts / meta / url 等维度匹配，categories 分类） |
| FindSomething | 页面 HTML/JS 被动提取接口 URL、IP、域名、手机号、邮箱、证件号、密钥凭证 |

**为什么**：SRC 挖洞时要在三个插件间来回切换；且用户刚经历 Edge 卡顿，实测根因就是 GodEyes 这类 `<all_urls>` 全站注入的扩展。

**成功长什么样**：打开目标站 → 点一下扩展图标 → 几秒内拿到这个站的接口/后台路径、敏感信息、技术栈与 CMS 指纹；**不点就不花任何性能**（零常驻注入、零常驻监听）。

## 2. 目标 / 非目标 / 反目标

### v1 目标
1. **点一下扫**：点扩展图标（或快捷键）后才注入脚本，对当前 tab 做一次性被动扫描：页面 HTML、同源 JS 文本、响应头、Cookie 名。
2. **提取规则**：合并 GodEyes 信息搜集 20 类 + FindSomething 类别，按下面 §5.3 分类出结果。
3. **两套指纹并存**：GodEyes CMS 指纹 + Wappalyzer 技术栈指纹，结果里标出来源。
4. **结果 UI**：分类展示，单条/全部复制，导出 JSON / TXT。
5. **性能闸门**：manifest 不配 `content_scripts`、不配 `<all_urls>` host 权限、不挂常驻 webRequest。

### 非目标（v1 不做）
- 主动扫描（爆破路径、发 payload、改包）——只读当前页已有的资源
- GodEyes 的「Cookie 管理」「URL 多开」「网站解析」这三个 tab
- 自动整站爬取、递归爬行
- 任何数据外发（全部本地）

### 反目标（做成这几条之一都算失败）
- 装完不点就在后台跑（最后交到「用户点一下才动」）
- 扫描卡住页面 / 卡住浏览器（大 JS、死循环、13k 指纹匹配太慢）
- 结果全是噪声（`w3.org` schema、jQuery 这类第三方公共库、`www.apple.com/app/wappalyzer` 这种无关 URL）

## 3. 约束

- **MV3**，Chrome / Edge 通用；纯原生 JS/HTML/CSS，**零构建、零 npm 运行时依赖**
- 数据来自本机已有文件：
  - `D:\ctf\插件\GodEyes-V0.2.0\finger.json`（3.1MB）
  - `D:\ctf\webtool\ApolloScanner-master\Assets\wappalyzer\data\technologies.json`（486KB）
- 目录：`D:\ctf\插件\HuntLens\`（工作名，可改）
- 单文件不超过约 500，代码注释中文、标识符英文（用户偏好）

## 4. 方案（已选）

| 方案 | 内容 | 取舍 |
|---|---|---|
| A. 在 GodEyes 源码上二开 | 保留它的 6 个 tab 和现有逻辑 | 它的 JS 是压缩成一坨的，改起来别扭；`<all_urls>` 注入 + webRequest 常驻这毛病还在 |
| **B. 新建轻量 MV3 扩展（已选）** | 重写为「按需注入」，指纹数据复用三家，规则重写为可读代码 | 界面和扫描逻辑要重做，但性能可控、后续好改 |
| C. 命令行工具 | 只做规则整合，不做 UI | 不符合「浏览器里点一下」的使用习惯 |

## 5. 设计

### 5.1 目录结构

```
D:\ctf\插件\HuntLens\
  manifest.json
  background/
    service-worker.js        # 消息路由、按需注入、抓取、指纹匹配
  content/
    scanner.js               # 被 executeScript 注入的扫描函数
  popup/
    popup.html / popup.css / popup.js
  data/
    finger-cms.json          # GodEyes finger.json 精简版
    technologies.json        # Wappalyzer 技术栈（原样）
  shared/
    patterns.js              # 提取正则 / 分类规则 / 去噪
    fingerprint.js           # CMS + Wappalyzer 匹配
    mmh3.js                  # favicon hash（可选）
  docs/
    2026-12-25-huntlens-design.md
```

### 5.2 性能设计（核心卖点）

| 做法 | 说明 |
|---|---|
| **不写 `content_scripts`** | manifest 里没有全站注入。用户点图标 → SW 调 `chrome.scripting.executeScript({target:{tabId}, files:['content/scanner.js']})` |
| **不写 `host_permissions`** | 只用 `activeTab`（点击授予当前源临时权限）+ `scripting` + `storage`（+ `cookies` 可选） |
| **不挂常驻 webRequest** | 响应头改用 SW 里的 `fetch(url,{credentials:'include'})` 读；`Set-Cookie` 读不到就走 `chrome.cookies` |
| **大 JSON 懒加载** | `finger-cms.json` / `technologies.json` 只在第一次扫描时 fetch，缓存在 SW 内存里 |
| **JS 抓取限额** | ≤ 30 个文件、单个 ≤ 2MB、并发 ≤ 4、超时 5s；公共库（jQuery/Vue/React/Bootstrap/layui/element-ui…）按 GodEyes 的 `SKIP_JS_PATTERNS` 名单跳过 |
| **不装 Observer** | 不挂 MutationObserver；v2 再给「动态扫描」开关 |
| **结果存 `chrome.storage.session`** | 内存级、关浏览器即清；不用 localStorage |
| **指纹匹配** | CMS keyword 用 Aho–Corasick 或预筛（13k 条要压到 ~300ms 内，实测后定）；Wappalyzer 按我们有数据的维度匹配 |

### 5.2.1 扫描触发与状态机（决定）

打开 popup 时按当前 tab 的状态决定：

| 当前 tab 状态 | popup 行为 |
|---|---|
| 没有结果 | **自动开始扫描**（等于「点一下图标就扫」） |
| 结果里的 URL == 当前 URL | 显示上次结果 + 「重新扫描」按钮 |
| 结果里的 URL != 当前 URL（导航走了） | **自动重新扫描**（旧结果作废） |
| 正在扫描 | 显示进度 |

快捷键（`commands`，默认 `Alt+Shift+S`）等价于「扫一下当前 tab」。结果按 `tabId` 存 `chrome.storage.session`，tab 关闭则清。

### 5.2.2 第一方 / 第三方（决定）

- **同源** = 与当前 tab 完全相同的 origin（scheme + host + port）→ 默认抓
- **同站** = 同 eTLD+1（如 `a.example.com` 与 `static.example.com`）→ 也算第一方
- **第三方** = 其它域 → 默认**不抓文本**，只记录 URL

跨站/跨子域 JS 的文本需要授权：`optional_host_permissions` 声明 `*://*/*`，扫描后如果发现未授权的 JS（同站或第三方），popup 显示「发现 N 个未授权 JS，[授权抓取]」→ 调 `chrome.permissions.request({origins:[...]})` 只申请这些 origin（一次最多 5 个），用户同意后再抓。

### 5.2.3 扫描输入（决定）

scan 的输入除了 DOM / script src / inline script / title，还要收：

- `performance.getEntriesByType('resource')` 里的全部 resource URL（XHR / fetch / 动态 import 的 chunk / img 等）——**SPA 站的接口 URL 往往只在这里出现**，JS 文本里没有
- 页面 `location.href` 和当前 frame 的 URL（多 frame 时每 frame 一条）

这些 URL 统一喂给 §5.3 的 `urls` / `apis` 分类。

### 5.2.4 「深一层递归」含义（决定）

= **从已抓到的 JS 文本里再匹配出 `.js` 引用并抓它们的文本一层**（同源/已授权域），不是沿链接扫下一页、不做整站爬行。默认关闭；开启后最多再加 30 个、只加一层、不递归多层。

### 5.2.5 域名过滤（决定）

v1 **只做「结果过滤黑名单」**（扫描完成后过滤 `domains`/`urls`/`apis` 里的噪声），默认内置 w3.org、schema.org、googleapis.com 之类，可在设置里编辑。**不做「扫描准入白名单」**（不做「不在白名单就拒绝扫」）。

### 5.2.6 iframe（决定）

`executeScript({allFrames: true})`：每 frame 各跑一遍 scanner，结果合并去重、带 frame URL；跨域 frame 注入失败就跳过（记一条日志，不报错）。指纹匹配以顶层 frame 的 HTML 为主，其它 frame 的技术栈另外标 `frame` 来源。

### 5.3 结果分类（合并后）

| 分类 key | 内容 | 说明（去噪规则） |
|---|---|---|
| `apis` | `/api/...` 及相对接口路径 | 去重，合并进 `absoluteApis`+`apis`，值保留原样 |
| `urls` | 完整 http(s) URL | 去掉 w3.org、schema、svg 命名空间这类 |
| `domains` | 外域域名 | 同 GodEyes 的 DOMAIN 黑名单（`location.host` 这种不算） |
| `ips` | IP（可带端口） | 去 0.0.0.0 / 255.255.255.255 |
| `jsFiles` | JS 文件 URL | 带来源页 |
| `docFiles` | pdf / doc / xls / zip / rar / sql / bak 之类 | |
| `moduleFiles` | .jar .war .class .dll .so .lib … | |
| `imageFiles` | 图片 / 音频 / 视频 | 低价值，UI 上默认折叠 |
| `vulnFiles` 之类先不单独出 | | |
| `idKeys` | 密钥（AKIA/ LTAI / gh p_ / wx... / 32 位 hex…） | 沿用 GodEyes 的 KEY 黑名单（`size`/`row` 之类不算） |
| `credentials` | `user=` / `pass=` / `pwd=` 这类字面量 | 沿用 GodEyes 的短值/中文/坐标过滤 |
| `phones` / `emails` / `idcards` | 手机号 / 邮箱 / 身份证 | |
| `jwts` | JWT | |
| `companies` | 中文公司名 | 沿用中文黑名单 |
| `cookies` | Cookie 名（键） | 指纹用 + 展示 |
| `headers` | 响应头（Server / X-Powered-By / X-AspNet-Version...） | |
| `fingerprints` | 两个来源混排：`{name, type, source: 'godeyes'|'wappalyzer', confidence…}` | |

### 5.4 指纹

**GodEyes CMS 指纹**（`finger-cms.json`，从 3.1MB 精简成 `[cms, type, method, location, keyword[]]`）：
- `method`：`keyword`（13,259 条，location 是 body / title / header）与 `faviconhash`（580 条）
- 注意：GodEyes 现有的 favicon hash 实现是「简化 hash」不是 mmh3，跟 finger.json 里的哈希值（mmh3 口径）**对不上**——等于现在没起作用。v1 尝试按 fofa 口径（`mmh3(base64(favicon))` 带换行）重算；对上就留，对不上就标记为未验证。

**Wappalyzer 技术栈**（technologies.json，1,422 个技术）：
- 支持维度：`headers`（响应头）、`cookies`、`html`（页面 HTML 正则）、`scripts`（script src 正则）、`js`（JS 文本正则）、`meta`、`url`。其余维度（ `dom`、`xhr` 等）v1 不匹配。
- 结果按 categories 归类（例如 CMS / 框架 / JS 库 / Web 服务器 / CDN / 分析）并合并 `implies`（该技术意味着的依赖，比如某个 CMS implies PHP）。

### 5.5 UI（popup）

```
┌──────────────────────────────────────────────┐
│  example.com   [重新扫描]  [导出▾]   进度 100%  │
│  接口 12 · 敏感 3 · 指纹 4 · 资源 20            │
├──────────────────────────────────────────────┤
│ 接口 | 敏感 | 指纹 | 资源 | 设置                │
├──────────────────────────────────────────────┤
│  /api/user/list                    [复制]      │
│    来自  app.3f2a1.js                          │
│  /admin/login                                   │
├──────────────────────────────────────────────┤
```

- 触发与状态机见 §5.2.1（打开无结果/URL 变了 → 自动扫；否则显示上次结果 + 「重新扫描」）
- 单条点击复制；复制全部；导出 JSON / TXT（TXT 格式：分类标题 + 每行一条）
- 「设置」：`最大 JS 数`、`单文件大小上限`、`深一层递归`（默认否）、`结果过滤黑名单`（可编辑）
- 扫描后发现未授权的跨域 JS → 顶部条「发现 N 个未授权 JS [授权抓取]」，点了才走 §5.2.2 的按 origin 授权

### 5.6 权限

```json
"permissions": ["activeTab", "scripting", "storage", "cookies"]
"host_permissions": []
```

- 不在 manifest 里声明任何站点权限；`activeTab` 靠用户点图标获得当前源临时权限
- `optional_host_permissions: ["*://*/*"]`：跨域/跨子域 JS 文本要抓时，按 §5.2.2 **按 origin 申请**（一次最多 5 个），用户同意才抓；不一次性要 `<all_urls>`

### 5.7 数据流

```
popup 打开（无结果/URL 变了）/ 点「重新扫描」/ 快捷键
  → SW: chrome.scripting.executeScript({allFrames:true}, scanner.js)
        // 每 frame 读 DOM、script src、inline script、title、location.href
        // 以及 performance.getEntriesByType('resource') 的 URL 列表
  → SW: fetch(pageUrl) 拿响应头
  → SW: chrome.cookies.getAll({url}) 拿 cookie 名
  → SW: 逐个 fetch 同源 JS 文本（并发 4，超时 5s）；未授权的跨域 JS 只记 URL
  → SW+shared: 跑提取正则 + 两套指纹匹配 + 结果过滤黑名单
  → 写 chrome.storage.session[tabId] → 回传 popup 渲染
```

## 6. 留给 builder 的判断（我留给我自己的）

- Aho–Corasick 还是简单 includes 循环——**实测后再定**（目标 13k 条在 300ms 内）
- `finger-cms.json` 精简后转成什么格式（数组 object / 按 location 分桶）——**自己定**
- favicon hash 的 mmh3 实现对不对——**用一个真站验证**
- UI 细节（配色、宽度、字体）——**自己定**

## 7. 验收标准

1. `chrome://extensions` 加载 `D:\ctf\插件\HuntLens` 无报错
2. 打开任意一个 SRC 目标站，点图标 → 结果出来，至少 apis / jsFiles / 指纹 各有一组结果
3. 打开 `edge://extensions` 的「任务管理器」验证：不点扩展时没有 content script / 它自己的进程闲置
4. 扫完一个典型页面（如 gamekee 那篇 572 张图的攻略）：**popup 出结果不超过 5 秒**，页面不卡
