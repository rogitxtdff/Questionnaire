/*
 * QuizCore — pure logic for the laptop-repair quiz (no DOM, no network).
 * Works both in the browser (window.QuizCore) and in Node (module.exports).
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.QuizCore = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var PERSIAN_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
  var ARABIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";
  var OPTION_LETTERS = ["الف", "ب", "ج", "د"];
  var DEFAULT_SALT = "laptop-repair-basics";

  /* ---------- text / digit helpers ---------- */

  function normalizeDigits(value) {
    return String(value == null ? "" : value).replace(/[۰-۹٠-٩]/g, function (ch) {
      var p = PERSIAN_DIGITS.indexOf(ch);
      if (p >= 0) return String(p);
      return String(ARABIC_DIGITS.indexOf(ch));
    });
  }

  function toPersianDigits(value) {
    return String(value == null ? "" : value).replace(/[0-9]/g, function (d) {
      return PERSIAN_DIGITS[Number(d)];
    });
  }

  /** Remove bidi controls / zero-width chars, collapse spaces, trim. */
  function collapseSpaces(value) {
    return String(value == null ? "" : value)
      .replace(/[\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  /** Canonical student code: Persian digits → Latin, separators removed, lower-case. */
  function normalizeCode(code) {
    return normalizeDigits(code)
      .replace(/[\s\u200c\u200b._\-]/g, "")
      .toLowerCase();
  }

  /* ---------- validation ---------- */

  var CODE_RE = /^[a-z0-9]{3,20}$/;
  var NAME_RE = /^[\p{L}\p{M}\u200c '\-\u2019]{2,40}$/u;

  /**
   * Validate the student identity form.
   * Returns { ok, value: {code, firstName, lastName}, errors: {field: message} }.
   */
  function validateStudent(input) {
    input = input || {};
    var code = normalizeCode(input.code);
    var firstName = collapseSpaces(input.firstName);
    var lastName = collapseSpaces(input.lastName);
    var errors = {};

    if (!code) errors.code = "کد دانشجویی را وارد کنید.";
    else if (!CODE_RE.test(code)) errors.code = "کد دانشجویی معتبر نیست (۳ تا ۲۰ حرف انگلیسی یا رقم).";

    if (!firstName) errors.firstName = "نام را وارد کنید.";
    else if (!NAME_RE.test(firstName)) errors.firstName = "نام معتبر نیست (۲ تا ۴۰ حرف).";

    if (!lastName) errors.lastName = "نام خانوادگی را وارد کنید.";
    else if (!NAME_RE.test(lastName)) errors.lastName = "نام خانوادگی معتبر نیست (۲ تا ۴۰ حرف).";

    var ok = Object.keys(errors).length === 0;
    return {
      ok: ok,
      value: { code: code, firstName: firstName, lastName: lastName },
      errors: errors
    };
  }

  /* ---------- deterministic per-student option order ---------- */

  function hashString(str) {
    var h = 2166136261 >>> 0;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function seededShuffle(items, rng) {
    var arr = items.slice();
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  }

  function isIdentity(perm) {
    for (var i = 0; i < perm.length; i++) if (perm[i] !== i) return false;
    return true;
  }

  /**
   * Build the display order of the 4 options for every question, deterministic per student code.
   * orders[q][displayPos] = original option index shown at that position (0=الف … 3=د).
   * The displayed order is guaranteed to differ from the source order (never [0,1,2,3]).
   */
  function buildOptionOrders(code, questionCount, salt) {
    var normCode = normalizeCode(code);
    var s = salt || DEFAULT_SALT;
    var orders = [];
    for (var q = 1; q <= questionCount; q++) {
      var key = normCode + "|" + s + "|q" + q;
      var rng = mulberry32(hashString(key));
      var perm = seededShuffle([0, 1, 2, 3], rng);
      var attempt = 0;
      while (isIdentity(perm) && attempt < 8) {
        attempt++;
        perm = seededShuffle([0, 1, 2, 3], mulberry32(hashString(key + "|alt" + attempt)));
      }
      if (isIdentity(perm)) perm = [1, 2, 3, 0];
      orders.push(perm);
    }
    return orders;
  }

  /* ---------- scoring ---------- */

  /**
   * Score answers against the answer key.
   * questions: [{correct: originalOptionIndex, ...}]
   * answers:   array indexed by question position holding the chosen ORIGINAL option index (or null/undefined).
   */
  function scoreAnswers(questions, answers) {
    var score = 0;
    var detail = [];
    for (var i = 0; i < questions.length; i++) {
      var chosen = answers && typeof answers[i] === "number" ? answers[i] : null;
      var correct = chosen !== null && chosen === questions[i].correct;
      if (correct) score++;
      detail.push({ q: i + 1, chosen: chosen, correct: correct });
    }
    return { score: score, total: questions.length, detail: detail };
  }

  function optionLetter(displayPos) {
    return OPTION_LETTERS[displayPos] || "";
  }

  function makeSubmissionId(now, rand) {
    var t = (now == null ? Date.now() : now).toString(36);
    var r = (rand == null ? Math.random() : rand).toString(36).slice(2, 10);
    return "s-" + t + "-" + r;
  }

  /**
   * Build the payload sent to the Google Apps Script endpoint.
   * opts: { token, quizId, submissionId, student:{code,firstName,lastName},
   *         answers:[originalIndex|null …], orders:[[…]×10], startedAt, finishedAt }
   */
  function buildSubmission(opts) {
    var student = opts.student || {};
    var answers = opts.answers || [];
    var startedAt = opts.startedAt || 0;
    var finishedAt = opts.finishedAt || startedAt;
    return {
      token: opts.token || "",
      quizId: opts.quizId || DEFAULT_SALT,
      submissionId: opts.submissionId || makeSubmissionId(),
      code: normalizeCode(student.code),
      firstName: collapseSpaces(student.firstName),
      lastName: collapseSpaces(student.lastName),
      answers: answers.map(function (chosen, i) {
        return { q: i + 1, chosen: typeof chosen === "number" ? chosen : null };
      }),
      orders: opts.orders || undefined,
      startedAt: startedAt ? new Date(startedAt).toISOString() : "",
      finishedAt: finishedAt ? new Date(finishedAt).toISOString() : "",
      durationSec: startedAt && finishedAt ? Math.max(0, Math.round((finishedAt - startedAt) / 1000)) : 0
    };
  }

  return {
    DEFAULT_SALT: DEFAULT_SALT,
    OPTION_LETTERS: OPTION_LETTERS,
    normalizeDigits: normalizeDigits,
    toPersianDigits: toPersianDigits,
    collapseSpaces: collapseSpaces,
    normalizeCode: normalizeCode,
    validateStudent: validateStudent,
    hashString: hashString,
    mulberry32: mulberry32,
    buildOptionOrders: buildOptionOrders,
    scoreAnswers: scoreAnswers,
    optionLetter: optionLetter,
    makeSubmissionId: makeSubmissionId,
    buildSubmission: buildSubmission
  };
});
