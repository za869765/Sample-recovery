// v0.3.85 所有 /api/* 都要帶通行證（標頭 X-Token）：
//   rw 權杖（腸胃篩工作台簽發，12 小時）→ 可讀寫
//   ro 權杖（唯讀分享連結，最長 7 天）  → 只能 GET
// 沒設定 SIGN_KEY 時一律擋下（寧可打不開，也不要變成公開）。
import { verifyToken } from './_auth.js';

const deny = (status, error, message) => new Response(JSON.stringify({ ok: false, error, message }), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
});

export async function onRequest(ctx){
  const { request, env } = ctx;
  if (!env.SIGN_KEY) return deny(503, 'auth_not_configured', '系統尚未設定通行證金鑰，請聯絡維護人員。');
  const t = await verifyToken(request.headers.get('X-Token') || '', env.SIGN_KEY);
  if (!t) return deny(401, 'auth', '通行證無效或已過期，請從腸胃篩工作台重新開啟。');
  if (t.scope === 'ro' && request.method !== 'GET') return deny(403, 'readonly', '唯讀連結不能修改資料。');
  ctx.data.auth = t;
  return ctx.next();
}
