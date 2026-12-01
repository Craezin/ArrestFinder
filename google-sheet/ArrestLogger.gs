/**
 * ArrestFinder → Google Sheet logger.
 *
 * Receives results from the ArrestFinder userscript's ✓ Success / ✗ Failed buttons
 * and appends them to the Arrests tab.
 *
 * Setup (once):
 *   1. In the Google Sheet: Extensions → Apps Script. Replace everything with this file.
 *   2. Change SECRET below to a password of your own. Save.
 *   3. Deploy → New deployment → type "Web app".
 *        Execute as: Me    ·    Who has access: Anyone
 *      Approve the permissions, then copy the Web app URL (ends in /exec).
 *   4. In ArrestFinder: tap ✓ Success or ✗ Failed on any profile (or use the
 *      "📊 Set Google Sheet" menu) and paste the URL, then the SECRET.
 *
 * If you edit this script later: Deploy → Manage deployments → ✏️ → Version: New version,
 * so the same URL keeps working.
 */

const SECRET = 'change-me';      // must match what you enter in ArrestFinder
const SHEET_NAME = 'Arrests';    // tab that rows are added to
const ROW_LENGTH = 21;           // Username … Result, matching the Arrests tab headers

function doPost(e) {
  try {
    const { secret, row } = JSON.parse(e.postData.contents);
    if (SECRET === 'change-me') return reply({ ok: false, error: 'Change SECRET in the Apps Script first' });
    if (secret !== SECRET) return reply({ ok: false, error: 'Wrong secret' });
    if (!Array.isArray(row) || row.length !== ROW_LENGTH) return reply({ ok: false, error: 'Unexpected row format' });

    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_NAME);
    if (!sheet) return reply({ ok: false, error: `No tab named "${SHEET_NAME}"` });

    const lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      sheet.appendRow(row.map(cleanCell));
    } finally {
      lock.releaseLock();
    }
    return reply({ ok: true });
  } catch (err) {
    return reply({ ok: false, error: String(err) });
  }
}

// Keeps text short and stops it being read as a formula.
function cleanCell(value) {
  if (typeof value === 'number') return value;
  const text = String(value ?? '').slice(0, 100);
  return /^[=+\-@]/.test(text) ? `'${text}` : text;
}

function reply(body) {
  return ContentService.createTextOutput(JSON.stringify(body)).setMimeType(ContentService.MimeType.JSON);
}
