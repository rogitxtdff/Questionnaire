/*
 * Local mock of the Apps Script endpoint for E2E tests.
 * Implements the same contract as apps-script/Code.gs and computes scores server-side.
 */
import http from "node:http";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Questions = require("../../assets/questions.js");
const ANSWER_KEY = Questions.map((q) => q.correct);

const TOKEN = "e2e-token";
const NAME_RE = /^[\p{L}\p{M}\u200c '\-\u2019]{2,40}$/u;

const normalizeDigits = (v) =>
  String(v == null ? "" : v)
    .replace(/[۰-۹]/g, (c) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(c)))
    .replace(/[٠-٩]/g, (c) => String("٠١٢٣٤٥٦٧٨٩".indexOf(c)));
const normalizeCode = (v) => normalizeDigits(v).replace(/[\s\u200c\u200b._\-]/g, "").toLowerCase();

export async function startMockApi({ port = 0 } = {}) {
  const state = {
    rows: [],
    requests: [],
    failNext: false,        // respond HTTP 500 without storing
    failAll: false,         // respond HTTP 500 for every submission
    dropResponseAfterSave: false // store, then kill the connection (simulates lost response)
  };

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      // CORS headers (Apps Script's Web App behaves like ACAO: *)
      res.setHeader("Access-Control-Allow-Origin", "*");
      if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }

      const send = (status, obj) => {
        res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify(obj));
      };

      try {
        const url = new URL(req.url, "http://127.0.0.1");
        let body = {};
        if (req.method === "POST") {
          const raw = Buffer.concat(chunks).toString("utf8");
          body = raw ? JSON.parse(raw) : {};
        } else {
          body = Object.fromEntries(url.searchParams.entries());
        }
        state.requests.push({ method: req.method, url: req.url, body });

        const action = body.action || "";
        if (action === "ping") return send(200, { ok: true, service: "laptop-repair-basics" });
        if (action === "results") {
          if (body.token !== TOKEN) return send(200, { ok: false, error: "invalid_token" });
          return send(200, { ok: true, count: state.rows.length, rows: state.rows });
        }
        if (req.method !== "POST") return send(405, { ok: false, error: "method_not_allowed" });

        // ---- submit ----
        if (state.failAll || state.failNext) {
          state.failNext = false;
          return send(500, { ok: false, error: "simulated_failure" });
        }
        if (body.token !== TOKEN) return send(200, { ok: false, error: "invalid_token" });
        if (body.quizId && body.quizId !== "laptop-repair-basics") return send(200, { ok: false, error: "wrong_quiz" });

        const code = normalizeCode(body.code);
        const firstName = String(body.firstName || "").trim();
        const lastName = String(body.lastName || "").trim();
        const submissionId = String(body.submissionId || "");
        if (!/^[a-z0-9]{3,20}$/.test(code) || !NAME_RE.test(firstName) || !NAME_RE.test(lastName) || !/^[A-Za-z0-9_-]{4,80}$/.test(submissionId)) {
          return send(200, { ok: false, error: "invalid_payload" });
        }
        if (!Array.isArray(body.answers) || body.answers.length !== STEP_COUNT) {
          return send(200, { ok: false, error: "invalid_payload" });
        }

        const existing = state.rows.find((r) => r.code === code);
        if (existing) {
          if (existing.submissionId === submissionId) {
            return send(200, { ok: true, duplicate: true, alreadyRecorded: true, score: existing.score, total: STEP_COUNT });
          }
          return send(200, { ok: true, duplicate: true, alreadyRecorded: true });
        }

        let score = 0;
        const chosen = [];
        for (let i = 0; i < STEP_COUNT; i++) {
          const item = body.answers[i];
          if (!item || Number(item.q) !== i + 1) return send(200, { ok: false, error: "invalid_payload" });
          const c = item.chosen === null || item.chosen === undefined ? null : item.chosen;
          if (c !== null && !(Number.isInteger(c) && c >= 0 && c <= 3)) return send(200, { ok: false, error: "invalid_payload" });
          chosen.push(c);
          if (c !== null && c === ANSWER_KEY[i]) score++;
        }

        const row = {
          submittedAt: new Date().toISOString().replace("T", " ").slice(0, 19),
          code,
          firstName,
          lastName,
          score,
          total: STEP_COUNT,
          percent: Math.round((score / STEP_COUNT) * 100),
          durationSec: Number(body.durationSec) || 0,
          submissionId,
          chosen: chosen.join(","),
          startedAt: String(body.startedAt || ""),
          finishedAt: String(body.finishedAt || "")
        };
        state.rows.push(row);

        if (state.dropResponseAfterSave) {
          state.dropResponseAfterSave = false;
          req.socket.destroy();
          return;
        }
        return send(200, { ok: true, duplicate: false, alreadyRecorded: false, score, total: STEP_COUNT });
      } catch (err) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "server_error", message: String(err && err.message) }));
      }
    });
  });

  const STEP_COUNT = Questions.length;
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  const actualPort = server.address().port;
  return {
    port: actualPort,
    url: `http://127.0.0.1:${actualPort}/exec`,
    token: TOKEN,
    state,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}
