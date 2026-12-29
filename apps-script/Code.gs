/*
 * Google Apps Script backend for «آزمون مبانی تعمیرات لپ‌تاپ».
 *
 * Setup (see README.md for the full Persian walkthrough):
 *   1. Create a Google Sheet, open Extensions → Apps Script, paste this file (Code.gs)
 *      and appsscript.json.
 *   2. Set SHARED_TOKEN below to a long random string.
 *   3. Deploy → New deployment → Web app → Execute as: Me → Who has access: Anyone.
 *   4. Copy the /exec URL + the token into assets/config.js.
 *
 * Protocol
 *   POST { token, quizId, submissionId, code, firstName, lastName,
 *          answers:[{q, chosen}], startedAt, finishedAt, durationSec }
 *     → { ok:true, duplicate:false, score, total }
 *     → { ok:true, duplicate:true, alreadyRecorded:true }            (code already used by another attempt)
 *     → { ok:true, duplicate:true, alreadyRecorded:true, score }     (idempotent retry of the same submission)
 *     → { ok:false, error:"..." }
 *   POST { action:"results", token }  → { ok:true, count, rows:[...] }
 *   GET  ?action=ping                 → { ok:true }
 *   GET  ?action=results&token=...    → { ok:true, count, rows:[...] }
 */

var SETTINGS = {
  // Leave empty to use the spreadsheet this script is bound to (Extensions → Apps Script from the Sheet).
  SPREADSHEET_ID: "",
  SHEET_NAME: "Results",
  // Must match SHEETS_TOKEN in assets/config.js. Change this before deploying!
  SHARED_TOKEN: "CHANGE-ME-TO-A-LONG-RANDOM-STRING",
  RESULTS_TOKEN: "",
  QUIZ_ID: "laptop-repair-basics",
  QUESTION_COUNT: 10,
  // Correct option index (0 = الف, 1 = ب, 2 = ج, 3 = د) for questions 1..10, in the ORIGINAL order.
  ANSWER_KEY: [1, 3, 0, 2, 1, 3, 0, 2, 1, 3],
  LOCK_TIMEOUT_MS: 15000
};

var HEADERS = [
  "زمان ثبت",
  "کد دانشجویی",
  "نام",
  "نام خانوادگی",
  "نمره",
  "از",
  "درصد",
  "مدت پاسخ‌دهی (ثانیه)",
  "شناسه ارسال",
  "گزینه‌های انتخابی (به ترتیب سؤال)",
  "زمان شروع (کلاینت)",
  "زمان پایان (کلاینت)"
];

/* ============================ HTTP entry points ============================ */

function doPost(e) {
  var out;
  try {
    var payload = parseBody_(e);
    if (payload && payload.action === "results") {
      out = handleResults_(payload.token);
    } else {
      out = handleSubmit_(payload);
    }
  } catch (err) {
    out = { ok: false, error: "server_error", message: String((err && err.message) || err) };
  }
  return json_(out);
}

function doGet(e) {
  var params = (e && e.parameter) || {};
  var action = params.action || "";
  if (action === "ping") return json_({ ok: true, service: SETTINGS.QUIZ_ID });
  if (action === "results") return json_(handleResults_(params.token));
  return ContentService.createTextOutput("Laptop-repair quiz endpoint is running.");
}

/* ============================ submission ============================ */

function handleSubmit_(payload) {
  if (!payload || typeof payload !== "object") return { ok: false, error: "bad_request" };

  var auth = checkToken_(payload.token);
  if (!auth.ok) return auth;

  if (payload.quizId && String(payload.quizId) !== SETTINGS.QUIZ_ID) {
    return { ok: false, error: "wrong_quiz" };
  }

  var v = validatePayload_(payload);
  if (!v.ok) return { ok: false, error: "invalid_payload", fields: v.fields };

  var score = computeScore_(v.answers);

  var lock = LockService.getScriptLock();
  lock.waitLock(SETTINGS.LOCK_TIMEOUT_MS);
  try {
    var sheet = getSheet_();
    var existing = findExisting_(sheet, v.code);
    if (existing) {
      if (existing.submissionId && existing.submissionId === v.submissionId) {
        // Retry of a submission that was already stored → answer idempotently with its score.
        return {
          ok: true,
          duplicate: true,
          alreadyRecorded: true,
          score: existing.score,
          total: SETTINGS.QUESTION_COUNT
        };
      }
      // A different attempt with the same student code: first submission wins, do not reveal its score.
      return { ok: true, duplicate: true, alreadyRecorded: true };
    }

    sheet.appendRow([
      formatNow_(),
      v.code,
      v.firstName,
      v.lastName,
      score,
      SETTINGS.QUESTION_COUNT,
      Math.round((score / SETTINGS.QUESTION_COUNT) * 100),
      v.durationSec,
      v.submissionId,
      v.answers.join(","),
      v.startedAt,
      v.finishedAt
    ]);

    return {
      ok: true,
      duplicate: false,
      alreadyRecorded: false,
      score: score,
      total: SETTINGS.QUESTION_COUNT
    };
  } finally {
    lock.releaseLock();
  }
}

function handleResults_(token) {
  if (!SETTINGS.RESULTS_TOKEN || String(token || "") !== SETTINGS.RESULTS_TOKEN) {
    return { ok: false, error: "invalid_token" };
  }

  var sheet = getSheet_();
  var values = sheet.getDataRange().getValues();
  var rows = [];
  for (var i = 1; i < values.length; i++) {
    var r = values[i];
    if (String(r[1] == null ? "" : r[1]).trim() === "") continue;
    rows.push({
      submittedAt: String(r[0] == null ? "" : r[0]),
      code: String(r[1]),
      firstName: String(r[2]),
      lastName: String(r[3]),
      score: Number(r[4]),
      total: Number(r[5]) || SETTINGS.QUESTION_COUNT,
      percent: Number(r[6]),
      durationSec: Number(r[7]),
      submissionId: String(r[8] == null ? "" : r[8]),
      chosen: String(r[9] == null ? "" : r[9]),
      startedAt: String(r[10] == null ? "" : r[10]),
      finishedAt: String(r[11] == null ? "" : r[11])
    });
  }
  return { ok: true, count: rows.length, rows: rows };
}

/* ============================ validation ============================ */

function checkToken_(token) {
  var expected = String(SETTINGS.SHARED_TOKEN || "");
  if (!expected || expected.indexOf("CHANGE-ME") === 0) {
    return { ok: false, error: "server_not_configured" };
  }
  if (String(token == null ? "" : token) !== expected) return { ok: false, error: "invalid_token" };
  return { ok: true };
}

function validatePayload_(payload) {
  var fields = {};

  var code = normalizeCode_(payload.code);
  if (!/^[a-z0-9]{3,20}$/.test(code)) fields.code = "invalid";

  var firstName = collapseSpaces_(payload.firstName);
  var lastName = collapseSpaces_(payload.lastName);
  var nameRe = /^[\p{L}\p{M}\u200c '\-\u2019]{2,40}$/u;
  if (!nameRe.test(firstName)) fields.firstName = "invalid";
  if (!nameRe.test(lastName)) fields.lastName = "invalid";

  var submissionId = String(payload.submissionId == null ? "" : payload.submissionId);
  if (!/^[A-Za-z0-9_-]{4,80}$/.test(submissionId)) fields.submissionId = "invalid";

  var answers = [];
  var rawAnswers = payload.answers;
  if (!Array.isArray(rawAnswers) || rawAnswers.length !== SETTINGS.QUESTION_COUNT) {
    fields.answers = "invalid_length";
  } else {
    for (var i = 0; i < SETTINGS.QUESTION_COUNT; i++) {
      var item = rawAnswers[i];
      if (!item || typeof item !== "object" || Number(item.q) !== i + 1) {
        fields.answers = "invalid_item_" + (i + 1);
        break;
      }
      var chosen = item.chosen;
      if (chosen === null || chosen === undefined) {
        answers.push(null);
      } else if (typeof chosen === "number" && chosen >= 0 && chosen <= 3 && Math.floor(chosen) === chosen) {
        answers.push(chosen);
      } else {
        fields.answers = "invalid_choice_" + (i + 1);
        break;
      }
    }
  }

  var durationSec = Number(payload.durationSec);
  if (!isFinite(durationSec) || durationSec < 0) durationSec = 0;
  durationSec = Math.min(Math.round(durationSec), 86400);

  var startedAt = safeStamp_(payload.startedAt);
  var finishedAt = safeStamp_(payload.finishedAt);

  var ok = Object.keys(fields).length === 0;
  return {
    ok: ok,
    fields: fields,
    code: code,
    firstName: firstName,
    lastName: lastName,
    submissionId: submissionId,
    answers: answers,
    durationSec: durationSec,
    startedAt: startedAt,
    finishedAt: finishedAt
  };
}

function safeStamp_(value) {
  var s = String(value == null ? "" : value).trim();
  if (!/^[0-9T:\-\.Z+]{0,40}$/.test(s)) return "";
  return s;
}

function computeScore_(answers) {
  var score = 0;
  for (var i = 0; i < SETTINGS.QUESTION_COUNT; i++) {
    if (answers[i] !== null && answers[i] === SETTINGS.ANSWER_KEY[i]) score++;
  }
  return score;
}

/* ============================ text helpers ============================ */

function normalizeDigits_(value) {
  return String(value == null ? "" : value)
    .replace(/[۰-۹]/g, function (ch) { return String("۰۱۲۳۴۵۶۷۸۹".indexOf(ch)); })
    .replace(/[٠-٩]/g, function (ch) { return String("٠١٢٣٤٥٦٧٨٩".indexOf(ch)); });
}

function normalizeCode_(code) {
  return normalizeDigits_(code).replace(/[\s\u200c\u200b._\-]/g, "").toLowerCase();
}

function collapseSpaces_(value) {
  return String(value == null ? "" : value)
    .replace(/[\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/* ============================ sheet helpers ============================ */

function getSheet_() {
  var ss = SETTINGS.SPREADSHEET_ID
    ? SpreadsheetApp.openById(SETTINGS.SPREADSHEET_ID)
    : SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error("Spreadsheet not found: set SPREADSHEET_ID in SETTINGS.");

  var sheet = ss.getSheetByName(SETTINGS.SHEET_NAME);
  if (!sheet) sheet = ss.insertSheet(SETTINGS.SHEET_NAME);

  if (sheet.getLastRow() === 0) {
    sheet.appendRow(HEADERS);
    var header = sheet.getRange(1, 1, 1, HEADERS.length);
    header.setFontWeight("bold");
    header.setBackground("#0b1220");
    header.setFontColor("#ffffff");
    sheet.setFrozenRows(1);
  }
  return sheet;
}

/** Returns { row, score, submissionId } for an existing student code, or null. */
function findExisting_(sheet, code) {
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return null;
  var codes = sheet.getRange(2, 2, lastRow - 1, 1).getValues();
  for (var i = 0; i < codes.length; i++) {
    if (normalizeCode_(codes[i][0]) === code) {
      var rowIndex = i + 2; // 1-based sheet row
      var rowValues = sheet.getRange(rowIndex, 1, 1, HEADERS.length).getValues()[0];
      return {
        row: rowIndex,
        score: Number(rowValues[4]),
        submissionId: String(rowValues[8] == null ? "" : rowValues[8])
      };
    }
  }
  return null;
}

/* ============================ misc helpers ============================ */

function parseBody_(e) {
  if (!e) return null;
  var raw = e.postData && e.postData.contents ? e.postData.contents : "";
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (err) {
    return null;
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function formatNow_() {
  var tz = Session.getScriptTimeZone() || "Asia/Tehran";
  return Utilities.formatDate(new Date(), tz, "yyyy-MM-dd HH:mm:ss");
}
