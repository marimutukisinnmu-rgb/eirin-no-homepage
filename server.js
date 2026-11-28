import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "127.0.0.1";
const MAX_BODY_BYTES = 12 * 1024;
const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT = 5;
const requests = new Map();

const allowedCategories = new Set([
  "館内のご案内",
  "薬学・研究について（創作上の質問）",
  "Webサイトについて",
  "その他"
]);

const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8"
};

function sendJson(res, status, payload) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  res.end(JSON.stringify(payload));
}

function cleanText(value, maxLength) {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim().slice(0, maxLength);
}

function isRateLimited(ip) {
  const now = Date.now();
  const recent = (requests.get(ip) || []).filter(time => now - time < RATE_WINDOW_MS);
  if (recent.length >= RATE_LIMIT) {
    requests.set(ip, recent);
    return true;
  }
  recent.push(now);
  requests.set(ip, recent);
  return false;
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Error("BODY_TOO_LARGE");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}


async function serveStatic(req, res) {
  const pathname = new URL(req.url, `http://${req.headers.host || "localhost"}`).pathname;
  const requested = pathname === "/" ? "/index.html" : decodeURIComponent(pathname);
  const resolved = path.resolve(__dirname, `.${requested}`);
  if (!resolved.startsWith(__dirname + path.sep) && resolved !== path.join(__dirname, "index.html")) {
    return sendJson(res, 403, { error: "Forbidden" });
  }

  try {
    const data = await readFile(resolved);
    res.writeHead(200, {
      "Content-Type": contentTypes[path.extname(resolved)] || "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin"
    });
    res.end(data);
  } catch {
    sendJson(res, 404, { error: "Not found" });
  }
}

const server = http.createServer(async (req, res) => {
  if (req.url === "/api/health" && req.method === "GET") {
    return sendJson(res, 200, { ok: true, service: "eirin-reception-local" });
  }

  if (req.url === "/api/reception" && req.method === "POST") {
    const contentType = req.headers["content-type"] || "";
    if (!contentType.toLowerCase().includes("application/json")) {
      return sendJson(res, 415, { error: "JSON形式で送信してください。" });
    }

    if (isRateLimited(req.socket.remoteAddress || "unknown")) {
      return sendJson(res, 429, { error: "送信回数が多すぎます。しばらく待ってから再度お試しください。" });
    }

    try {
      const input = await readJson(req);
      if (input.consent !== true) {
        return sendJson(res, 400, { error: "公開についての確認が必要です。" });
      }

      const category = cleanText(input.category, 80);
      const nickname = cleanText(input.nickname, 40);
      const details = cleanText(input.details, 3000);

      if (!allowedCategories.has(category) || details.length < 5) {
        return sendJson(res, 400, { error: "入力内容を確認してください。ご用件は5文字以上で入力してください。" });
      }

      const reception = {
        type: "web_reception",
        receivedAt: new Date().toISOString(),
        category,
        nickname: nickname || null,
        details
      };
      // サーバー標準出力へJSON形式で記録します（IPアドレスや認証情報は記録しません）。
      console.log("[WEB_RECEPTION]", JSON.stringify(reception));
      return sendJson(res, 201, {
        ok: true,
        message: "受付を受け付けました。"
      });
    } catch (error) {
      if (error.message === "BODY_TOO_LARGE") {
        return sendJson(res, 413, { error: "送信内容が大きすぎます。" });
      }
      if (error instanceof SyntaxError) {
        return sendJson(res, 400, { error: "送信データの形式が正しくありません。" });
      }
      console.error("[reception]", error.message);
      return sendJson(res, 502, { error: "受付登録に失敗しました。時間をおいて再度お試しください。" });
    }
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    return sendJson(res, 405, { error: "Method not allowed" });
  }
  return serveStatic(req, res);
});

server.listen(PORT, HOST, () => {
  console.log(`永遠亭 local server: http://${HOST}:${PORT}`);
});
