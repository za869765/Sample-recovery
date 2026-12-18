// v0.3.85 通行證（從腸胃篩工作台進入）
// 權杖格式：<scope>.<到期毫秒>.<簽章>，scope = rw（可讀寫）| ro（唯讀分享）
// 簽章 = base64url(HMAC-SHA256(SIGN_KEY, 'sr-' + scope + ':' + 到期毫秒))
// SIGN_KEY 為 Pages secret，與腸胃 GAS 指令碼屬性 D1_SIGN_KEY 相同（訊息前綴不同，跟 D1 快照權杖互不通用）。
const enc = new TextEncoder();

function b64url(bytes){
  let s = ''; for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlToBytes(s){
  const t = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(t + '==='.slice((t.length + 3) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const hmacKey = (secret, use) =>
  crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [use]);

/** 驗證權杖；成功回 {scope, exp}，失敗回 null */
export async function verifyToken(tok, secret){
  try{
    if (!tok || !secret) return null;
    const p = String(tok).split('.');
    if (p.length !== 3 || (p[0] !== 'rw' && p[0] !== 'ro') || !/^\d{13}$/.test(p[1])) return null;
    if (Number(p[1]) <= Date.now()) return null;
    const ok = await crypto.subtle.verify('HMAC', await hmacKey(secret, 'verify'),
      b64urlToBytes(p[2]), enc.encode('sr-' + p[0] + ':' + p[1]));
    return ok ? { scope: p[0], exp: Number(p[1]) } : null;
  }catch(e){ return null; }
}

/** 簽發權杖 */
export async function signToken(scope, exp, secret){
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret, 'sign'), enc.encode('sr-' + scope + ':' + exp));
  return scope + '.' + exp + '.' + b64url(sig);
}
