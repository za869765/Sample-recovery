// POST /api/share {days?} → 產生唯讀分享權杖（需 rw 通行證，由 _middleware 檢查；最長 7 天）
import { signToken } from './_auth.js';
import { json } from './_sheets.js';

export async function onRequestPost({ request, env, data }){
  if (!data.auth || data.auth.scope !== 'rw') return json({ ok: false, error: '只有從工作台開啟才能產生分享連結' }, 403);
  let days = 7;
  try { const b = await request.json(); if (b && b.days) days = Number(b.days); } catch (e) {}
  if (!(days >= 1 && days <= 7)) days = 7;
  const exp = Date.now() + Math.round(days * 86400000);
  return json({ ok: true, tok: await signToken('ro', exp, env.SIGN_KEY), exp });
}
