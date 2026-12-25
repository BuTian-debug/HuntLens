// 提取规则与去噪（规则来源：GodEyes content.js 的 SCANNER_CONFIG / SCANNER_FILTER + FindSomething）

/** 结果分类，展示顺序也按这个来 */
export const CATEGORIES = [
  'apis', 'urls', 'domains', 'ips',
  'jsFiles', 'docFiles', 'moduleFiles', 'imageFiles',
  'idKeys', 'credentials', 'phones', 'emails', 'idcards', 'jwts', 'companies',
];

// ---------- 文件扩展名 ----------

export const JS_EXT = /\.(js|jsx|ts|tsx|css|map)(?:\?[^'"`]*)?$/i;
export const DOC_EXT = /\.(pdf|docx?|xlsx?|pptx?|zip|rar|7z|sql|bak|txt|csv|md|exe|apk|dmg)(?:\?[^'"`]*)?$/i;
export const MODULE_EXT = /\.(jar|war|ear|class|dll|so|dylib|lib)(?:\?[^'"`]*)?$/i;
export const FONT_EXT = /\.(ttf|eot|woff2?|otf)(?:\?[^'"`]*)?$/i;
export const IMAGE_EXT = /\.(jpe?g|png|gif|bmp|webp|svg|ico|mp3|mp4|m4a|wav|swf|ogg)(?:\?[^'"`]*)?$/i;

// ---------- 通用提取正则（全部带 g，使用前先 lastIndex = 0） ----------

/** 引号里以 / ./ ../ 开头的路径（GodEyes API.PATTERN 精简版） */
export const QUOTED_PATH_RE = /['"`]((?:\.{0,2}\/)[^'"`\s<>(){}\\]{1,300})['"`]/g;

/** 完整 URL（http/https/ws/ftp，域名或 IP 主机） */
export const URL_RE = /(?:https?|wss?|ftp):\/\/(?:(?:[\w-]+\.)+[a-z]{2,}|(?:\d{1,3}\.){3}\d{1,3})(?::\d{1,5})?(?:[/?#][^\s'"`<>(){}|\\]*)?/gi;

/** 裸域名 */
export const DOMAIN_RE = /\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|cn|net|org|gov|edu|io|cc|top|xyz|vip|info|biz|me|tv|co|site|online|tech|cloud|app|dev|shop|club|work|live|link|pro|asia|mobi|name|ltd|group|company|store|pub|fun|space|website|icu|art|law|media|news|host|today|world|life|team|zone|social|center|cool|email|plus|run|city|fyi|tax|market|sale|mba|win|bid|loan|ink|design|fashion|love|red|kim|pet|ski|video|guru|fund|gold|wang|beer)\b/gi;

/** IPv4（可带端口） */
export const IP_RE = /(?<!\.|\d)(?:(?:25[0-5]|2[0-4]\d|1\d{2}|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d{2}|[1-9]?\d)(?::\d{1,5})?(?!\.|[0-9])/g;

/** 手机号（中国大陆） */
export const PHONE_RE = /(?<!\d|\.)(?:1[3-9]\d{9})(?!\d)/g;

/** 邮箱 */
export const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+/g;

/** 身份证（18 位） */
export const IDCARD_RE = /(?<!\d)\d{6}(?:18|19|20)\d{2}(?:0[1-9]|10|11|12)(?:0[1-9]|[12]\d|30|31)\d{3}[\dXx](?!\d)/g;

/** JWT（三段式 eyJ...） */
export const JWT_RE = /\bey[A-Za-z0-9_-]{8,}\.ey[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;

/** 中文公司名 */
export const COMPANY_RE = /(?:[\u4e00-\u9fa5（）]{4,15}[^的](?:公司|中心)|[\u4e00-\u9fa5（）]{2,10}[^的](?:软件)|[\u4e00-\u9fa5]{2,15}(?:科技|集团))/g;

// ---------- 密钥 / 凭证 ----------

/** 已知厂商密钥（照抄 GodEyes ID_KEY.patterns） */
export const KEY_PATTERNS = [
  { name: '微信开放平台密钥', re: /\bwx[a-z0-9]{15,18}\b/g },
  { name: 'AWS 密钥', re: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: '阿里云密钥', re: /\bLTAI[A-Za-z\d]{12,30}\b/g },
  { name: 'Google API 密钥', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { name: '腾讯云密钥', re: /\bAKID[A-Za-z\d]{13,40}\b/g },
  { name: '京东云密钥', re: /\bJDC_[0-9A-Z]{25,40}\b/g },
  { name: '其他 AWS 密钥', re: /\b(?:A3T[A-Z0-9]|AKIA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA|ASIA)[A-Z0-9]{16}\b/g },
  { name: '支付宝开放平台密钥', re: /\b(?:AKLT|AKTP)[a-zA-Z0-9]{35,50}\b/g },
  { name: 'GitLab Token', re: /\bglpat-[a-zA-Z0-9\-=_]{20,22}\b/g },
  { name: 'GitHub Token', re: /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[a-zA-Z0-9_]{36,255}\b/g },
  { name: 'Apple 开发者密钥', re: /\bAPID[a-zA-Z0-9]{32,42}\b/g },
  { name: '企业微信密钥', re: /\bww[a-z0-9]{15,18}\b/g },
];

/** 通用 key=value / key: value 形状的密钥（GodEyes ID_KEY.patterns 的 key1 精简）
 *  前后量词必须有界（{0,40}）：压缩 JS 里超长 [\w-] 连续串会让无界量词回溯到 O(L²) */
export const GENERIC_KEY_RE = /(?:[\w-]{0,40}(?:secret|oss|bucket|key|token)[\w-]{0,40})\s*[:=]\s*(?:"([^"\s,<>()]{6,120})"|'([^'\s,<>()]{6,120})'|([0-9a-zA-Z_-]{16,64}))/gi;

/** 用户/口令类凭证赋值（GodEyes CREDENTIALS.patterns 精简；量词有界同上） */
export const CRED_RE = /['"]?[\w-]{0,40}(?:pwd|passwd|password|pass|user|member|account|login|admin|root)[\w-]{0,40}['"]?\s*[:=]\s*(?:"([^"\s,()]{4,120})"|'([^'\s,()]{4,120})'|([^\s,;'"()]{4,120}))/gi;

/** 凭证值里要丢掉的垃圾词 */
export const KEY_BLACKLIST = new Set([
  'size', 'row', 'dict', 'up', 'highlight', 'cabin', 'cross', 'time',
]);

// ---------- 去噪黑名单 ----------

/** 域名/URL 黑名单（默认值，popup 设置里可改） */
export const DOMAIN_BLACKLIST = [
  'w3.org', 'schema.org', 'ns.adobe.com', 'purl.org', 'xmlsoap.org',
  'openxmlformats.org', 'googleapis.com', 'gstatic.com', 'google-analytics.com',
  'googletagmanager.com', 'facebook.com', 'apple.com', 'mozilla.org',
  'microsoft.com/fwlink', 'reactjs.org', 'vuejs.org', 'github.com/facebook',
];

/** GodEyes 的 FILTERED_CONTENT_TYPES：这些字面量不算接口 */
export const FILTERED_CONTENT_TYPES = [
  'multipart/form-data', 'node_modules/', 'pause/break', 'partial/ajax',
  'chrome/', 'firefox/', 'edge/', 'examples/element-ui', 'static/js/',
  'static/css/', 'stylesheet/less', 'jpg/jpeg/png/pdf', 'yyyy/mm/dd',
  'dd/mm/yyyy', 'mm/dd/yy', 'yy/mm/dd', 'm/d/Y', 'm/d/y', 'xx/xx',
  'zrender/vml/vml',
];

/** GodEyes 的 DOMAIN.BLACKLIST：代码里的表达式不算域名 */
export const DOMAIN_NOISE = [
  'el.datepicker.today', 'obj.style.top', 'window.top', 'mydragdiv.style.top',
  'container.style.top', 'location.host', 'page.info', 'res.info', 'item.info',
];

/** 中文黑名单（公司名去噪，照抄 GodEyes CHINESE_BLACKLIST） */
export const CHINESE_BLACKLIST = new Set([
  '请', '输入', '前往', '整个', '常用', '咨询', '为中心', '是否', '以上', '目前',
  '任务', '或者', '推动', '需要', '直接', '识别', '获取', '用于', '清除', '遍历',
  '使用', '是由', '您', '用户', '一家', '项目', '等', '造价', '判断', '通过', '为了',
  '可以', '掌握', '传统', '杀毒', '允许', '分析', '包括', '很多', '接', '未经', '方式',
  '些', '的', '第三方', '因此', '形式', '任何', '提交', '多数', '其他', '执行', '操作',
  '维护', '或', '其它', '分享', '导致', '一概', '所有', '及其', '以及', '应当', '条件',
  '除非', '否则', '违反', '将被', '提供', '无法', '建立', '打造', '帮助', '依法', '鉴于',
  '快速', '构建', '是', '在', '去', '恶意', '挖矿', '流氓', '勒索', '依靠', '基于', '通常',
  '这', '个', '没有', '并', '、', '，', '查看', '确保', '提高', '减少', '检查', '更新',
  '卸载', '常见', '依赖', '进行', '测试', '作弊', ' ',
]);

// ---------- CMS 关键词质量分级（GodEyes 数据里有一堆 body / js/app / "Powered by" 这类通用词） ----------

/** 通用噪声关键词（小写比较）：命中也不算强指纹 */
const WEAK_KEYWORD_SET = new Set([
  // HTML / JS 骨架
  'body', 'html', 'head', 'script', 'style', 'div', 'span', 'input', 'meta', 'title',
  'class', 'iframe', 'powered by', 'js/app', 'js/app.', '/js/app', 'apps', 'host', 'url',
  'charset', 'utf-8', 'text/html', 'http-equiv', 'x-powered-by', 'user-agent', 'viewport',
  'generator', 'description', 'keywords', 'noopener', 'nofollow', 'stylesheet', 'javascript',
  'application/json', 'location.href', 'window.location', 'document.cookie', 'document.write',
  'document.getelementbyid', 'innerhtml', 'must-revalidate', 'httponly', '&copy;', '&nbsp;',
  'form', 'table', 'footer', 'header', 'sidebar', 'navbar', 'banner', 'modal', 'canvas',
  'cookie', 'session', 'token', 'favicon.png', 'favicon.ico', 'logo.png',
  // 通用英文单词
  'body', 'user', 'users', 'admin', 'login', 'logout', 'signup', 'register', 'index', 'home',
  'main', 'test', 'error', 'success', 'system', 'welcome', 'default', 'public', 'static',
  'images', 'image', 'content', 'common', 'module', 'theme', 'themes', 'plugins', 'plugin',
  'redirect', 'search', 'download', 'upload', 'profile', 'config', 'assets', 'vendor',
  'uploads', 'fonts', 'username', 'password', 'copyright', 'application', 'support',
  'platform', 'language', 'workflow', 'moment', 'email', 'phone', 'address', 'message',
  'comment', 'article', 'news', 'video', 'gallery', 'category', 'template', 'install',
  'update', 'version', 'cache', 'width', 'height', 'color', 'border', 'margin', 'padding',
  'display', 'position', 'center', 'flex', 'grid', 'submit', 'reset', 'close', 'open',
  'text', 'link', 'icon', 'menu', 'nav', 'tab', 'card', 'panel', 'list', 'item', 'page',
  'pages', 'view', 'show', 'hide', 'click', 'hover', 'focus', 'load', 'ready', 'ajax',
  'json', 'xml', 'soap', 'cors', 'auth', 'oauth', 'verify', 'secure', 'warning', 'notice',
  'alert', 'confirm', 'loading', 'progress', 'wrapper', 'container', 'section', 'widget',
  'component', 'library', 'framework', 'server', 'client', 'proxy', 'gateway', 'firewall',
  'router', 'switch', 'device', 'manager', 'console', 'dashboard', 'account', 'member',
  'settings', 'database', 'mysql', 'redis', 'linux', 'windows', 'apache', 'nginx', 'iis',
  'node', 'java', 'python', 'php', 'css', 'react', 'vue', 'angular', 'jquery', 'bootstrap',
  'element', 'layui', 'bootstrap.js', 'app.js', 'main.js', 'index.js', 'js/', 'css/', 'img/',
  'www.', 'http://', 'https://', '==', '!==', 'null', 'undefined', 'true', 'false',
  // 通用 HTML 头 / 元信息 / 前后端泛词（GodEyes 数据里带大写版本的会被误判成强指纹）
  'frontend', 'backend', 'x-ua-compatible', 'ua-compatible', 'ns-cache', 'content-type',
  'text/css', 'text/javascript', 'application/javascript', 'content-length', 'cache-control',
  'login.js', 'common.js', 'vendor.js', 'chunk.js', 'utils.js', 'config.js', 'jquery.min.js',
  'bootstrap.min.js', 'jquery.js',
]);

/** 中文通用词：命中也不算强指纹（欢迎 / 登录 / 管理系统 这类到处都是） */
const WEAK_CJK_SET = new Set([
  '欢迎', '登录', '首页', '后台', '管理', '系统', '提示', '下载', '搜索', '关于', '联系',
  '版权', '服务', '平台', '中心', '信息', '网络', '安全', '技术', '支持', '帮助', '更多',
  '查看', '详情', '提交', '返回', '错误', '成功', '失败', '用户名', '密码', '欢迎使用',
  '欢迎光临', '用户登录', '系统登录', '管理后台', '提示信息', '管理系统', '登录系统',
  '管理平台', '视频监控', '监控设备', '办公系统', '管理平台登录', '系统管理', '在线客服',
]);

/**
 * 这个 CMS 关键词是不是「弱」的（短、通用、HTML 片段、代码片段）
 * @param {string} kw
 */
export function isWeakCmsKeyword(kw) {
  const k = String(kw ?? '').trim();
  if (k.length < 2) return true;

  const ascii = /^[\x20-\x7e]+$/.test(k);
  if (!ascii) {
    // 中文关键词：只有通用词算弱（宝塔 / 用友 这种专名算强）
    return WEAK_CJK_SET.has(k);
  }

  const lower = k.toLowerCase();
  if (WEAK_KEYWORD_SET.has(lower)) return true;
  if (lower.length < 5) return true;              // 短 ASCII 词基本都是噪声
  if (/^[<>=/"'.,;:()[\]{}\s-]/.test(k)) return true; // 以符号开头
  if (/["'=]/.test(k)) return true;               // HTML 属性碎片 name="generator"
  if (/\s/.test(k) && lower.length < 12) return true; // 短的多词短语 Powered by
  // 以脚本 / 样式 / 图片扩展名结尾（login.js / favicon.png）；只认这些，别把 ASP.NET 这类专名打死
  if (/\.(js|css|png|gif|jpe?g|ico|svg|html?|php|jsp|xml|json|txt)$/.test(lower)) return true;
  if (/^[a-z]+$/.test(k) && k.length < 8) return true; // 纯小写单词（theme / redirect / login）
  return false;
}

/** 公共 JS 库：按文件名跳过（照抄 GodEyes API.SKIP_JS_PATTERNS） */
export const SKIP_JS_PATTERNS = [
  /^jquery([.-]?\d*\.?\d*\.?\d*)?(?:[.-]cookie)?(?:[.-]fancybox)?(?:[.-]validate)?(?:[.-]artDialog)?(?:[.-]blockui)?(?:[.-]pack)?(?:[.-]base64)?(?:[.-]md5)?(?:[.-]min)?\.js$/i,
  /^(?:vue|vue-router|vuex)[.-]?\d*\.?\d*\.?\d*(?:\.min)?\.js$/i,
  /^(react|react-dom)[.-]?\d*\.?\d*\.?\d*(?:\.min)?\.js$/i,
  /^bootstrap(?:\.bundle)?[.-]?\d*\.?\d*\.?\d*(?:[.-]datepicker|datetimepicker)?(?:[.-]zh-CN)?(?:[.-]min)?\.js$/i,
  /^(layui|lay|layer|liger|h-ui|element-ui|ueditor|kindeditor|ant-design)[.-]?\d*\.?\d*\.?\d*(?:[.-]all)?(?:\.admin)?(?:[.-]config)?(?:[.-]min)?\.js$/i,
  /^(echarts|chart|highcharts)[.-]?\d*\.?\d*\.?\d*(?:\.min)?\.js$/i,
  /^(lodash|moment|katex|tableexport|axios|plupload|pqgrid|md5)[.-]?\d*\.?\d*\.?\d*(?:\.full)?(?:\.min)?\.js$/i,
  /^(polyfill|modernizr|device|less|isotope\.pkgd|lhgdialog|kendo\.web|datatables|editor|seajs-style|seajs-text|tinymce|jsencrypt|backbone|select2|underscore|ext-all|exporter|buttons)[.-]?\d*\.?\d*\.?\d*(?:[.-]dev)?(?:[.-]min)?\.js$/i,
  /^(datepicker|datetimepicker|clipboard|stomp|tree|sockjs|socket\.io|md5\.min|summernote|swiper|laydate|codemirror|prism|highlight)[.-]?\d*\.?\d*\.?\d*(?:\.min)?\.js$/i,
];
