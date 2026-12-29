/*
 * End-to-end test: drives the real site in headless Chrome against the mock API.
 * Usage: node tests/e2e.mjs
 */
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { startMockApi } from "./helpers/mock-api.mjs";
import { startStaticServer } from "./helpers/static-server.mjs";
import { launchBrowser, sleep } from "./helpers/cdp.mjs";

const require = createRequire(import.meta.url);
const Questions = require("../assets/questions.js");
const Core = require("../assets/core.js");

const here = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(here, "screenshots");
mkdirSync(SHOTS, { recursive: true });

const FA_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
const fa = (n) => String(n).replace(/[0-9]/g, (d) => FA_DIGITS[Number(d)]);
const toLatin = (s) => String(s).replace(/[۰-۹]/g, (d) => String(FA_DIGITS.indexOf(d))).replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));

let passed = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  passed++;
  console.log("  ✓ " + msg);
}
function eq(actual, expected, msg) {
  assert.deepEqual(actual, expected, msg);
  passed++;
  console.log("  ✓ " + msg);
}

const api = await startMockApi();
const web = await startStaticServer({ apiUrl: api.url, token: api.token });
const page = await launchBrowser({ width: 1280, height: 900 });

const q = {
  screen: () => page.evaluate(`document.body.getAttribute("data-screen")`),
  setInput: (id, value) =>
    page.evaluate(`(() => { const el = document.getElementById(${JSON.stringify(id)}); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event("input", { bubbles: true })); return el.value; })()`),
  click: (sel) =>
    page.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) throw new Error("missing element " + ${JSON.stringify(sel)}); el.click(); return true; })()`),
  text: (sel) => page.evaluate(`(document.querySelector(${JSON.stringify(sel)}) || {}).textContent || ""`)
};

const STATUS_SETTLED = `(() => {
  const s = document.getElementById("resultStatus");
  if (document.body.getAttribute("data-screen") !== "result") return false;
  return /(^|\\s)(ok|error|info|warn)(\\s|$)/.test(s.className);
})()`;

async function fillStart(code, first, last) {
  await q.setInput("inputCode", code);
  await q.setInput("inputFirstName", first);
  await q.setInput("inputLastName", last);
}

async function startAs(code, first, last) {
  await fillStart(code, first, last);
  await q.click("#btnStart");
  await page.waitFor(`document.body.getAttribute("data-screen") === "quiz"`, { label: "quiz screen" });
}

async function answerCurrent(correct) {
  const res = await page.evaluate(`(() => {
    if (document.body.getAttribute("data-screen") !== "quiz") throw new Error("not on quiz screen");
    const g = document.getElementById("ghostNum").textContent.replace(/[۰-۹]/g, d => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)));
    const cur = Number(g) - 1;
    const qs = window.QUIZ_QUESTIONS[cur];
    const btns = Array.from(document.querySelectorAll("#options .option"));
    const target = ${correct ? "true" : "false"}
      ? btns.find(b => Number(b.getAttribute("data-orig-idx")) === qs.correct)
      : btns.find(b => Number(b.getAttribute("data-orig-idx")) !== qs.correct);
    if (!target) throw new Error("no target option");
    target.click();
    return {
      cur,
      chosenOrig: Number(target.getAttribute("data-orig-idx")),
      correctOrig: qs.correct,
      nextDisabled: document.getElementById("btnNext").disabled,
      selectedCount: document.querySelectorAll("#options .option.selected").length,
      ariaChecked: target.getAttribute("aria-checked")
    };
  })()`);
  return res;
}

async function nextQuestion(expectedIndex) {
  await q.click("#btnNext");
  await page.waitFor(
    `(() => { const g = document.getElementById("ghostNum").textContent.replace(/[۰-۹]/g, d => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d))); return document.body.getAttribute("data-screen") === "quiz" && Number(g) - 1 === ${expectedIndex}; })()`,
    { label: `question ${expectedIndex + 1}` }
  );
  await sleep(60);
}

async function confirmAndWait() {
  await page.waitFor(`document.getElementById("confirmDialog").open === true`, { label: "confirm dialog" });
  await q.click("#btnConfirmFinal");
  await page.waitFor(STATUS_SETTLED, { label: "result settled", timeout: 10000 });
  await sleep(80);
}

async function gotoStartClean() {
  await page.evaluate(`(() => { sessionStorage.clear(); localStorage.clear(); return true; })()`);
  await page.reload();
  await page.waitFor(`document.body.getAttribute("data-screen") === "start"`, { label: "start screen" });
}

try {
  /* ------------------------------------------------------------ 1. start screen */
  console.log("1) Start screen");
  await page.navigate(web.url);
  await page.waitFor(`document.body.getAttribute("data-screen") === "start"`);
  eq(await q.text("#startTitle"), "آزمون مبانی تعمیرات لپ‌تاپ", "title is shown");
  ok((await page.evaluate(`document.documentElement.lang`)) === "fa", "html lang=fa");
  ok((await page.evaluate(`document.documentElement.dir`)) === "rtl", "html dir=rtl");
  ok((await page.evaluate(`getComputedStyle(document.body).backgroundColor !== ""`)), "stylesheet applied");
  ok((await page.evaluate(`!!document.querySelector('.option') === false`)), "no options before start");
  await page.screenshot(resolve(SHOTS, "01-start-desktop.png"));

  console.log("2) Validation");
  await q.click("#btnStart");
  ok((await q.text("#errCode")).length > 3, "empty code shows error");
  ok((await q.text("#errFirstName")).length > 3, "empty first name shows error");
  ok((await q.text("#errLastName")).length > 3, "empty last name shows error");
  ok((await q.screen()) === "start", "stays on start screen");

  await fillStart("12", "علی", "رضایی");
  ok((await q.text("#errCode")).length === 0, "typing clears field error");
  await q.click("#btnStart");
  ok((await q.text("#errCode")).length > 0, "short code rejected");
  ok((await q.text("#errFirstName")).length === 0, "valid first name has no error");

  await fillStart("40123456", "علی1", "رضایی");
  await q.click("#btnStart");
  ok((await q.text("#errFirstName")).length > 0, "digits in first name rejected");
  await page.screenshot(resolve(SHOTS, "01b-start-error.png"));

  /* ------------------------------------------------------------ 3. student A */
  console.log("3) Student A — shuffled options + quiz flow");
  await fillStart("۴۰۱۲۳۴۵۶", "محمدحسین", "ایرانی");
  await q.click("#btnStart");
  await page.waitFor(`document.body.getAttribute("data-screen") === "quiz"`);
  ok(true, "quiz screen opens with Persian-digit code");

  const expectedOrdersA = Core.buildOptionOrders("40123456", 10);
  const progressA = await page.evaluate(`JSON.parse(sessionStorage.getItem("laptopRepairQuiz.v1.progress"))`);
  eq(progressA.student, { code: "40123456", firstName: "محمدحسین", lastName: "ایرانی" }, "student normalized in state");

  const q1 = await page.evaluate(`({
    text: document.getElementById("qText").textContent,
    kicker: document.getElementById("qKicker").textContent,
    ghost: document.getElementById("ghostNum").textContent,
    order: Array.from(document.querySelectorAll("#options .option")).map(b => Number(b.getAttribute("data-orig-idx"))),
    texts: Array.from(document.querySelectorAll("#options .opt-text")).map(e => e.textContent),
    badges: Array.from(document.querySelectorAll("#options .badge")).map(e => e.textContent),
    nextDisabled: document.getElementById("btnNext").disabled,
    nextLabel: document.getElementById("btnNext").textContent,
    roles: Array.from(document.querySelectorAll("#options .option")).map(b => b.getAttribute("role"))
  })`);
  eq(q1.text, Questions[0].text, "Q1 text shown");
  eq(q1.kicker, "سوال ۱ از ۱۰", "Q1 kicker");
  eq(q1.ghost, "۰۱", "Q1 ghost number");
  eq(q1.order, expectedOrdersA[0], "Q1 option order matches deterministic shuffle for this student");
  ok(JSON.stringify(q1.order) !== JSON.stringify([0, 1, 2, 3]), "Q1 order differs from source order");
  eq(q1.texts.slice().sort(), Questions[0].options.slice().sort(), "all 4 option texts present");
  eq(q1.texts, q1.order.map((i) => Questions[0].options[i]), "displayed option i = options[order[i]]");
  eq(q1.badges, ["الف", "ب", "ج", "د"], "display letters are الف/ب/ج/د by position");
  eq(q1.nextDisabled, true, "next disabled before selecting");
  eq(q1.roles, ["radio", "radio", "radio", "radio"], "options use radio role");
  eq(await page.evaluate(`document.getElementById("stepPill").textContent`), "سوال ۱ از ۱۰", "top pill shows progress");
  await sleep(520); // wait for the question slide-in animation to finish before the visual snapshot
  await page.screenshot(resolve(SHOTS, "02-quiz-q1.png"));

  // keyboard selection (key "3" → 3rd option)
  await page.evaluate(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "3", bubbles: true }))`);
  ok((await page.evaluate(`document.querySelectorAll("#options .option")[2].classList.contains("selected")`)), "keyboard key 3 selects third option");
  ok((await page.evaluate(`document.getElementById("btnNext").disabled`)) === false, "next enabled after keyboard select");
  eq(await page.evaluate(`document.querySelectorAll("#options .option.selected").length`), 1, "only one option selected");

  // Answer Q1..Q7 correct, Q8..Q10 wrong → 7/10
  const expectedChosenA = [];
  for (let i = 0; i < 10; i++) {
    const wantCorrect = i < 7;
    const ans = await answerCurrent(wantCorrect);
    eq(ans.cur, i, `answering question ${i + 1}`);
    eq(ans.nextDisabled, false, `Q${i + 1}: next enabled after selection`);
    eq(ans.selectedCount, 1, `Q${i + 1}: single selection`);
    eq(ans.ariaChecked, "true", `Q${i + 1}: aria-checked`);
    ok((ans.chosenOrig === ans.correctOrig) === wantCorrect, `Q${i + 4 > 10 ? 10 : i + 1}: chose ${wantCorrect ? "correct" : "wrong"} option`);
    expectedChosenA.push(ans.chosenOrig);

    if (i === 4) {
      await answerCurrent(true); // select the 5th question's option so the selected state is visible in the snapshot
      await sleep(260);
      await page.screenshot(resolve(SHOTS, "02b-quiz-q5.png"));
    }

    if (i < 9) {
      await nextQuestion(i + 1);
    } else {
      eq(await q.text("#btnNext"), "پایان و ثبت پاسخ‌ها", "last button label");
    }
  }

  // confirm dialog: cancel, then confirm
  await q.click("#btnNext");
  await page.waitFor(`document.getElementById("confirmDialog").open === true`);
  ok(true, "confirm dialog opens on last question");
  await page.screenshot(resolve(SHOTS, "03-confirm.png"));
  await q.click("#btnCancelFinal");
  await sleep(120);
  ok((await page.evaluate(`document.getElementById("confirmDialog").open`)) === false, "cancel closes dialog");
  eq(await q.screen(), "quiz", "still on quiz after cancel");
  eq(api.state.rows.length, 0, "nothing submitted after cancel");

  await q.click("#btnNext");
  await page.waitFor(`document.getElementById("confirmDialog").open === true`);
  await q.click("#btnConfirmFinal");
  await page.waitFor(STATUS_SETTLED, { label: "result settled", timeout: 10000 });

  ok((await q.screen()) === "result", "result screen after confirming");
  ok((await page.evaluate(`document.getElementById("resultStatus").classList.contains("ok")`)), "success status shown");
  ok((await q.text("#resultStatus")).includes("با موفقیت ثبت شد"), "success message");
  eq(await q.text("#scoreNum"), "۷", "score shows ۷");
  eq(await q.text("#scoreOf"), "از ۱۰", "score shows از ۱۰");
  ok((await page.evaluate(`document.getElementById("scoreWrap").hidden`)) === false, "score ring visible");
  eq(await page.evaluate(`document.querySelectorAll("#screen-result .option").length`), 0, "no answer review on result screen");
  ok(!(await q.text("#screen-result")).includes(Questions[0].text), "result screen does not reveal question texts");
  eq(await page.evaluate(`document.getElementById("resultStudent").textContent`), "محمدحسین ایرانی40123456", "student name + code shown on result");

  eq(api.state.rows.length, 1, "exactly 1 row stored on server");
  const rowA = api.state.rows[0];
  eq(rowA.code, "40123456", "stored code normalized");
  eq(rowA.firstName, "محمدحسین", "stored first name");
  eq(rowA.lastName, "ایرانی", "stored last name");
  eq(rowA.score, 7, "server-computed score is 7");
  eq(rowA.total, 10, "stored total 10");
  eq(rowA.percent, 70, "stored percent 70");
  eq(rowA.chosen, expectedChosenA.join(","), "stored chosen original indices");
  ok(rowA.submissionId.startsWith("s-"), "submission id stored");
  ok(rowA.durationSec >= 0 && rowA.durationSec < 600, "duration stored");

  await sleep(1400); // let the ring animation finish
  await page.screenshot(resolve(SHOTS, "04-result-7.png"));

  /* ------------------------------------------------------------ 4. restart + local guard */
  console.log("4) Restart + same-device duplicate guard");
  await q.click("#btnRestart");
  await page.waitFor(`document.body.getAttribute("data-screen") === "start"`);
  eq(await page.evaluate(`document.getElementById("progressBar").style.width`), "0%", "progress reset");
  await fillStart("40123456", "محمدحسین", "ایرانی");
  await q.click("#btnStart");
  ok((await q.text("#errCode")).includes("قبلاً"), "same code blocked on same device");
  eq(await q.screen(), "start", "stays on start");

  /* ------------------------------------------------------------ 5. student B — all correct */
  console.log("5) Student B — all correct → 10/10");
  await fillStart("ST-2002", "احمدرضا", "صفری");
  await q.click("#btnStart");
  await page.waitFor(`document.body.getAttribute("data-screen") === "quiz"`);
  const orderB0 = await page.evaluate(`Array.from(document.querySelectorAll("#options .option")).map(b => Number(b.getAttribute("data-orig-idx")))`);
  eq(orderB0, Core.buildOptionOrders("st2002", 10)[0], "student B has own deterministic order");
  ok(JSON.stringify(orderB0) !== JSON.stringify(expectedOrdersA[0]), "student B's Q1 order differs from student A");
  for (let i = 0; i < 10; i++) {
    await answerCurrent(true);
    if (i < 9) await nextQuestion(i + 1);
  }
  await q.click("#btnNext");
  await confirmAndWait();
  ok((await page.evaluate(`document.getElementById("resultStatus").classList.contains("ok")`)), "B success status");
  eq(await q.text("#scoreNum"), "۱۰", "B score ۱۰");
  eq(api.state.rows.length, 2, "2 rows stored");
  eq(api.state.rows[1].score, 10, "B server score 10");
  eq(api.state.rows[1].code, "st2002", "B code normalized");
  await sleep(1300);
  await page.screenshot(resolve(SHOTS, "05-result-10.png"));

  /* ------------------------------------------------------------ 6. duplicate from another device */
  console.log("6) Duplicate student code from another device");
  await gotoStartClean();
  await startAs("40123456", "دانشجوی", "تکراری");
  for (let i = 0; i < 10; i++) {
    await answerCurrent(false);
    if (i < 9) await nextQuestion(i + 1);
  }
  await q.click("#btnNext");
  await confirmAndWait();
  ok((await page.evaluate(`document.getElementById("resultStatus").classList.contains("info")`)), "duplicate status shown");
  ok((await q.text("#resultStatus")).includes("قبلاً پاسخ ثبت شده"), "duplicate message");
  ok((await page.evaluate(`document.getElementById("scoreWrap").hidden`)) === true, "score NOT revealed for duplicate attempt");
  eq(await page.evaluate(`getComputedStyle(document.getElementById("scoreWrap")).display`), "none", "duplicate: score ring is actually not rendered");
  eq(await page.evaluate(`getComputedStyle(document.getElementById("btnRetry")).display`), "none", "duplicate: retry button is not rendered");
  eq(await q.text("#resultTitle"), "این کد قبلاً ثبت شده است", "duplicate title");
  eq(api.state.rows.length, 2, "no new row for duplicate");
  await page.screenshot(resolve(SHOTS, "06-duplicate.png"));

  /* ------------------------------------------------------------ 7. failure + retry */
  console.log("7) Server failure → retry succeeds");
  await gotoStartClean();
  await startAs("s3003", "سارا", "محمدی");
  for (let i = 0; i < 10; i++) {
    await answerCurrent(true);
    if (i < 9) await nextQuestion(i + 1);
  }
  api.state.failNext = true;
  await q.click("#btnNext");
  await confirmAndWait();
  ok((await page.evaluate(`document.getElementById("resultStatus").classList.contains("error")`)), "error status on HTTP 500");
  ok((await page.evaluate(`document.getElementById("btnRetry").hidden`)) === false, "retry button visible");
  eq(await page.evaluate(`getComputedStyle(document.getElementById("scoreWrap")).display`), "none", "error: score ring is not rendered before submission succeeds");
  eq(api.state.rows.length, 2, "row not stored on failure");
  ok((await page.evaluate(`!!localStorage.getItem("laptopRepairQuiz.v1.pending")`)), "pending submission persisted in localStorage");
  await page.screenshot(resolve(SHOTS, "07-error.png"));

  await q.click("#btnRetry");
  await page.waitFor(STATUS_SETTLED, { label: "retry settled", timeout: 10000 });
  ok((await page.evaluate(`document.getElementById("resultStatus").classList.contains("ok")`)), "retry succeeds");
  eq(await q.text("#scoreNum"), "۱۰", "score ۱۰ after retry");
  eq(api.state.rows.length, 3, "row stored after retry");
  eq(api.state.rows[2].score, 10, "C score 10");
  ok((await page.evaluate(`localStorage.getItem("laptopRepairQuiz.v1.pending") === null`)), "pending cleared after success");

  /* ------------------------------------------------------------ 8. lost response → idempotent retry */
  console.log("8) Lost response after save → idempotent retry (no duplicate row)");
  await gotoStartClean();
  await startAs("s4004", "میکائیل", "دوراندیش");
  for (let i = 0; i < 10; i++) {
    await answerCurrent(i < 6); // 6 correct → 6/10
    if (i < 9) await nextQuestion(i + 1);
  }
  api.state.dropResponseAfterSave = true;
  await q.click("#btnNext");
  await confirmAndWait();
  ok((await page.evaluate(`document.getElementById("resultStatus").classList.contains("error")`)), "network drop shows error");
  eq(api.state.rows.length, 4, "row WAS saved server-side despite lost response");
  eq(api.state.rows[3].score, 6, "D score 6");
  await q.click("#btnRetry");
  await page.waitFor(STATUS_SETTLED, { label: "idempotent retry settled", timeout: 10000 });
  ok((await page.evaluate(`document.getElementById("resultStatus").classList.contains("ok")`)), "idempotent retry returns success");
  eq(await q.text("#scoreNum"), "۶", "score ۶ shown after idempotent retry");
  eq(api.state.rows.length, 4, "no duplicate row after idempotent retry");
  ok((await q.text("#resultStatus")).includes("قبلاً ثبت شده بود"), "notes the submission was already recorded");

  /* ------------------------------------------------------------ 9. reload mid-quiz resumes */
  console.log("9) Reload mid-quiz resumes");
  await gotoStartClean();
  await startAs("s5005", "هوراد", "جنابی");
  await answerCurrent(true);
  await nextQuestion(1);
  await answerCurrent(false);
  await page.waitFor(`document.getElementById("confirmDialog").open === false`);
  await q.click("#btnNext"); // go to Q3 without clicking confirm (not last)
  await page.waitFor(`(() => { const g = document.getElementById("ghostNum").textContent.replace(/[۰-۹]/g, d => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d))); return Number(g) === 3; })()`);
  await sleep(600); // allow debounce-free state to persist
  await page.reload();
  await page.waitFor(`document.body.getAttribute("data-screen") === "quiz"`, { label: "resumed quiz" });
  const resumed = await page.evaluate(`({ ghost: document.getElementById("ghostNum").textContent, answers: JSON.parse(sessionStorage.getItem("laptopRepairQuiz.v1.progress")).answers, nextDisabled: document.getElementById("btnNext").disabled })`);
  eq(toLatin(resumed.ghost), "03", "resumed at question 3");
  ok(resumed.answers[0] !== null && resumed.answers[1] !== null && resumed.answers[2] === null, "previous answers kept, current not yet answered");
  eq(resumed.nextDisabled, true, "resumed question needs a new selection");

  /* ------------------------------------------------------------ 10. mobile layout */
  console.log("10) Mobile viewport");
  await gotoStartClean();
  await page.setViewport(390, 844, true);
  await page.waitFor(`document.body.getAttribute("data-screen") === "start"`);
  ok((await page.evaluate(`document.documentElement.scrollWidth <= window.innerWidth + 1`)), "start: no horizontal overflow on mobile");
  await page.screenshot(resolve(SHOTS, "08-mobile-start.png"));
  await fillStart("m6006", "علی", "رضایی");
  await q.click("#btnStart");
  await page.waitFor(`document.body.getAttribute("data-screen") === "quiz"`);
  await sleep(450);
  ok((await page.evaluate(`document.documentElement.scrollWidth <= window.innerWidth + 1`)), "quiz: no horizontal overflow on mobile");
  await answerCurrent(true);
  await page.screenshot(resolve(SHOTS, "09-mobile-quiz.png"));
  for (let i = 1; i < 10; i++) {
    await q.click("#btnNext");
    await page.waitFor(`(() => { const g = document.getElementById("ghostNum").textContent.replace(/[۰-۹]/g, d => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d))); return Number(g) - 1 === ${i}; })()`);
    await answerCurrent(i % 2 === 0); // alternate → 5 correct
  }
  await q.click("#btnNext");
  await confirmAndWait();
  ok((await page.evaluate(`document.getElementById("resultStatus").classList.contains("ok")`)), "mobile flow completes");
  eq(await q.text("#scoreNum"), "۵", "mobile flow score ۵");
  eq(api.state.rows[api.state.rows.length - 1].score, 5, "mobile flow stored score 5");
  await sleep(1300);
  ok((await page.evaluate(`document.documentElement.scrollWidth <= window.innerWidth + 1`)), "result: no horizontal overflow on mobile");
  await page.screenshot(resolve(SHOTS, "10-mobile-result.png"));

  /* ------------------------------------------------------------ 11. console errors */
  console.log("11) Console health");
  eq(page.consoleErrors, [], "no uncaught exceptions / console errors during the whole run");

  console.log(`\nE2E PASSED — ${passed} assertions. Rows stored: ${api.state.rows.length}.`);
} catch (err) {
  console.error("\nE2E FAILED:", err && err.stack || err);
  try { await page.screenshot(resolve(SHOTS, "99-failure.png")); } catch (e) { /* ignore */ }
  console.error("Console errors:", page.consoleErrors);
  process.exitCode = 1;
} finally {
  await page.close();
  await web.close();
  await api.close();
}
