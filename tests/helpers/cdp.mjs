/*
 * Minimal Chrome DevTools Protocol driver (no npm dependencies; uses Node 22 global WebSocket).
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const CANDIDATES = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
].filter(Boolean);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launchBrowser({ width = 1280, height = 900 } = {}) {
  const exe = CANDIDATES.find((p) => existsSync(p));
  if (!exe) throw new Error("Chrome/Edge executable not found. Set CHROME_PATH.");

  const profile = mkdtempSync(join(tmpdir(), "quiz-e2e-"));
  const proc = spawn(exe, [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-gpu",
    "--disable-extensions",
    "--disable-background-networking",
    "--hide-scrollbars",
    "--force-device-scale-factor=1",
    "--lang=fa-IR",
    "about:blank"
  ], { stdio: "ignore" });

  const portFile = join(profile, "DevToolsActivePort");
  let port = null;
  for (let i = 0; i < 150 && !port; i++) {
    await sleep(100);
    if (existsSync(portFile)) {
      const first = readFileSync(portFile, "utf8").split(/\r?\n/)[0];
      if (first && Number(first) > 0) port = Number(first);
    }
  }
  if (!port) { proc.kill(); throw new Error("Chrome did not expose a DevTools port"); }

  const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });

  let msgId = 0;
  const pending = new Map();
  const listeners = new Map();

  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code || ""})`));
      else resolve(msg.result);
      return;
    }
    if (msg.method) {
      const key = msg.method;
      for (const fn of listeners.get(key) || []) fn(msg.params, msg.sessionId);
    }
  };

  function send(method, params = {}, sessionId) {
    const id = ++msgId;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  function on(method, fn) {
    if (!listeners.has(method)) listeners.set(method, new Set());
    listeners.get(method).add(fn);
    return () => listeners.get(method).delete(fn);
  }

  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });

  const consoleErrors = [];
  on("Runtime.exceptionThrown", (p) => {
    if (p.sessionId === sessionId) consoleErrors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || "exception");
  }, );
  on("Runtime.consoleAPICalled", (p) => {
    if (p.sessionId === sessionId && p.type === "error") consoleErrors.push(p.args.map((a) => a.value ?? a.description ?? "").join(" "));
  });

  await send("Page.enable", {}, sessionId);
  await send("Runtime.enable", {}, sessionId);
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);

  async function evaluate(expression) {
    const res = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (res.exceptionDetails) {
      throw new Error("Eval failed: " + (res.exceptionDetails.exception?.description || res.exceptionDetails.text) + "\nExpr: " + expression.slice(0, 200));
    }
    return res.result.value;
  }

  async function waitFor(expression, { timeout = 6000, interval = 40, label } = {}) {
    const start = Date.now();
    let last;
    while (Date.now() - start < timeout) {
      try { last = await evaluate(expression); } catch (e) { last = undefined; }
      if (last) return last;
      await sleep(interval);
    }
    throw new Error(`waitFor timed out${label ? " (" + label + ")" : ""}: ${expression}`);
  }

  async function navigate(url) {
    const loaded = new Promise((resolve) => {
      const off = on("Page.loadEventFired", (p) => { if (p.sessionId === sessionId) { off(); resolve(); } });
    });
    await send("Page.navigate", { url }, sessionId);
    await Promise.race([loaded, sleep(15000)]);
    await sleep(120); // let deferred scripts settle
  }

  async function reload() {
    const loaded = new Promise((resolve) => {
      const off = on("Page.loadEventFired", (p) => { if (p.sessionId === sessionId) { off(); resolve(); } });
    });
    await send("Page.reload", {}, sessionId);
    await Promise.race([loaded, sleep(15000)]);
    await sleep(120);
  }

  async function screenshot(filePath, { fullPage = false } = {}) {
    mkdirSync(dirname(filePath), { recursive: true });
    const res = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: fullPage }, sessionId);
    writeFileSync(filePath, Buffer.from(res.data, "base64"));
    return filePath;
  }

  async function setViewport(w, h, mobile = false) {
    await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile }, sessionId);
    await sleep(120);
  }

  async function close() {
    try { ws.close(); } catch (e) { /* ignore */ }
    try { proc.kill(); } catch (e) { /* ignore */ }
  }

  return { evaluate, waitFor, navigate, reload, screenshot, setViewport, close, consoleErrors, send, sessionId };
}

export { sleep };
