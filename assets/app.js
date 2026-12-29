/*
 * Quiz app — screen flow, state, persistence and submission to Google Apps Script.
 * Depends on: config.js (window.QUIZ_CONFIG), questions.js (window.QUIZ_QUESTIONS), core.js (window.QuizCore).
 */
(function () {
  "use strict";

  var Core = window.QuizCore;
  var Questions = window.QUIZ_QUESTIONS || [];
  var CFG = window.QUIZ_CONFIG || {};
  var TOTAL = Questions.length;

  var STORE_PREFIX = "laptopRepairQuiz.v1.";
  var K_PENDING = STORE_PREFIX + "pending";
  var K_RESULT = STORE_PREFIX + "result.";
  var K_PROGRESS = STORE_PREFIX + "progress";

  var ICO_OK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9.2"></circle><path d="M8 12.4l2.7 2.7L16.2 9.4"></path></svg>';
  var ICO_INFO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9.2"></circle><path d="M12 11v5.5"></path><circle cx="12" cy="7.6" r="0.6" fill="currentColor"></circle></svg>';
  var ICO_WARN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.6l9.4 16.2H2.6L12 3.6z"></path><path d="M12 10v4.4"></path><circle cx="12" cy="17.2" r="0.6" fill="currentColor"></circle></svg>';
  var CHECK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>';

  function $(id) { return document.getElementById(id); }

  var els = {
    body: document.body,
    progress: $("progressBar"),
    stepPill: $("stepPill"),
    screens: { start: $("screen-start"), quiz: $("screen-quiz"), result: $("screen-result") },
    startForm: $("startForm"),
    inputCode: $("inputCode"),
    inputFirstName: $("inputFirstName"),
    inputLastName: $("inputLastName"),
    errCode: $("errCode"),
    errFirstName: $("errFirstName"),
    errLastName: $("errLastName"),
    btnStart: $("btnStart"),
    quizPanel: $("quizPanel"),
    ghostNum: $("ghostNum"),
    qKicker: $("qKicker"),
    qText: $("qText"),
    options: $("options"),
    btnNext: $("btnNext"),
    resultKicker: $("resultKicker"),
    resultTitle: $("resultTitle"),
    resultStatus: $("resultStatus"),
    scoreWrap: $("scoreWrap"),
    ringFg: $("ringFg"),
    scoreNum: $("scoreNum"),
    scoreOf: $("scoreOf"),
    resultStudent: $("resultStudent"),
    btnRestart: $("btnRestart"),
    btnRetry: $("btnRetry"),
    resultNote: $("resultNote"),
    confirmDialog: $("confirmDialog"),
    btnConfirmFinal: $("btnConfirmFinal")
  };

  var state = {
    student: null,
    orders: null,        // orders[q][displayPos] = original option index
    answers: [],         // answers[q] = original option index or null
    current: 0,
    pendingChoice: null, // display position selected on the current question
    startedAt: 0,
    finishedAt: 0,
    submissionId: null,
    submitting: false,
    lastPayload: null
  };

  /* ------------------------------ storage helpers ------------------------------ */

  function readJson(storage, key) {
    try {
      var raw = storage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }
  function writeJson(storage, key, value) {
    try { storage.setItem(key, JSON.stringify(value)); return true; } catch (e) { return false; }
  }
  function removeKey(storage, key) {
    try { storage.removeItem(key); } catch (e) { /* ignore */ }
  }
  var storeGet = function (k) { return readJson(window.localStorage, k); };
  var storeSet = function (k, v) { return writeJson(window.localStorage, k, v); };
  var storeDel = function (k) { removeKey(window.localStorage, k); };
  var sessGet = function (k) { return readJson(window.sessionStorage, k); };
  var sessSet = function (k, v) { return writeJson(window.sessionStorage, k, v); };
  var sessDel = function (k) { removeKey(window.sessionStorage, k); };

  /* ------------------------------ screen helpers ------------------------------ */

  function showScreen(name) {
    Object.keys(els.screens).forEach(function (k) {
      els.screens[k].classList.toggle("active", k === name);
    });
    els.body.setAttribute("data-screen", name);
    window.scrollTo(0, 0);
  }

  function setProgress(pct) {
    var p = Math.max(0, Math.min(100, pct));
    els.progress.style.width = p + "%";
    els.progress.setAttribute("aria-valuenow", String(Math.round(p)));
  }

  function replayAnimation(el) {
    el.classList.remove("q-in");
    void el.offsetWidth; // force reflow so the animation restarts
    el.classList.add("q-in");
  }

  function pad2(n) {
    var s = String(n);
    return s.length < 2 ? "0" + s : s;
  }

  /* ------------------------------ start form ------------------------------ */

  var FIELDS = {
    code: [els.inputCode, els.errCode],
    firstName: [els.inputFirstName, els.errFirstName],
    lastName: [els.inputLastName, els.errLastName]
  };

  function showFieldError(field, message) {
    var pair = FIELDS[field];
    if (!pair) return;
    pair[0].classList.toggle("invalid", !!message);
    pair[0].setAttribute("aria-invalid", message ? "true" : "false");
    pair[1].textContent = message || "";
  }

  function clearErrors() {
    Object.keys(FIELDS).forEach(function (f) { showFieldError(f, ""); });
  }

  function handleStart(ev) {
    if (ev) ev.preventDefault();
    clearErrors();

    var res = Core.validateStudent({
      code: els.inputCode.value,
      firstName: els.inputFirstName.value,
      lastName: els.inputLastName.value
    });

    if (!res.ok) {
      var firstBad = null;
      ["code", "firstName", "lastName"].forEach(function (f) {
        if (res.errors[f]) {
          showFieldError(f, res.errors[f]);
          if (!firstBad) firstBad = f;
        }
      });
      if (firstBad) FIELDS[firstBad][0].focus();
      return;
    }

    var student = res.value;

    // Already completed on this device with this student code?
    if (storeGet(K_RESULT + student.code)) {
      showFieldError("code", "با این کد دانشجویی قبلاً در این دستگاه آزمون داده‌اید و پاسخ‌هایتان ثبت شده است.");
      els.inputCode.focus();
      return;
    }

    // Resume an unfinished attempt for the same code (e.g. after an accidental refresh)?
    var prog = sessGet(K_PROGRESS);
    if (prog && prog.student && prog.student.code === student.code && Array.isArray(prog.orders) && prog.orders.length === TOTAL) {
      state.student = prog.student;
      state.orders = prog.orders;
      state.answers = Array.isArray(prog.answers) && prog.answers.length === TOTAL ? prog.answers : new Array(TOTAL).fill(null);
      state.current = Math.max(0, Math.min(TOTAL - 1, Number(prog.current) || 0));
      state.startedAt = Number(prog.startedAt) || Date.now();
    } else {
      state.student = student;
      state.orders = Core.buildOptionOrders(student.code, TOTAL, CFG.QUIZ_ID || Core.DEFAULT_SALT);
      state.answers = new Array(TOTAL).fill(null);
      state.current = 0;
      state.startedAt = Date.now();
    }

    state.pendingChoice = null;
    state.finishedAt = 0;
    state.submissionId = null;
    state.lastPayload = null;
    state.submitting = false;

    saveProgress();
    openQuestion();
  }

  /* ------------------------------ progress persistence ------------------------------ */

  function saveProgress() {
    if (!state.student) return;
    sessSet(K_PROGRESS, {
      student: state.student,
      orders: state.orders,
      answers: state.answers,
      current: state.current,
      startedAt: state.startedAt
    });
  }

  /* ------------------------------ quiz ------------------------------ */

  function openQuestion() {
    state.pendingChoice = null;
    showScreen("quiz");
    els.stepPill.textContent = "سوال " + Core.toPersianDigits(state.current + 1) + " از " + Core.toPersianDigits(TOTAL);
    setProgress((state.current / TOTAL) * 100);
    renderQuestion();
  }

  function renderQuestion() {
    var qi = state.current;
    var q = Questions[qi];
    var order = state.orders[qi];

    els.qKicker.textContent = "سوال " + Core.toPersianDigits(qi + 1) + " از " + Core.toPersianDigits(TOTAL);
    els.ghostNum.textContent = Core.toPersianDigits(pad2(qi + 1));
    els.qText.textContent = q.text;
    els.options.innerHTML = "";

    order.forEach(function (origIdx, displayPos) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "option";
      btn.setAttribute("role", "radio");
      btn.setAttribute("aria-checked", "false");
      btn.setAttribute("data-display-pos", String(displayPos));
      btn.setAttribute("data-orig-idx", String(origIdx));

      var badge = document.createElement("span");
      badge.className = "badge";
      badge.setAttribute("aria-hidden", "true");
      badge.textContent = Core.optionLetter(displayPos);

      var text = document.createElement("span");
      text.className = "opt-text";
      text.textContent = q.options[origIdx];

      var check = document.createElement("span");
      check.className = "check";
      check.setAttribute("aria-hidden", "true");
      check.innerHTML = CHECK_SVG;

      btn.appendChild(badge);
      btn.appendChild(text);
      btn.appendChild(check);
      btn.addEventListener("click", function () { selectOption(displayPos); });
      els.options.appendChild(btn);
    });

    els.btnNext.disabled = true;
    els.btnNext.textContent = qi === TOTAL - 1 ? "پایان و ثبت پاسخ‌ها" : "سوال بعدی";
    replayAnimation(els.quizPanel);

    els.qText.setAttribute("tabindex", "-1");
    try { els.qText.focus({ preventScroll: true }); } catch (e) { /* older browsers */ }
  }

  function selectOption(displayPos) {
    state.pendingChoice = displayPos;
    Array.prototype.forEach.call(els.options.children, function (btn) {
      var on = Number(btn.getAttribute("data-display-pos")) === displayPos;
      btn.classList.toggle("selected", on);
      btn.setAttribute("aria-checked", on ? "true" : "false");
    });
    els.btnNext.disabled = false;
    setProgress(((state.current + 1) / TOTAL) * 100);
  }

  function handleNext() {
    if (state.pendingChoice === null || state.pendingChoice === undefined) return;
    var qi = state.current;
    state.answers[qi] = state.orders[qi][state.pendingChoice];

    if (qi < TOTAL - 1) {
      state.current = qi + 1;
      saveProgress();
      openQuestion();
      return;
    }

    // Last question → confirm, then submit.
    saveProgress();
    openConfirm();
  }

  function openConfirm() {
    var d = els.confirmDialog;
    if (d && typeof d.showModal === "function") {
      d.returnValue = "";
      d.showModal();
      return;
    }
    // Fallback for very old browsers without <dialog>
    if (window.confirm("ثبت نهایی پاسخ‌ها؟ بعد از ثبت امکان تغییر پاسخ‌ها وجود ندارد.")) submitFinal();
  }

  /* ------------------------------ submission ------------------------------ */

  function localScore() {
    return Core.scoreAnswers(Questions, state.answers).score;
  }

  function endpointUrl() {
    return String(CFG.SHEETS_ENDPOINT || "").trim();
  }

  function endpointUsable() {
    var ep = endpointUrl();
    if (!ep || ep.indexOf("YOUR-") !== -1) return false;
    // https anywhere (production), http only for local mock server testing
    return /^https:\/\/[^\s]+$/i.test(ep) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(ep);
  }

  function postPayload(payload) {
    return new Promise(function (resolve, reject) {
      if (!endpointUsable()) {
        var e0 = new Error("not_configured"); e0.code = "not_configured"; reject(e0); return;
      }
      var timeout = Math.max(4000, Number(CFG.REQUEST_TIMEOUT_MS) || 20000);
      var ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, timeout);

      // text/plain keeps this a "simple" CORS request (no preflight), which Apps Script handles reliably.
      fetch(endpointUrl(), {
        method: "POST",
        redirect: "follow",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify(payload),
        signal: ctrl ? ctrl.signal : undefined
      }).then(function (res) {
        if (!res.ok) { var e = new Error("http_" + res.status); e.code = "http_" + res.status; throw e; }
        return res.text();
      }).then(function (text) {
        var data;
        try { data = JSON.parse(text); }
        catch (err) { var e2 = new Error("bad_response"); e2.code = "bad_response"; throw e2; }
        resolve(data);
      }).catch(function (err) {
        if (err && err.name === "AbortError") { var e3 = new Error("timeout"); e3.code = "timeout"; reject(e3); }
        else if (err && err.code) reject(err);
        else reject({ code: "network" });
      }).then(function () { clearTimeout(timer); }, function (e) { clearTimeout(timer); throw e; });
    });
  }

  function submitFinal() {
    if (state.submitting) return;
    state.finishedAt = Date.now();
    state.submissionId = state.submissionId || Core.makeSubmissionId();

    state.lastPayload = Core.buildSubmission({
      token: CFG.SHEETS_TOKEN || "",
      quizId: CFG.QUIZ_ID || Core.DEFAULT_SALT,
      submissionId: state.submissionId,
      student: state.student,
      answers: state.answers,
      orders: state.orders,
      startedAt: state.startedAt,
      finishedAt: state.finishedAt
    });

    // Persist the pending submission so a retry works even after a reload / crash.
    storeSet(K_PENDING, state.lastPayload);
    sessDel(K_PROGRESS);

    setProgress(100);
    els.stepPill.textContent = "پایان آزمون";
    showResultScreen("submitting");
    sendCurrent();
  }

  function sendCurrent() {
    if (state.submitting || !state.lastPayload) return;
    state.submitting = true;
    els.btnRestart.disabled = true;
    setResultStatus("submitting");

    postPayload(state.lastPayload).then(function (data) {
      state.submitting = false;
      els.btnRestart.disabled = false;
      handleServerResponse(state.lastPayload, data);
    }).catch(function (err) {
      state.submitting = false;
      els.btnRestart.disabled = false;
      var code = (err && err.code) || "network";
      if (code === "not_configured") {
        // Local preview / misconfigured deployment: still let the student see the computed score.
        showResultScreen("preview");
        setResultStatus("not_configured");
      } else {
        setResultStatus(code === "invalid_token" || code === "server_not_configured" ? "config_error" : "error", code);
      }
    });
  }

  function handleServerResponse(payload, data) {
    if (data && data.ok === true) {
      if (data.duplicate && data.alreadyRecorded && typeof data.score !== "number") {
        // Same student code, different attempt → rejected, existing score is not revealed.
        storeDel(K_PENDING);
        storeSet(K_RESULT + payload.code, { submissionId: null, score: null, duplicate: true, at: Date.now() });
        showResultScreen("duplicate");
        return;
      }
      var score = typeof data.score === "number" ? data.score : localScore();
      var total = typeof data.total === "number" ? data.total : TOTAL;
      storeDel(K_PENDING);
      storeSet(K_RESULT + payload.code, { submissionId: payload.submissionId, score: score, total: total, at: Date.now() });
      showResultScreen("success", { score: score, total: total, retried: !!data.duplicate });
      return;
    }
    var code = (data && data.error) || "server_error";
    if (code === "invalid_token" || code === "server_not_configured") setResultStatus("config_error", code);
    else setResultStatus("error", code);
  }

  function errorLabel(code) {
    if (!code) return "";
    if (code === "timeout") return "مهلت ارتباط به پایان رسید";
    if (code === "bad_response") return "پاسخ نامعتبر از سامانه";
    if (code === "network") return "خطای شبکه";
    if (String(code).indexOf("http_") === 0) return "خطای سرور " + String(code).slice(5);
    if (code === "invalid_payload") return "داده‌های ارسالی نامعتبر بود";
    return "خطای غیرمنتظره";
  }

  /* ------------------------------ result screen ------------------------------ */

  function showResultScreen(mode, info) {
    info = info || {};
    showScreen("result");
    els.resultTitle.textContent = "نتیجه آزمون";
    els.resultKicker.textContent = "پایان آزمون";

    // student chips
    els.resultStudent.innerHTML = "";
    if (state.student) {
      els.resultStudent.hidden = false;
      var nameChip = document.createElement("span");
      nameChip.className = "chip";
      nameChip.textContent = state.student.firstName + " " + state.student.lastName;
      var codeChip = document.createElement("span");
      codeChip.className = "chip code";
      codeChip.dir = "ltr";
      codeChip.textContent = state.student.code;
      els.resultStudent.appendChild(nameChip);
      els.resultStudent.appendChild(codeChip);
    } else {
      els.resultStudent.hidden = true;
    }

    els.scoreWrap.hidden = true;
    els.btnRetry.hidden = true;

    if (mode === "submitting") {
      setResultStatus("submitting");
    } else if (mode === "success") {
      showScore(info.score, info.total);
      setResultStatus("success", info.retried ? "پاسخ‌های شما قبلاً ثبت شده بود و نمره شما همان مقدار است." : "");
    } else if (mode === "preview") {
      showScore(localScore(), TOTAL);
    } else if (mode === "duplicate") {
      els.resultKicker.textContent = "ثبت تکراری";
      els.resultTitle.textContent = "این کد قبلاً ثبت شده است";
      setResultStatus("duplicate");
    }
  }

  function showScore(score, total) {
    els.scoreWrap.hidden = false;
    els.scoreNum.textContent = Core.toPersianDigits(score);
    els.scoreOf.textContent = "از " + Core.toPersianDigits(total);

    var c = 2 * Math.PI * 86;
    var frac = total > 0 ? Math.max(0, Math.min(1, score / total)) : 0;
    var tone = frac >= 0.8 ? "var(--ok)" : frac >= 0.5 ? "var(--a)" : "var(--bad)";

    els.ringFg.style.transition = "none";
    els.ringFg.style.strokeDasharray = String(c);
    els.ringFg.style.strokeDashoffset = String(c);
    els.ringFg.style.stroke = tone;
    // force reflow, then animate
    void els.ringFg.getBoundingClientRect();
    requestAnimationFrame(function () {
      els.ringFg.style.transition = "";
      els.ringFg.style.strokeDashoffset = String(c * (1 - frac));
    });
  }

  function setResultStatus(kind, extra) {
    var box = els.resultStatus;
    box.className = "status";
    box.innerHTML = "";

    var icon = document.createElement("span");
    icon.className = "status-ico";
    icon.setAttribute("aria-hidden", "true");
    var wrap = document.createElement("div");
    wrap.className = "status-text";
    var title = document.createElement("strong");
    var desc = document.createElement("span");

    els.btnRetry.hidden = true;

    if (kind === "submitting") {
      box.classList.add("loading");
      icon.innerHTML = '<span class="spinner"></span>';
      title.textContent = "در حال ثبت پاسخ‌ها…";
      desc.textContent = "لطفاً چند لحظه صبر کنید و صفحه را نبندید.";
    } else if (kind === "success") {
      box.classList.add("ok");
      icon.innerHTML = ICO_OK;
      title.textContent = "پاسخ‌های شما با موفقیت ثبت شد";
      desc.textContent = extra || "نمره شما در سامانه ثبت شد.";
    } else if (kind === "duplicate") {
      box.classList.add("info");
      icon.innerHTML = ICO_INFO;
      title.textContent = "با این کد دانشجویی قبلاً پاسخ ثبت شده است";
      desc.textContent = "هر کد دانشجویی فقط یک بار می‌تواند در آزمون شرکت کند. اگر کد را اشتباه وارد کرده‌اید یا فکر می‌کنید اشتباهی رخ داده، با استاد خود تماس بگیرید.";
    } else if (kind === "not_configured") {
      box.classList.add("warn");
      icon.innerHTML = ICO_WARN;
      title.textContent = "سامانه ثبت نمره هنوز تنظیم نشده است";
      desc.textContent = "نمره محاسبه‌شده در زیر نمایش داده شده، ولی برای ثبت در گوگل‌شیت باید SHEETS_ENDPOINT و SHEETS_TOKEN در فایل assets/config.js تنظیم شود.";
    } else if (kind === "config_error") {
      box.classList.add("warn");
      icon.innerHTML = ICO_WARN;
      title.textContent = "خطا در تنظیمات سامانه ثبت";
      desc.textContent = "ارتباط با سامانه برقرار شد اما کلید امنیتی (توکن) درست نیست. به استاد خود اطلاع دهید.";
      els.btnRetry.hidden = false;
    } else {
      box.classList.add("error");
      icon.innerHTML = ICO_WARN;
      title.textContent = "ثبت پاسخ‌ها ناموفق بود";
      desc.textContent = "اتصال به سامانه ثبت برقرار نشد" + (extra ? " (" + errorLabel(extra) + ")" : "") + ". پاسخ‌های شما روی همین دستگاه ذخیره شده است؛ دکمه «تلاش مجدد برای ثبت» را بزنید.";
      els.btnRetry.hidden = false;
    }

    wrap.appendChild(title);
    wrap.appendChild(desc);
    box.appendChild(icon);
    box.appendChild(wrap);
  }

  function resetToStart() {
    sessDel(K_PROGRESS);
    state.student = null;
    state.orders = null;
    state.answers = [];
    state.current = 0;
    state.pendingChoice = null;
    state.startedAt = 0;
    state.finishedAt = 0;
    state.submissionId = null;
    state.lastPayload = null;
    state.submitting = false;
    els.startForm.reset();
    clearErrors();
    els.resultTitle.textContent = "نتیجه آزمون";
    els.resultKicker.textContent = "پایان آزمون";
    els.stepPill.textContent = "آزمون ۱۰ سوالی";
    els.btnRestart.disabled = false;
    setProgress(0);
    showScreen("start");
    try { els.inputCode.focus(); } catch (e) { /* ignore */ }
  }

  /* ------------------------------ boot-time pending flush ------------------------------ */

  function flushPending() {
    var payload = storeGet(K_PENDING);
    if (!payload || !payload.submissionId || !endpointUsable()) return;
    postPayload(payload).then(function (data) {
      if (data && data.ok === true) {
        storeDel(K_PENDING);
        if (!(data.duplicate && data.alreadyRecorded && typeof data.score !== "number")) {
          storeSet(K_RESULT + Core.normalizeCode(payload.code), {
            submissionId: payload.submissionId,
            score: typeof data.score === "number" ? data.score : null,
            total: typeof data.total === "number" ? data.total : TOTAL,
            at: Date.now()
          });
        }
      }
    }).catch(function () { /* keep pending for a later attempt */ });
  }

  /* ------------------------------ events ------------------------------ */

  els.startForm.addEventListener("submit", handleStart);

  Object.keys(FIELDS).forEach(function (field) {
    FIELDS[field][0].addEventListener("input", function () { showFieldError(field, ""); });
  });

  els.btnNext.addEventListener("click", handleNext);

  els.confirmDialog.addEventListener("close", function () {
    if (els.confirmDialog.returnValue === "confirm") {
      submitFinal();
    } else if (els.body.getAttribute("data-screen") === "quiz") {
      try { els.btnNext.focus(); } catch (e) { /* ignore */ }
    }
  });

  els.btnRetry.addEventListener("click", function () { sendCurrent(); });
  els.btnRestart.addEventListener("click", function () { if (!state.submitting) resetToStart(); });

  document.addEventListener("keydown", function (ev) {
    if (els.body.getAttribute("data-screen") !== "quiz") return;
    if (els.confirmDialog.open) return;
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;

    var tag = (ev.target && ev.target.tagName) || "";
    if (tag === "INPUT" || tag === "TEXTAREA") return;

    var key = Core.normalizeDigits(ev.key);
    if (key === "1" || key === "2" || key === "3" || key === "4") {
      ev.preventDefault();
      selectOption(Number(key) - 1);
    } else if (key === "Enter" && tag !== "BUTTON") {
      if (!els.btnNext.disabled) {
        ev.preventDefault();
        handleNext();
      }
    }
  });

  window.addEventListener("beforeunload", function (ev) {
    if (state.submitting) {
      ev.preventDefault();
      ev.returnValue = "";
    }
  });

  /* ------------------------------ boot ------------------------------ */

  function boot() {
    if (!Core || !TOTAL) {
      document.body.innerHTML = '<p style="padding:40px;text-align:center;color:#ff92b6">خطا: سوالات آزمون بارگذاری نشد.</p>';
      return;
    }
    flushPending();

    var prog = sessGet(K_PROGRESS);
    if (prog && prog.student && Array.isArray(prog.orders) && prog.orders.length === TOTAL && !storeGet(K_RESULT + prog.student.code)) {
      state.student = prog.student;
      state.orders = prog.orders;
      state.answers = Array.isArray(prog.answers) && prog.answers.length === TOTAL ? prog.answers : new Array(TOTAL).fill(null);
      state.current = Math.max(0, Math.min(TOTAL - 1, Number(prog.current) || 0));
      state.startedAt = Number(prog.startedAt) || Date.now();
      openQuestion();
    } else {
      showScreen("start");
    }
  }

  boot();
})();
