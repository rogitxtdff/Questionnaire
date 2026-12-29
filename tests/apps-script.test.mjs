import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Questions = require("../assets/questions.js");

const here = dirname(fileURLToPath(import.meta.url));
const CODE_PATH = resolve(here, "..", "apps-script", "Code.gs");

/** In-memory fake of the small slice of SpreadsheetApp that Code.gs uses. */
class FakeSheet {
  constructor(name = "Results") {
    this.name = name;
    this.rows = [];
    this.frozen = 0;
  }
  getName() { return this.name; }
  appendRow(row) { this.rows.push(row.slice()); return this; }
  getLastRow() { return this.rows.length; }
  setFrozenRows(n) { this.frozen = n; }
  getDataRange() {
    const rows = this.rows.map((r) => r.slice());
    return { getValues: () => rows };
  }
  getRange(row, col, numRows = 1, numCols = 1) {
    const sheet = this;
    return {
      getValues() {
        const out = [];
        for (let r = 0; r < numRows; r++) {
          const src = sheet.rows[row - 1 + r] || [];
          const line = [];
          for (let c = 0; c < numCols; c++) line.push(src[col - 1 + c]);
          out.push(line);
        }
        return out;
      },
      setFontWeight() { return this; },
      setBackground() { return this; },
      setFontColor() { return this; }
    };
  }
}

class FakeSpreadsheet {
  constructor() { this.sheets = {}; }
  getSheetByName(name) { return this.sheets[name] || null; }
  insertSheet(name) { return (this.sheets[name] = new FakeSheet(name)); }
}

/** Load Code.gs into a VM context with mocked Google Apps Script globals. */
function loadBackend(overrides = {}) {
  const source = readFileSync(CODE_PATH, "utf8");
  const ss = new FakeSpreadsheet();
  let locked = false;

  const context = {
    console,
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ss,
      openById: (id) => { if (id === "missing") throw new Error("not found"); return ss; }
    },
    LockService: {
      getScriptLock: () => ({
        waitLock() { locked = true; },
        releaseLock() { locked = false; }
      })
    },
    ContentService: {
      MimeType: { JSON: "application/json" },
      createTextOutput(text) {
        return {
          text,
          mimeType: "text/plain",
          setMimeType(m) { this.mimeType = m; return this; }
        };
      }
    },
    Utilities: {
      formatDate(date, tz, fmt) {
        const p = (n) => String(n).padStart(2, "0");
        return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`;
      }
    },
    Session: { getScriptTimeZone: () => "Asia/Tehran" }
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  context.SETTINGS.SHARED_TOKEN = overrides.token || "test-token-123";
  return { context, ss, isLocked: () => locked };
}

function post(backend, payload) {
  const res = backend.context.doPost({ postData: { contents: JSON.stringify(payload) } });
  assert.equal(res.mimeType, "application/json");
  return JSON.parse(res.text);
}

function validPayload(overrides = {}) {
  const answers = Questions.map((q) => ({ q: q.id, chosen: q.correct }));
  return {
    token: "test-token-123",
    quizId: "laptop-repair-basics",
    submissionId: "s-abc-0001",
    code: "40123456",
    firstName: "محمدحسین",
    lastName: "ایرانی",
    answers,
    startedAt: "2026-12-29T08:00:00.000Z",
    finishedAt: "2026-12-29T08:04:00.000Z",
    durationSec: 240,
    ...overrides
  };
}

test("valid submission: creates sheet + headers, appends row, returns server-computed score 10/10", () => {
  const b = loadBackend();
  const res = post(b, validPayload());
  assert.deepEqual(res, { ok: true, duplicate: false, alreadyRecorded: false, score: 10, total: 10 });

  const sheet = b.ss.getSheetByName("Results");
  assert.ok(sheet, "sheet created");
  assert.equal(sheet.rows.length, 2, "header + 1 data row");
  assert.equal(sheet.rows[0][0], "زمان ثبت");
  assert.equal(sheet.rows[0][1], "کد دانشجویی");
  assert.equal(sheet.frozen, 1);
  const row = sheet.rows[1];
  assert.equal(row[1], "40123456");
  assert.equal(row[2], "محمدحسین");
  assert.equal(row[3], "ایرانی");
  assert.equal(row[4], 10);
  assert.equal(row[5], 10);
  assert.equal(row[6], 100);
  assert.equal(row[7], 240);
  assert.equal(row[8], "s-abc-0001");
  assert.equal(row[9], "1,3,0,2,1,3,0,2,1,3");
  assert.match(String(row[0]), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.equal(b.isLocked(), false, "lock released");
});

test("score is computed server-side from the answer key (not trusted from the client)", () => {
  const b = loadBackend();
  const answers = Questions.map((q, i) => ({ q: q.id, chosen: i < 7 ? q.correct : (q.correct + 1) % 4 }));
  const res = post(b, validPayload({ answers, score: 10 })); // client claims 10, server should say 7
  assert.equal(res.ok, true);
  assert.equal(res.score, 7);
  assert.equal(b.ss.getSheetByName("Results").rows[1][4], 7);
  assert.equal(b.ss.getSheetByName("Results").rows[1][6], 70);
});

test("all wrong → 0, unanswered (null) counts as wrong", () => {
  const b = loadBackend();
  const answers = Questions.map((q) => ({ q: q.id, chosen: (q.correct + 1) % 4 }));
  answers[3].chosen = null;
  const res = post(b, validPayload({ answers, code: "st0001", submissionId: "s-1-aaa" }));
  assert.equal(res.score, 0);
});

test("duplicate student code with a new submissionId: no second row, score is NOT revealed", () => {
  const b = loadBackend();
  assert.equal(post(b, validPayload()).score, 10);
  const again = post(b, validPayload({ submissionId: "s-abc-0002", answers: Questions.map((q) => ({ q: q.id, chosen: (q.correct + 1) % 4 })) }));
  assert.equal(again.ok, true);
  assert.equal(again.duplicate, true);
  assert.equal(again.alreadyRecorded, true);
  assert.equal("score" in again, false, "must not reveal the existing score to a different attempt");
  assert.equal(b.ss.getSheetByName("Results").rows.length, 2, "still header + 1 row");
});

test("idempotent retry (same submissionId): returns stored score, no duplicate row", () => {
  const b = loadBackend();
  post(b, validPayload({ code: "ST-99", submissionId: "s-retry-1" }));
  const retry = post(b, validPayload({ code: "st99", submissionId: "s-retry-1" }));
  assert.equal(retry.ok, true);
  assert.equal(retry.duplicate, true);
  assert.equal(retry.score, 10);
  assert.equal(b.ss.getSheetByName("Results").rows.length, 2);
});

test("student code is normalized (Persian digits, dashes, case) for dedupe and storage", () => {
  const b = loadBackend();
  post(b, validPayload({ code: "۴۰۱۲-۳۴۵۶" }));
  const row = b.ss.getSheetByName("Results").rows[1];
  assert.equal(row[1], "40123456");
  const dup = post(b, validPayload({ code: "40123456", submissionId: "s-abc-9999" }));
  assert.equal(dup.alreadyRecorded, true);
  assert.equal(b.ss.getSheetByName("Results").rows.length, 2);
});

test("invalid token / unconfigured token are rejected", () => {
  const b = loadBackend();
  assert.deepEqual(post(b, validPayload({ token: "wrong" })), { ok: false, error: "invalid_token" });
  assert.equal(b.ss.getSheetByName("Results"), null, "nothing written");

  b.context.SETTINGS.SHARED_TOKEN = "CHANGE-ME-TO-A-LONG-RANDOM-STRING";
  assert.deepEqual(post(b, validPayload({ token: "CHANGE-ME-TO-A-LONG-RANDOM-STRING" })), { ok: false, error: "server_not_configured" });
});

test("malformed payloads are rejected with invalid_payload and nothing is stored", () => {
  const b = loadBackend();
  const cases = [
    validPayload({ answers: validPayload().answers.slice(0, 9) }),         // 9 answers
    validPayload({ answers: validPayload().answers.map((a, i) => (i === 2 ? { q: 3, chosen: 4 } : a)) }), // chosen out of range
    validPayload({ answers: validPayload().answers.map((a, i) => (i === 0 ? { q: 2, chosen: 0 } : a)) }), // wrong q numbering
    validPayload({ code: "ab" }),                                          // too short
    validPayload({ firstName: "A1" }),                                     // digit in name
    validPayload({ lastName: "" }),
    validPayload({ submissionId: "x" }),
    validPayload({ quizId: "some-other-quiz" })
  ];
  for (const p of cases) {
    const res = post(b, p);
    assert.equal(res.ok, false, JSON.stringify(p).slice(0, 80));
    assert.ok(["invalid_payload", "wrong_quiz"].includes(res.error));
  }
  assert.equal(b.ss.getSheetByName("Results"), null);
  // garbage body
  const bad = b.context.doPost({ postData: { contents: "{not json" } });
  assert.equal(JSON.parse(bad.text).ok, false);
});

test("results action: POST and GET with token return rows; wrong token rejected", () => {
  const b = loadBackend();
  assert.deepEqual(post(b, { action: "results", token: "test-token-123" }), { ok: false, error: "invalid_token" });
  b.context.SETTINGS.RESULTS_TOKEN = "private-results-token";
  post(b, validPayload());
  post(b, validPayload({ code: "st0002", firstName: "احمدرضا", lastName: "صفری", submissionId: "s-2-bbb", answers: Questions.map((q) => ({ q: q.id, chosen: (q.correct + 1) % 4 })) }));

  const viaPost = post(b, { action: "results", token: "private-results-token" });
  assert.equal(viaPost.ok, true);
  assert.equal(viaPost.count, 2);
  assert.equal(viaPost.rows[0].code, "40123456");
  assert.equal(viaPost.rows[0].score, 10);
  assert.equal(viaPost.rows[0].firstName, "محمدحسین");
  assert.equal(viaPost.rows[1].code, "st0002");
  assert.equal(viaPost.rows[1].score, 0);
  assert.equal(viaPost.rows[1].percent, 0);
  assert.equal(viaPost.rows[1].durationSec, 240);

  const viaGet = JSON.parse(b.context.doGet({ parameter: { action: "results", token: "private-results-token" } }).text);
  assert.equal(viaGet.count, 2);
  assert.deepEqual(viaGet.rows[1], viaPost.rows[1]);

  assert.deepEqual(post(b, { action: "results", token: "nope" }), { ok: false, error: "invalid_token" });
  assert.deepEqual(JSON.parse(b.context.doGet({ parameter: { action: "results", token: "nope" } }).text), { ok: false, error: "invalid_token" });
});

test("ping and plain GET", () => {
  const b = loadBackend();
  const ping = JSON.parse(b.context.doGet({ parameter: { action: "ping" } }).text);
  assert.equal(ping.ok, true);
  const plain = b.context.doGet({ parameter: {} });
  assert.match(plain.text, /endpoint is running/);
  assert.equal(plain.mimeType, "text/plain");
});

test("answer key in Code.gs matches questions.js", () => {
  const b = loadBackend();
  assert.deepEqual(Array.from(b.context.SETTINGS.ANSWER_KEY), Questions.map((q) => q.correct));
  assert.equal(b.context.SETTINGS.QUESTION_COUNT, Questions.length);
});
