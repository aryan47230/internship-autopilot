/**
 * Google Sheets mirror (spec 9). The worker POSTs every application to a small Google Apps Script
 * web app that you deploy once from your own Google account (Settings → Google Sheets). The script
 * creates the spreadsheet on first sync, rewrites the Applications tab each time, and hands back any
 * URLs you typed into its "Manual Add" tab. No Google Cloud project, API key or service account.
 */
export const SHEET_COLUMNS = [
  'App ID', 'Company', 'Role', 'Location', 'Season', 'Apply Link', 'Source', 'Date Posted', 'Status',
  'Resume Version', 'Packet link', 'Approved at', 'Apply Date', 'Days Since Applied', 'First Response',
  'Contacts Found', 'Outreach Sent', 'Next Action', 'Follow-up', 'Interviews', 'Notes',
] as const;

/** "Daily Picks" tab: the n8n workflow's Result columns plus the app's own. */
export const PICKS_COLUMNS = [
  'Day', 'Rank', 'Company', 'Title', 'Location', 'Link', 'Score', 'AI Score', 'Flags', 'Why', 'Skills', 'Missing', 'Improvements', 'Cover Letter', 'Open in app',
] as const;

/** Text that a spreadsheet would run as a formula is stored as plain text instead. */
export function sheetCell(v: unknown): string | number {
  if (v == null) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? v : '';
  if (v instanceof Date) return v.toISOString().slice(0, 16).replace('T', ' ');
  const s = String(v).slice(0, 5000);
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

/** The Apps Script you paste into script.google.com. The secret stops anyone else writing to your sheet. */
export function appsScriptSource(secret: string): string {
  return `// Internship Autopilot → Google Sheets. Paste into a new project at https://script.google.com,
// then Deploy → New deployment → Web app → Execute as: Me, Who has access: Anyone → Deploy.
const SECRET = '${secret.replace(/[^a-f0-9]/gi, '')}';
const SHEET_NAME = 'Internship Autopilot';

function doPost(e) {
  const body = JSON.parse(e.postData.contents);
  if (body.secret !== SECRET) return out({ ok: false, error: 'wrong secret' });
  const props = PropertiesService.getScriptProperties();
  let ss = null;
  const id = props.getProperty('SHEET_ID');
  if (id) { try { ss = SpreadsheetApp.openById(id); } catch (err) { ss = null; } }
  if (!ss) { ss = SpreadsheetApp.create(SHEET_NAME); props.setProperty('SHEET_ID', ss.getId()); }

  let sh = ss.getSheetByName('Applications');
  if (!sh) { sh = ss.getSheets()[0]; sh.setName('Applications'); }
  const rows = [body.header].concat(body.rows);
  sh.clearContents();
  sh.getRange(1, 1, rows.length, body.header.length).setValues(rows);
  sh.setFrozenRows(1);
  sh.getRange(1, 1, 1, body.header.length).setFontWeight('bold');

  let m = ss.getSheetByName('Manual Add');
  if (!m) {
    m = ss.insertSheet('Manual Add');
    m.getRange(1, 1, 1, 3).setValues([['Job URL (paste one per row)', 'Imported at', 'Notes']]);
    m.setFrozenRows(1);
  }
  const manual = [];
  const last = m.getLastRow();
  if (last > 1) {
    const vals = m.getRange(2, 1, last - 1, 2).getValues();
    vals.forEach(function (r, i) {
      if (r[0] && !r[1]) { manual.push(String(r[0]).trim()); m.getRange(i + 2, 2).setValue(new Date()); }
    });
  }
  if (body.picks) {
    let p = ss.getSheetByName('Daily Picks');
    if (!p) p = ss.insertSheet('Daily Picks');
    const prow = [body.picks.header].concat(body.picks.rows);
    p.clearContents();
    p.getRange(1, 1, prow.length, body.picks.header.length).setValues(prow);
    p.setFrozenRows(1);
    p.getRange(1, 1, 1, body.picks.header.length).setFontWeight('bold');
  }
  let emailed = null;
  // Daily picks email: only ever to the Google account that owns this script, once per day.
  if (body.digest && props.getProperty('DIGEST_DAY') !== body.digest.day) {
    MailApp.sendEmail({ to: Session.getEffectiveUser().getEmail(), subject: body.digest.subject, htmlBody: body.digest.html });
    props.setProperty('DIGEST_DAY', body.digest.day);
  }
  if (body.digest) emailed = props.getProperty('DIGEST_DAY');
  return out({ ok: true, url: ss.getUrl(), manual: manual, version: 2, emailed: emailed });
}

function out(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
`;
}
