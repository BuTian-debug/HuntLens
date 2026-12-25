# HuntLens

![HuntLens Banner](docs/banner.jpg)

按需注入的被动信息收集 + 指纹识别（Chrome / Edge，MV3，纯原生零构建）。

点一下扩展图标才注入扫描，**不点不花任何性能**：没有 `content_scripts`，没有 `host_permissions`，没有常驻后台监听。

## 截图

**「路由」页**：运行时读 Vue 路由表（示例是 Vue 3 站点，235 条路由，每条带 name 与 `vue3` 来源徽标）

![路由页](docs/shot-routes.png)

**「接口」页 + 未授权探测**：本地演示站点了「未授权探测」后命中 5 处，右侧是响应体里的命中片段

![未授权探测](docs/shot-unauth.png)

> 都是 560px 宽的真实 popup 界面（Edge headless 加载扩展后渲染，数据来自真实扫描）。

## 它做什么

一次点击，拿到当前页面的：

- **接口**：`/api/...` 路径、完整 URL、域名、IP（来自页面 HTML、inline script、同站 JS 文本、`performance` 资源列表）
- **敏感**：密钥（AKIA / LTAI / 32 位 hex…）、`user=` / `pass=` 类凭据字面量、手机号、邮箱、身份证、JWT、中文公司名
- **指纹**：GodEyes CMS 指纹（13,839 条，body / title / header 关键词 + favicon hash） + Wappalyzer 技术栈（1,422 个技术，headers / cookies / html / js / scripts / meta / url 维度）
- **路由**：Vue / SPA 前端路由 —— 运行时读 Vue2 `__vue__.$router` / Vue3 `__vue_app__.config.globalProperties.$router` 的路由表（含 children 拼接），再叠加从页面和 JS 里静态提取的 `path: '/xxx', name: 'yyy'` / `$router.push('/xxx')`
- **高危路径提示**：把已扫出来的接口 / 路由按 Actuator、Swagger/API 文档、Druid、Nacos、`.git`、`.env`、phpinfo、GraphQL、后台入口等规则**被动打标**（零额外请求），列表里直接带 `high` / `medium` 徽标
- **未授权探测**（手动按钮）：对**当前站点同源**发 18 条白名单只读 GET（`credentials: 'omit'`，不带 Cookie、不跟随重定向、4s 超时、整轮 15s 预算、只读 64KB），必须同时满足 `200 + 非 HTML 回落页 + 响应体特征正则`（如 `"_links":`、`"swagger": "2.`、`ref: refs/`）才算命中，避免把 SPA 的 200 回落页当漏洞
- **资源**：JS / 文档 / 组件（jar war class dll…）/ 图片音视频 URL
- **其它**：响应头、Cookie 名、各 iframe 的 URL、未授权 JS 列表

## 安装

1. 下载 [最新 Release](https://github.com/BuTian-debug/HuntLens/releases/latest) 的 zip 解压（或 `git clone` 本仓库）到本地任意目录
2. 打开 `edge://extensions`（Chrome 是 `chrome://extensions`）
3. 打开右上角「开发人员模式」
4. 点「加载解压缩的扩展」→ 选刚才那个 **HuntLens 目录**（里面有 `manifest.json` 的那一层）

## 使用

- 打开要看的网页 → 点工具栏的 HuntLens 图标 → 自动扫描并出结果（或按 `Alt+Shift+S`，结果进 `chrome.storage.session`，下次打开 popup 直接看）
- 同一页（不看 hash / query）再点图标 → 显示上次结果，不会重扫；页面换了会自动重扫
- 单条点击 = 复制；每组标题栏「复制全部」；右上「导出」JSON / TXT
- 顶部有**搜索框**（`Ctrl+F` 聚焦）：不区分大小写过滤当前 tab 的列表（value / source / path / name / label / evidence）
- 「接口」页顶部有「**未授权探测**」按钮：点了才发只读 GET，结果写进「未授权探测命中」分组，操作栏会提示「已探测 N 项，命中 M 处疑似暴露」
- 「路由」页：Vue / SPA 路由列表，带 `runtime:vue3` / `runtime:vue2` / `js:...` / `page` 来源标注，同样支持复制全部与高危徽标
- 「接口」/「路由」里命中的高危路径（Actuator / Swagger / Druid / .git…）会显示 `high` / `medium` 徽标，可直接点「复制全部」拿去验证
- 页面上有跨域 JS 时，顶部提示「发现 N 个未授权 JS」→ 点「授权抓取」按 origin 申请权限（一次最多 5 个域），同意后自动重扫
  - 同站但跨子域（`static.a.com`）按同站放行抓着试；被 CORS 拦掉的也会进「未授权 JS」，所以这类 JS 同样能靠授权拿到
- 「设置」页：最大 JS 数（默认 30）、单文件大小上限（默认 2MB）、深一层递归（从已抓 JS 里再找一层 `.js`，默认关）、结果过滤黑名单（一行一个，存 `chrome.storage.local`，下次扫描生效）

## 权限说明

| 权限 | 为什么 |
|------|--------|
| `activeTab` | 点图标才拿到当前标签页的临时访问权（注入 + 读页面） |
| `scripting` | 按需注入 `content/scanner.js`（`allFrames: true`，只读 DOM / `performance`） |
| `storage` | `storage.session` 存每 tab 结果；`storage.local` 存设置 |
| `cookies` | 读当前 URL 的 Cookie **名**（只用于指纹匹配与展示，不取 value） |
| `optional_host_permissions: *://*/*` | 只在用户点「授权抓取」时按单个 origin 申请（跨域 JS 文本） |

## 性能

- 不点图标：零 content script、零常驻注入（扩展不会拖慢页面，这也是它存在的原因）
- 一次扫描限额：≤30 个 JS、单 JS ≤2MB、并发 4、每个请求 5s 超时（**含读 body**，不会卡在「扫描中」）、HTML 回传 ≤5,000,000 字符
- 整轮扫描总预算 20s：超了就带着已拿到的部分出结果，不会被 Service Worker 生命周期掐死
- 提取文本总量上限 8,000,000 字符（30×2MB JS + 多 frame HTML 时截断并记 log）
- CMS 指纹：11,431 个 body 关键词建 Aho–Corasick 自动机（索引在 SW 内存里建一次复用），扫描 500KB HTML 约 20ms、5MB 约 240ms；匹配统一**不区分大小写**
- Wappalyzer 只用前 300KB HTML（指纹信号都在 head 附近）
- 响应头那一步是重发一次页面 GET：走 `force-cache`，拿到头立刻掐掉 body
- 实测（Node 代理验收，`scripts/check-real-page.mjs`）：238KB 页面全流程匹配耗时 ~340ms（不含建索引）

## 数据来源与致谢

指纹词表不是本项目的成果，是下面两个上游项目长年攒下来的，这里只是压成一个离线包、换了字段格式：

| 本仓库文件 | 上游 | 上游许可 | 本项目做了什么 |
|-----------|------|---------|----------------|
| `data/finger-cms.json`（13,839 条） | [GodEyes v0.2.0](https://github.com/Easy-Debug/GodEyesV0.2.0) 的 `finger.json`（12,098 个 CMS / 13,259 条 keyword + 580 条 faviconhash） | 上游未放许可证 | 去重、字段拍平成 `{type, location, keyword}`，规则内容未改 |
| `data/technologies.json`（1,422 个技术） | Wappalyzer 的 `technologies.json` —— 官方闭源后由 [enthec/webappanalyzer](https://github.com/enthec/webappanalyzer) 接管维护，这里取的是 [ApolloScanner](https://github.com/b0bac/ApolloScanner) 里的那份拷贝 | **GPL-3.0** | 只保留本扩展用得到的字段，删掉用不到的项 |
| `shared/patterns.js` 的正则 / 黑名单 | 参考 GodEyes `content.js` 的 `SCANNER_CONFIG` | — | 自己重写并扩充（接口 / IP / 域名 / 密钥 / 凭据 / 手机号 / 邮箱 / 身份证 / JWT / 中文公司名） |

`scripts/build-data.mjs` 干的就是上表那次精简，**上游文件没有放进仓库**，要用它自己准备：`node scripts/build-data.mjs <finger.json> <technologies.json>`，或设环境变量 `CMS_SRC` / `TECH_SRC`。

指纹库里有一批通用关键词（`js/app`、`Welcome`、`login`…），命中不代表真是那个 CMS。这类命中会被标成 **弱命中**，默认折叠在「指纹」页底部，不混进正式指纹。

`data/*.json` 的著作权属于上游，**不在本仓库 MIT 的覆盖范围内**，逐项许可与改动见 [NOTICE.md](NOTICE.md)；任一方权利人觉得这样打包不合适，说一声立刻删掉对应文件。

favicon hash 用 fofa 口径（`mmh3(base64 每 76 字符换行 + 结尾换行)`），已用 Python `mmh3.hash(base64.encodebytes(...))` 对过值，弹窗里直接给 `icon_hash` 能用的数字。

## 开发 / 测试

```bash
node --test "tests/*.test.mjs"        # 单测（Node 22+，无第三方依赖）
node scripts/smoke-sw.mjs             # 假 chrome/DOM/fetch 跑一遍 service worker 全流程
node scripts/bench-fingerprint.mjs 500000   # 指纹耗时基准
node scripts/check-real-page.mjs https://example.com --js  # 真站抓取 + 提取 + 指纹（Node 代理验收）
node scripts/build-data.mjs           # 重新生成 data/*.json（需要源文件在默认路径）
```

## 目录

```
manifest.json             MV3 清单（无 content_scripts / host_permissions）
background/service-worker.js  消息路由（HL_GET / HL_SCAN）、注入、抓取、提取、指纹、storage.session
content/scanner.js        被注入的扫描器（经典脚本，读 DOM / title / script src / meta / cookie 名 / performance 资源）
shared/patterns.js        正则与黑名单（GodEyes 规则）+ isWeakCmsKeyword
shared/classify.js        15 类提取 + 去重合并 + 公共 JS 库跳过
shared/fingerprint.js     CMS（Aho–Corasick）+ Wappalyzer 匹配
shared/mmh3.js            murmur3_32 + fofa 口径 favicon hash
shared/js-plan.js         同源 / 同站判定 + 要抓哪些 JS
shared/vue-routes.js      Vue / SPA 路由提取（静态 JS 解析 + 与运行时路由表合并）
shared/unauth.js          高危路径规则（被动打标）+ 只读未授权探测字典与响应特征校验
shared/popup-logic.js     isSamePage + 列表搜索过滤 + TXT 导出
popup/                    popup UI（6 个 tab、搜索过滤、复制、导出、设置、按 origin 授权、未授权探测）
icons/                    扩展图标（16/32/48/128 PNG，icon.svg / icon-16.svg 是源文件，放大镜 + 指纹）
data/                     精简后的指纹数据（随扩展打包；technologies.json 为 GPL-3.0）
scripts/                  数据构建、基准、冒烟、真站验收
tests/                    node:test 单测
docs/                     设计文档与实现计划、README 横幅与 popup 截图
NOTICE.md                 第三方指纹数据的来源、许可与改动说明
```

## 许可证

- 代码（`manifest.json`、`background/`、`content/`、`shared/`、`popup/`、`scripts/`、`tests/`）：[MIT](LICENSE)
- `data/technologies.json`：**GPL-3.0**（全文 [`data/LICENSE-GPL-3.0.txt`](data/LICENSE-GPL-3.0.txt)）
- `data/finger-cms.json`：来自 GodEyes，上游未声明许可，仅随本项目作离线检索用

逐项来源与改动见 [NOTICE.md](NOTICE.md)。
