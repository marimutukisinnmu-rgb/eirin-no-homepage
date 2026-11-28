import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "127.0.0.1";
const REPOSITORY = process.env.GITHUB_REPOSITORY || "marimutukisinnmu-rgb/eirin-no-homepage";
const GITHUB_TOKEN = process.env.GITHUB_TOKEN;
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

async function createIssue({ category, nickname, details }) {
  if (!GITHUB_TOKEN) throw new Error("GITHUB_TOKEN is not configured");

  const [owner, repo] = REPOSITORY.split("/");
  if (!owner || !repo || REPOSITORY.split("/").length !== 2) {
    throw new Error("GITHUB_REPOSITORY must use owner/repository format");
  }

  const title = `[Web受付] ${category}`;
  const body = [
    "> このIssueは永遠亭Webサイトの受付フォームから自動作成されました。",
    "> 公開リポジトリのため、この内容はインターネット上で公開されます。",
    "> 個人情報・連絡先・健康情報などを含めないでください。",
    "",
    "## ご用件の種類",
    category,
    "",
    "## 呼び名（任意）",
    nickname || "未入力",
    "",
    "## ご用件",
    details,
    "",
    "---",
    "受付システム: Node.js local"
  ].join("\n");

  const response = await fetch(`https://api.github.com/repos/${owner}/${repo}/issues`, {
    method: "POST",
    headers: {
      "Accept": "application/vnd.github+json",
      "Authorization": `Bearer ${GITHUB_TOKEN}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "Eirin-Reception-Local"
    },
    body: JSON.stringify({ title, body })
  });

  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(result.message || `GitHub API error: ${response.status}`);
    error.status = response.status;
    throw error;
  }

  return { number: result.number, url: result.html_url };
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

      const issue = await createIssue({ category, nickname, details });
      return sendJson(res, 201, {
        ok: true,
        issueUrl: issue.url,
        message: `受付を登録しました（Issue #${issue.number}）。`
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
  if (!GITHUB_TOKEN) {
    console.warn("GITHUB_TOKEN is not set. The site works, but Issue submission is disabled.");
  }
});
