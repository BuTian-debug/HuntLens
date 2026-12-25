// MurmurHash3 x86 32-bit + fofa 口径的 favicon hash

/**
 * 标准 MurmurHash3 x86_32（返回有符号 int32）
 * @param {string|Uint8Array} input
 * @param {number} [seed]
 */
export function murmur3_32(input, seed = 0) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const len = bytes.length;
  let h1 = seed | 0;
  let i = 0;

  // 每 4 字节一块
  while (i + 4 <= len) {
    let k1 = bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24);
    k1 = Math.imul(k1, 0xcc9e2d51);
    k1 = (k1 << 15) | (k1 >>> 17);
    k1 = Math.imul(k1, 0x1b873593);

    h1 ^= k1;
    h1 = (h1 << 13) | (h1 >>> 19);
    h1 = (Math.imul(h1, 5) + 0xe6546b64) | 0;
    i += 4;
  }

  // 剩下的 1~3 字节
  let k1 = 0;
  const rem = len & 3;
  if (rem === 3) k1 ^= bytes[i + 2] << 16;
  if (rem >= 2) k1 ^= bytes[i + 1] << 8;
  if (rem >= 1) {
    k1 ^= bytes[i];
    k1 = Math.imul(k1, 0xcc9e2d51);
    k1 = (k1 << 15) | (k1 >>> 17);
    k1 = Math.imul(k1, 0x1b873593);
    h1 ^= k1;
  }

  // 收尾混淆
  h1 ^= len;
  h1 ^= h1 >>> 16;
  h1 = Math.imul(h1, 0x85ebca6b);
  h1 ^= h1 >>> 13;
  h1 = Math.imul(h1, 0xc2b2ae35);
  h1 ^= h1 >>> 16;
  return h1 | 0;
}

/** 字节转 base64（不依赖 Buffer，浏览器 / Node 都能跑） */
function bytesToBase64(bytes) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

/**
 * fofa 口径的 favicon hash：base64 每 76 字符插换行 + 结尾换行，再做 mmh3(seed=0)
 * @param {Uint8Array} bytes
 */
export function faviconHash(bytes) {
  const b64 = bytesToBase64(bytes).replace(/(.{76})/g, '$1\n') + '\n';
  return murmur3_32(b64);
}
