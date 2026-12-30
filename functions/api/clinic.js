// 門診回收（v0.3.86）
// GET  /api/clinic           讀今年＋去年的「YYY門診腸篩／YYY門診胃篩」，回傳每一列（依標題名稱找欄位）
// POST /api/clinic           Body: { updates:[{ sheet, rowNum, idno, fields:{ status?:'V'|'', sendDate?:'YYYY-MM-DD'|'' } }] }
//   - 寫入前逐列核對身分證，任何一列對不上 → 整批不寫（409），避免有人插列／排序後寫錯人
//   - status：腸篩寫「檢體狀態」，胃篩寫「檢體狀態1」＋「檢體狀態2」（與腸胃 GAS 送管頁相同）
//   - sendDate：以 USER_ENTERED 寫 YYYY/MM/DD，試算表存成日期（與 GAS 寫 Date 物件一致）
//   - 只碰上述欄位，不動 M 欄以後的月份／進貨／費用欄
//   - v0.3.87：要寫的送管日格已經有「不同」日期（別人剛填過）→ 整批不寫（409），與 GAS 送管頁相同

import { getSheetId, getAccessToken, sheetsAPI, listTabs, json } from './_sheets.js';
import { TX_TAB, EXTRA_NOTE } from './clinic-extra.js';

// v6.6.4 每個個案按過幾次「＋1 管」（讀不到庫存交易分頁就當 0，不影響主畫面）
async function readExtras(sheetId, token){
  try{
    const got = await sheetsAPI(`/${sheetId}/values/${encodeURIComponent(`'${TX_TAB}'!A2:J`)}`, 'GET', null, token);
    const out = {};
    for (const r of (got.values || [])){
      if (String(r[9] || '').trim() !== EXTRA_NOTE) continue;
      const k = String(r[6] || '').trim() + '#' + (+r[7]);
      out[k] = (out[k] || 0) + 1;
    }
    return out;
  }catch(e){ return {}; }
}

const TAB_RE = /^(\d{3})門診(腸|胃)篩$/;
const A1 = t => `'${t}'`; // 分頁名以數字開頭，A1 範圍必須加單引號

function rocYearNow(){
  const d = new Date(Date.now() + 8 * 3600e3); // 台灣時間
  return d.getUTCFullYear() - 1911;
}

function colLetter(i){ // 0 → A
  let s = ''; i++;
  while (i > 0){ const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); }
  return s;
}

function headerIndex(headers){
  const h = (headers || []).map(x => String(x == null ? '' : x).trim());
  const f = name => h.indexOf(name);
  const idx = {
    name: f('姓名'), idno: f('身分證字號'), tel1: f('手機1'), tel2: f('手機2'),
    sample: f('檢體狀態'), sample1: f('檢體狀態1'), sample2: f('檢體狀態2'),
    report: f('報告狀態'), dispatch: f('發管日'), send: f('送管日'),
    cancel: f('取消追蹤'), number: f('編號'), birth: f('出生日期'),
  };
  if (idx.name < 0 && h.length) idx.name = 0; // 114 年舊表 A1 沒寫「姓名」
  return idx;
}

function serialToIso(v){
  if (typeof v !== 'number' || !isFinite(v) || v < 1) return '';
  const d = new Date(Date.UTC(1899, 11, 30) + Math.round(v * 86400e3));
  return d.toISOString().slice(0, 10);
}

// 試算表日期 → YYYY-MM-DD；文字 M/D 用表的年度補年（早於發管日就跨到隔年）
function toIso(raw, fmt, baseYear, notBefore){
  const s = serialToIso(raw);
  if (s) return s;
  const t = String(fmt == null ? '' : fmt).trim();
  let m = t.match(/^(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})$/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = t.match(/^(\d{2,3})[\/\-.](\d{1,2})[\/\-.](\d{1,2})$/); // 民國 115/12/18
  if (m) return `${+m[1] + 1911}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = t.match(/^(\d{1,2})[\/\-.](\d{1,2})$/);
  if (m){
    let iso = `${baseYear}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
    if (notBefore && iso < notBefore) iso = `${baseYear + 1}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
    return iso;
  }
  return '';
}

async function clinicTabs(sheetId, token){
  const y = rocYearNow();
  const want = new Set([y, y - 1]);
  return (await listTabs(sheetId, token)).filter(t => {
    const m = t.match(TAB_RE);
    return m && want.has(+m[1]);
  });
}

export async function onRequestGet({ env }){
  try{
    const sheetId = getSheetId(env);
    const token = await getAccessToken(env);
    const tabs = await clinicTabs(sheetId, token);
    if (!tabs.length) return json({ok:true, rocYear: rocYearNow(), sheets:[], cases:[]});
    const q = tabs.map(t => 'ranges=' + encodeURIComponent(`${A1(t)}!A1:Z`)).join('&');
    const [fmt, raw, extras] = await Promise.all([
      sheetsAPI(`/${sheetId}/values:batchGet?${q}`, 'GET', null, token),
      sheetsAPI(`/${sheetId}/values:batchGet?${q}&valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER`, 'GET', null, token),
      readExtras(sheetId, token),
    ]);
    const cases = [];
    tabs.forEach((sheet, ti) => {
      const [, roc, kindCh] = sheet.match(TAB_RE);
      const type = kindCh === '腸' ? 'fobt' : 'gastric';
      const baseYear = +roc + 1911;
      const F = (fmt.valueRanges[ti] || {}).values || [];
      const R = (raw.valueRanges[ti] || {}).values || [];
      const idx = headerIndex(F[0]);
      const g = (row, i) => (i >= 0 && row && row[i] != null) ? String(row[i]).trim() : '';
      for (let r = 1; r < F.length; r++){
        const fr = F[r] || [], rr = R[r] || [];
        const name = g(fr, idx.name), idno = g(fr, idx.idno);
        if (!name && !idno) continue;
        const dispatch = toIso(rr[idx.dispatch], fr[idx.dispatch], baseYear, '');
        const sendDate = toIso(rr[idx.send], fr[idx.send], baseYear, dispatch);
        const status = type === 'gastric'
          ? ((g(fr, idx.sample1) || g(fr, idx.sample2)) ? 'V' : '')
          : (g(fr, idx.sample) ? 'V' : '');
        cases.push({
          key: sheet + '#' + (r + 1), sheet, type, rowNum: r + 1,
          name, idno, tel1: g(fr, idx.tel1), tel2: g(fr, idx.tel2), birth: g(fr, idx.birth),
          dispatch, dispatchText: g(fr, idx.dispatch), sendDate, sendText: g(fr, idx.send),
          status, report: g(fr, idx.report), cancel: !!g(fr, idx.cancel), number: g(fr, idx.number),
          extra: extras[sheet + '#' + (r + 1)] || 0,
        });
      }
    });
    return json({ok:true, rocYear: rocYearNow(), sheets: tabs, cases});
  }catch(e){
    return json({ok:false, error:e.message||String(e)}, 500);
  }
}

export async function onRequestPost({ request, env }){
  try{
    const { updates } = await request.json();
    if (!Array.isArray(updates) || !updates.length) return json({ok:false, error:'updates 必須是非空陣列'}, 400);
    if (updates.length > 500) return json({ok:false, error:'一次最多 500 筆'}, 400);
    for (const u of updates){
      if (!TAB_RE.test(String(u.sheet || ''))) return json({ok:false, error:'不是門診分頁：'+u.sheet}, 400);
      if (!Number.isInteger(u.rowNum) || u.rowNum < 2) return json({ok:false, error:'rowNum 錯誤'}, 400);
      if (!u.idno) return json({ok:false, error:'缺少身分證字號（核對用）'}, 400);
      const f = u.fields || {};
      if ('status' in f && !['V', ''].includes(f.status)) return json({ok:false, error:'status 只能是 V 或空白'}, 400);
      if ('sendDate' in f && f.sendDate !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(f.sendDate)) return json({ok:false, error:'sendDate 格式須為 YYYY-MM-DD'}, 400);
      // v6.6.7 更正姓名：不可空白、不可是公式開頭、最長 30 字
      if ('name' in f && (typeof f.name !== 'string' || !f.name.trim() || f.name.trim().length > 30 || /^[=+\-@]/.test(f.name.trim()))) return json({ok:false, error:'姓名不可空白，且不能以 = + - @ 開頭'}, 400);
    }
    const sheetId = getSheetId(env);
    const token = await getAccessToken(env);
    const sheets = [...new Set(updates.map(u => u.sheet))];
    const q = sheets.map(t => 'ranges=' + encodeURIComponent(`${A1(t)}!A1:Z`)).join('&');
    const got = await sheetsAPI(`/${sheetId}/values:batchGet?${q}&valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER`, 'GET', null, token);
    const info = new Map();
    sheets.forEach((s, i) => {
      const rows = (got.valueRanges[i] || {}).values || [];
      info.set(s, { rows, idx: headerIndex(rows[0]), gastric: s.includes('胃'), baseYear: +s.slice(0, 3) + 1911 });
    });

    const data = [], bad = [], taken = [];
    for (const u of updates){
      const { rows, idx, gastric, baseYear } = info.get(u.sheet);
      if (idx.idno < 0 || idx.send < 0) return json({ok:false, error:`「${u.sheet}」找不到身分證字號或送管日欄`}, 400);
      const row = rows[u.rowNum - 1] || [];
      const cur = String(row[idx.idno] == null ? '' : row[idx.idno]).trim().toUpperCase();
      if (cur !== String(u.idno).trim().toUpperCase()){ bad.push(`${u.sheet} 第 ${u.rowNum} 列`); continue; }
      const put = (col, v) => data.push({ range: `${A1(u.sheet)}!${colLetter(col)}${u.rowNum}`, values: [[v]] });
      const f = u.fields || {};
      if ('status' in f){
        const cols = gastric ? [idx.sample1, idx.sample2] : [idx.sample];
        if (cols.some(c => c < 0)) return json({ok:false, error:`「${u.sheet}」找不到檢體狀態欄`}, 400);
        cols.forEach(c => put(c, f.status));
      }
      if ('name' in f){
        if (idx.name < 0) return json({ok:false, error:`「${u.sheet}」找不到姓名欄`}, 400);
        put(idx.name, f.name.trim());
      }
      if ('sendDate' in f){
        const curSend = toIso(row[idx.send], row[idx.send], baseYear, '') || String(row[idx.send] == null ? '' : row[idx.send]).trim();
        if (f.sendDate && curSend && curSend !== f.sendDate){ taken.push(`${u.sheet} 第 ${u.rowNum} 列（表上已是 ${curSend}）`); continue; }
        put(idx.send, f.sendDate ? f.sendDate.replace(/-/g, '/') : '');
      }
    }
    if (bad.length){
      return json({ok:false, error:'mismatch', message:
        `這次整批都沒有寫入：${bad.length} 列的身分證和畫面上不一致（${bad.slice(0, 5).join('、')}${bad.length > 5 ? '…' : ''}）。可能有人剛插列或排序，請重新整理後再操作。`}, 409);
    }
    if (taken.length){
      return json({ok:false, error:'taken', message:
        `這次整批都沒有寫入：${taken.length} 列已經有不同的送管日（${taken.slice(0, 5).join('、')}${taken.length > 5 ? '…' : ''}）。可能同事剛處理過，請重新讀取後再確認。`}, 409);
    }
    if (data.length){
      await sheetsAPI(`/${sheetId}/values:batchUpdate`, 'POST', {valueInputOption:'USER_ENTERED', data}, token);
    }
    return json({ok:true, updated:data.length});
  }catch(e){
    return json({ok:false, error:e.message||String(e)}, 500);
  }
}
