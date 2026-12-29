/*
 * Tiny static file server for E2E tests.
 * Serves the project folder and injects a test config.js (endpoint → mock API).
 */
import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = resolve(here, "..", "..");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".md": "text/markdown; charset=utf-8"
};

export async function startStaticServer({ apiUrl, token, port = 0 } = {}) {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      let pathname = decodeURIComponent(url.pathname);
      if (pathname === "/") pathname = "/index.html";

      // Inject the E2E configuration for config.js without touching the real file.
      if (pathname === "/assets/config.js" && apiUrl) {
        const body = `window.QUIZ_CONFIG = ${JSON.stringify({
          SHEETS_ENDPOINT: apiUrl,
          SHEETS_TOKEN: token,
          QUIZ_ID: "laptop-repair-basics",
          REQUEST_TIMEOUT_MS: 8000
        })};`;
        res.writeHead(200, { "Content-Type": MIME[".js"], "Cache-Control": "no-store" });
        res.end(body);
        return;
      }

      const filePath = normalize(join(PROJECT_ROOT, pathname));
      if (!filePath.startsWith(PROJECT_ROOT)) {
        res.writeHead(403); res.end("Forbidden"); return;
      }
      const data = await readFile(filePath);
      res.writeHead(200, {
        "Content-Type": MIME[extname(filePath).toLowerCase()] || "application/octet-stream",
        "Cache-Control": "no-store"
      });
      res.end(data);
    } catch (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
    }
  });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  const actualPort = server.address().port;
  return {
    port: actualPort,
    url: `http://127.0.0.1:${actualPort}/`,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}
