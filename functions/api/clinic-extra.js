// v6.6.4 門診送管頁面「＋1 管」：個案額外消耗一支管子，記到腸胃 GAS 的「庫存交易」分頁
// POST   /api/clinic-extra  Body: { sheet, rowNum, idno, name, source:'116'|'115' }
//   - 先核對該列身分證（對不上 409，不寫）
//   - 116 年（2027-01）起：source 116 → 毀損（算 116 耗損）；115 → 結轉扣除（用 115 結轉，不算 116 帳）
//     116 年以前一律記「毀損」
//   - 一列：[日期, 類別, 類型, -1, '', '', 來源分頁, 列號, 姓名, 備註]（與 GAS addInventoryTransaction 同欄位）
// DELETE /api/clinic-extra  Body: { sheet, rowNum }  → 刪掉這個個案最後一筆「＋1 管」（按錯時復原）
import { getSheetId, getAccessToken, sheetsAPI, tabIds, json } from './_sheets.js';

export const TX_TAB = '庫存交易';
export const EXTRA_NOTE = '門診送管頁面＋1 管';
const TAB_RE = /^(\d{3})門診(腸|胃)篩$/;
const A1 = t => `'${t}'`;
const FREE_FROM = '2027-01-01';

function twToday(){ return new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10); }

function check(b){
  if (!TAB_RE.test(String(b.sheet || ''))) return '不是門診分頁';
  if (!Number.isInteger(b.rowNum) || b.rowNum < 2) return 'rowNum 錯誤';
  return '';
}

export async function onRequestPost({ request, env }){
  try{
    const b = await request.json();
    const err = check(b);
    if (err) return json({ok:false, error:err}, 400);
    if (!b.idno) return json({ok:false, error:'缺少身分證字號（核對用）'}, 400);
    if (b.source && !['116', '115'].includes(b.source)) return json({ok:false, error:'source 只能是 116 或 115'}, 400);
    const sheetId = getSheetId(env);
    const token = await getAccessToken(env);
    const got = await sheetsAPI(`/${sheetId}/values/${encodeURIComponent(`${A1(b.sheet)}!A1:Z${b.rowNum}`)}?valueRenderOption=UNFORMATTED_VALUE`, 'GET', null, token);
    const rows = got.values || [];
    const h = (rows[0] || []).map(x => String(x == null ? '' : x).trim());
    const iId = h.indexOf('身分證字號');
    const row = rows[b.rowNum - 1] || [];
    if (iId < 0 || String(row[iId] == null ? '' : row[iId]).trim().toUpperCase() !== String(b.idno).trim().toUpperCase()){
      return json({ok:false, error:'mismatch', message:'沒有記錄：這一列的身分證和畫面上不一致，可能有人剛插列或排序，請重新讀取後再按。'}, 409);
    }
    const today = twToday();
    const txType = (today >= FREE_FROM && b.source === '115') ? '結轉扣除' : '毀損';
    const category = b.sheet.includes('胃') ? 'HPSA（胃）' : 'FOBT（腸）';
    await sheetsAPI(`/${sheetId}/values/${encodeURIComponent(`${A1(TX_TAB)}!A:J`)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`, 'POST',
      { values: [[today.replace(/-/g, '/'), category, txType, -1, '', '', b.sheet, b.rowNum, String(b.name || '').trim(), EXTRA_NOTE]] }, token);
    return json({ok:true, txType});
  }catch(e){
    return json({ok:false, error:e.message||String(e)}, 500);
  }
}

export async function onRequestDelete({ request, env }){
  try{
    const b = await request.json();
    const err = check(b);
    if (err) return json({ok:false, error:err}, 400);
    const sheetId = getSheetId(env);
    const token = await getAccessToken(env);
    const got = await sheetsAPI(`/${sheetId}/values/${encodeURIComponent(`${A1(TX_TAB)}!A1:J`)}`, 'GET', null, token);
    const rows = got.values || [];
    let hit = -1;
    for (let i = rows.length - 1; i >= 1; i--){
      const r = rows[i] || [];
      if (String(r[6] || '').trim() === b.sheet && +r[7] === b.rowNum && String(r[9] || '').trim() === EXTRA_NOTE){ hit = i; break; }
    }
    if (hit < 0) return json({ok:false, error:'notfound', message:'這個個案沒有「＋1 管」記錄可以復原。'}, 404);
    const gid = (await tabIds(sheetId, token)).get(TX_TAB);
    await sheetsAPI(`/${sheetId}:batchUpdate`, 'POST',
      {requests:[{deleteDimension:{range:{sheetId:gid, dimension:'ROWS', startIndex:hit, endIndex:hit + 1}}}]}, token);
    return json({ok:true});
  }catch(e){
    return json({ok:false, error:e.message||String(e)}, 500);
  }
}
