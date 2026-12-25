// 被 chrome.scripting.executeScript({files}) 注入的扫描器
// 注意：必须是经典脚本（不能有 import/export），最后一条语句是 async IIFE 的返回值
(() => {
  const MAX_HTML = 5000000; // html 回传上限 5,000,000 字符

  function pickMeta() {
    const out = {};
    let nodes = [];
    try {
      nodes = document.querySelectorAll('meta');
    } catch {
      return out;
    }
    for (const el of nodes) {
      const key = (el.getAttribute('name') || el.getAttribute('property') || el.getAttribute('http-equiv') || '').trim();
      if (!key) continue;
      const value = el.getAttribute('content') || '';
      const k = key.toLowerCase();
      if (out[k] === undefined) out[k] = value;
    }
    return out;
  }

  function pickScriptUrls() {
    const out = [];
    try {
      for (const el of document.querySelectorAll('script[src]')) {
        if (el && el.src) out.push(String(el.src));
      }
    } catch {
      /* 忽略 */
    }
    return [...new Set(out)];
  }

  function pickResourceUrls() {
    const out = [];
    try {
      const entries = performance.getEntriesByType('resource');
      for (const e of entries) {
        if (e && e.name) out.push(String(e.name));
      }
    } catch {
      /* 忽略 */
    }
    return [...new Set(out)];
  }

  function pickIconUrls() {
    const primary = [];
    const secondary = [];
    try {
      for (const el of document.querySelectorAll('link[rel]')) {
        const rel = String((el && (el.rel || el.getAttribute?.('rel'))) || '').toLowerCase();
        if (!rel.includes('icon')) continue;
        const href = el && el.href ? String(el.href) : '';
        if (!href) continue;
        // 优先 shortcut icon / icon，apple-touch-icon / mask-icon 放后面
        if (rel === 'icon' || rel === 'shortcut icon') primary.push(href);
        else secondary.push(href);
      }
    } catch {
      /* 忽略 */
    }
    return [...new Set([...primary, ...secondary])];
  }

  function pickCookieNames() {
    const out = [];
    try {
      const raw = document.cookie || '';
      for (const part of raw.split(';')) {
        const name = part.split('=')[0].trim();
        if (name) out.push(name);
      }
    } catch {
      /* 忽略 */
    }
    return [...new Set(out)];
  }

  function pickHtml() {
    let html = '';
    try {
      html = document.documentElement ? document.documentElement.outerHTML : '';
    } catch {
      html = '';
    }
    if (typeof html !== 'string') return '';
    return html.length > MAX_HTML ? html.slice(0, MAX_HTML) : html;
  }

  return (async () => {
    const html = pickHtml();
    return {
      url: String(location.href || ''),
      title: String(document.title || ''),
      html,
      scriptUrls: pickScriptUrls(),
      resourceUrls: pickResourceUrls(),
      iconUrls: pickIconUrls(),
      meta: pickMeta(),
      cookieNames: pickCookieNames(),
    };
  })();
})();
