import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Core = require("../assets/core.js");
const Questions = require("../assets/questions.js");

test("questions.js: 10 questions, 4 unique options each, valid correct index", () => {
  assert.equal(Questions.length, 10);
  const seenTexts = new Set();
  for (const [i, q] of Questions.entries()) {
    assert.equal(q.id, i + 1, `question ${i + 1} id`);
    assert.ok(q.text.length > 10, `question ${i + 1} text`);
    assert.equal(q.options.length, 4, `question ${i + 1} option count`);
    assert.equal(new Set(q.options).size, 4, `question ${i + 1} options must be unique`);
    assert.ok(Number.isInteger(q.correct) && q.correct >= 0 && q.correct <= 3, `question ${i + 1} correct index`);
    assert.ok(!q.text.includes("✅") && q.options.every((o) => !o.includes("✅")), "check mark stripped");
    seenTexts.add(q.text);
  }
  assert.equal(seenTexts.size, 10);
});

test("questions.js: answer key matches the markdown source", async () => {
  const { readFileSync } = await import("node:fs");
  const { parseQuestions, SOURCE_MD } = await import("../tools/build-questions.mjs");
  const parsed = parseQuestions(readFileSync(SOURCE_MD, "utf8"));
  assert.deepEqual(Questions, parsed);
  assert.deepEqual(
    Questions.map((q) => q.correct),
    [1, 3, 0, 2, 1, 3, 0, 2, 1, 3]
  );
  // spot-check known answers
  assert.match(Questions[0].options[1], /هزینه انتقال فایل‌ها/);
  assert.equal(Questions[1].options[3], "۶۲ میلیون تن");
  assert.equal(Questions[2].options[0], "۶ درصد");
  assert.equal(Questions[7].options[2], "۵۷ وات");
});

test("normalizeDigits: Persian and Arabic digits → Latin", () => {
  assert.equal(Core.normalizeDigits("۴۰۱۲۳۴۵۶"), "40123456");
  assert.equal(Core.normalizeDigits("٠١٢٣٤٥٦٧٨٩"), "0123456789");
  assert.equal(Core.normalizeDigits("abc123"), "abc123");
  assert.equal(Core.normalizeDigits(null), "");
});

test("toPersianDigits: formats scores for display", () => {
  assert.equal(Core.toPersianDigits("7 از 10"), "۷ از ۱۰");
  assert.equal(Core.toPersianDigits(0), "۰");
  assert.equal(Core.toPersianDigits(10), "۱۰");
});

test("normalizeCode: canonical student code", () => {
  assert.equal(Core.normalizeCode("  ۴۰۱۲-۳۴۵  "), "4012345");
  assert.equal(Core.normalizeCode("ST-2024_01"), "st202401");
  assert.equal(Core.normalizeCode("AbC123"), "abc123");
});

test("validateStudent: accepts a valid Persian student", () => {
  const res = Core.validateStudent({ code: "۴۰۱۲۳۴۵۶", firstName: " محمدحسین ", lastName: "ایرانی" });
  assert.equal(res.ok, true);
  assert.deepEqual(res.value, { code: "40123456", firstName: "محمدحسین", lastName: "ایرانی" });
  assert.deepEqual(res.errors, {});
  // ZWNJ and spaces inside names are allowed
  const res2 = Core.validateStudent({ code: "st-01", firstName: "امیر حسین", lastName: "علی‌زاده" });
  assert.equal(res2.ok, true, JSON.stringify(res2.errors));
});

test("validateStudent: rejects bad input with field-specific messages", () => {
  const empty = Core.validateStudent({ code: "", firstName: "", lastName: "" });
  assert.equal(empty.ok, false);
  assert.ok(empty.errors.code && empty.errors.firstName && empty.errors.lastName);

  const shortCode = Core.validateStudent({ code: "12", firstName: "علی", lastName: "رضایی" });
  assert.equal(shortCode.ok, false);
  assert.ok(shortCode.errors.code);
  assert.equal(shortCode.errors.firstName, undefined);

  const badCode = Core.validateStudent({ code: "۱۲۳۴۵۶۷۸۹۰۱۲۳۴۵۶۷۸۹۰۱۲۳", firstName: "علی", lastName: "رضایی" });
  assert.equal(badCode.ok, false);
  assert.ok(badCode.errors.code);

  const symbolCode = Core.validateStudent({ code: "<script>", firstName: "علی", lastName: "رضایی" });
  assert.equal(symbolCode.ok, false);
  assert.ok(symbolCode.errors.code);

  const digitName = Core.validateStudent({ code: "40123456", firstName: "علی123", lastName: "رضایی" });
  assert.equal(digitName.ok, false);
  assert.ok(digitName.errors.firstName);

  const oneCharName = Core.validateStudent({ code: "40123456", firstName: "ع", lastName: "رضایی" });
  assert.equal(oneCharName.ok, false);
  assert.ok(oneCharName.errors.firstName);

  const longName = Core.validateStudent({ code: "40123456", firstName: "ا".repeat(41), lastName: "رضایی" });
  assert.equal(longName.ok, false);
  assert.ok(longName.errors.firstName);
});

test("buildOptionOrders: deterministic per code, 10 questions, valid permutations", () => {
  const a1 = Core.buildOptionOrders("40123456", 10);
  const a2 = Core.buildOptionOrders("۴۰۱۲۳۴۵۶", 10); // same code with Persian digits
  assert.deepEqual(a1, a2, "same code (normalized) → same order");
  assert.equal(a1.length, 10);
  for (const perm of a1) {
    assert.deepEqual([...perm].sort(), [0, 1, 2, 3], "must be a permutation");
    assert.notDeepEqual(perm, [0, 1, 2, 3], "must differ from source order");
  }
});

test("buildOptionOrders: different students get different orders", () => {
  const codes = Array.from({ length: 40 }, (_, i) => "40123" + String(100 + i));
  const signatures = codes.map((c) => JSON.stringify(Core.buildOptionOrders(c, 10)));
  // With 40 students, the chance two share the exact same 10-question layout is negligible.
  assert.equal(new Set(signatures).size, codes.length);
  // And the first question's layout is not identical for everyone.
  const firstQ = new Set(codes.map((c) => Core.buildOptionOrders(c, 10)[0].join("")));
  assert.ok(firstQ.size >= 8, `first-question layout variety too low: ${firstQ.size}`);
});

test("buildOptionOrders: correct answer position is spread across positions", () => {
  const counts = [0, 0, 0, 0];
  for (let i = 0; i < 400; i++) {
    const code = "s" + String(100000 + i);
    const orders = Core.buildOptionOrders(code, 10);
    orders.forEach((perm, qi) => {
      const displayPos = perm.indexOf(Questions[qi].correct);
      counts[displayPos]++;
    });
  }
  const total = counts.reduce((a, b) => a + b, 0);
  for (const c of counts) {
    const ratio = c / total;
    assert.ok(ratio > 0.2 && ratio < 0.3, `position distribution skewed: ${counts.join(",")}`);
  }
});

test("scoreAnswers: all correct → 10/10, none correct → 0/10, partial works", () => {
  const key = Questions.map((q) => q.correct);
  assert.deepEqual(Core.scoreAnswers(Questions, key), {
    score: 10,
    total: 10,
    detail: key.map((k, i) => ({ q: i + 1, chosen: k, correct: true }))
  });
  const wrong = key.map((k) => (k + 1) % 4);
  assert.equal(Core.scoreAnswers(Questions, wrong).score, 0);
  const five = key.map((k, i) => (i < 5 ? k : (k + 1) % 4));
  const res = Core.scoreAnswers(Questions, five);
  assert.equal(res.score, 5);
  assert.equal(res.total, 10);
  // unanswered questions count as wrong, never crash
  assert.equal(Core.scoreAnswers(Questions, [null, undefined]).score, 0);
  assert.equal(Core.scoreAnswers(Questions, []).score, 0);
});

test("buildSubmission: maps answers and metadata to the server payload", () => {
  const student = { code: "۴۰۱۲-۳۴", firstName: " علی ", lastName: "رضایی" };
  const answers = Questions.map((q) => q.correct);
  answers[0] = (answers[0] + 1) % 4; // make Q1 wrong → 9/10
  const payload = Core.buildSubmission({
    token: "tok",
    quizId: "laptop-repair-basics",
    submissionId: "s-test-1",
    student,
    answers,
    orders: Core.buildOptionOrders(student.code, 10),
    startedAt: 1_700_000_000_000,
    finishedAt: 1_700_000_060_000
  });
  assert.equal(payload.token, "tok");
  assert.equal(payload.code, "401234");
  assert.equal(payload.firstName, "علی");
  assert.equal(payload.lastName, "رضایی");
  assert.equal(payload.submissionId, "s-test-1");
  assert.equal(payload.answers.length, 10);
  assert.deepEqual(payload.answers[0], { q: 1, chosen: (Questions[0].correct + 1) % 4 });
  assert.deepEqual(payload.answers[9], { q: 10, chosen: Questions[9].correct });
  assert.equal(payload.durationSec, 60);
  assert.equal(payload.orders.length, 10);
  assert.equal(Core.scoreAnswers(Questions, payload.answers.map((a) => a.chosen)).score, 9);
});

test("buildSubmission: null answers stay null and a submissionId is auto-created", () => {
  const p = Core.buildSubmission({
    student: { code: "abc123", firstName: "علی", lastName: "رضایی" },
    answers: [null, null, null, null, null, null, null, null, null, null]
  });
  assert.equal(p.answers.every((a) => a.chosen === null), true);
  assert.match(p.submissionId, /^s-/);
});

test("makeSubmissionId: unique-ish and prefixed", () => {
  const ids = new Set(Array.from({ length: 200 }, () => Core.makeSubmissionId()));
  assert.equal(ids.size, 200);
  for (const id of ids) assert.match(id, /^s-[0-9a-z]+-[0-9a-z]+$/);
});
