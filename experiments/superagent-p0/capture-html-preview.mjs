// Pure article-preview renderer: re-reads one Result-Lane artifact, escapes every field and writes
// an immutable, password-protected mobile page plus its binding manifest. No model, network or database.
import { createHash, randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

const SECTION_NAMES = ["摘要", "要点", "公开原文"];
const SOURCE_PROTOCOLS = new Set(["http:", "https:"]);
const PREVIEW_ID_BYTES = 12;

const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const escapeHtml = (value) => String(value).replace(/[&<>"']/gu, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[character]));

function fail(message) {
  throw new Error(message);
}

function unquote(value) {
  const trimmed = value.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try { return JSON.parse(trimmed); } catch { fail("frontmatter 字符串格式无效"); }
  }
  return trimmed;
}

function parseFrontmatter(markdown) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/u.exec(markdown);
  if (!match) fail("收录文件缺少 frontmatter");
  const fields = {};
  for (const line of match[1].split(/\r?\n/u)) {
    if (!line.trim()) continue;
    const separator = line.indexOf(":");
    if (separator <= 0) fail("收录文件 frontmatter 结构不完整");
    fields[line.slice(0, separator).trim()] = unquote(line.slice(separator + 1));
  }
  return { fields, body: markdown.slice(match[0].length) };
}

function safeSourceUrl(value) {
  let parsed;
  try { parsed = new URL(value); } catch { fail("公开原文来源不是合法的 http/https URL"); }
  if (!SOURCE_PROTOCOLS.has(parsed.protocol)) fail("公开原文来源只允许 http/https");
  return parsed.toString();
}

function normalizeOrigin(value) {
  let parsed;
  try { parsed = new URL(value); } catch { fail("publicOrigin 不是合法的 http/https 地址"); }
  if (!SOURCE_PROTOCOLS.has(parsed.protocol)) fail("publicOrigin 只允许 http/https");
  return parsed.origin;
}

export function parseCaptureMarkdown(markdown) {
  const { fields, body } = parseFrontmatter(markdown);
  if (!fields.source_content_sha256 || !/^[a-f0-9]{64}$/u.test(fields.source_content_sha256)) {
    fail("收录文件缺少合法的来源哈希");
  }
  const lines = body.split(/\r?\n/u);
  const titleIndex = lines.findIndex((line) => /^#\s+\S/u.test(line));
  if (titleIndex < 0) fail("收录文件缺少标题");
  const title = lines[titleIndex].replace(/^#\s+/u, "").trim();
  if (!title) fail("收录文件标题为空");

  const sectionIndexes = new Map();
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^##\s+(摘要|要点|公开原文)\s*$/u.exec(lines[index]);
    if (!match) continue;
    // The public original is the last section and may itself contain markdown headings; stop there.
    if (match[1] === "公开原文") {
      sectionIndexes.set(match[1], index);
      break;
    }
    if (sectionIndexes.has(match[1])) fail(`收录文件章节重复：${match[1]}`);
    sectionIndexes.set(match[1], index);
  }
  for (const name of SECTION_NAMES) if (!sectionIndexes.has(name)) fail(`收录文件结构不完整：缺少 ${name}`);
  const ordered = SECTION_NAMES.map((name) => sectionIndexes.get(name));
  if (!(ordered[0] < ordered[1] && ordered[1] < ordered[2])) fail("收录文件章节顺序不完整");

  const sectionText = (name) => {
    const start = sectionIndexes.get(name) + 1;
    const following = SECTION_NAMES.map((candidate) => sectionIndexes.get(candidate)).filter((index) => index > start - 1);
    const end = following.length ? Math.min(...following) : lines.length;
    return lines.slice(start, end).join("\n").trim();
  };
  const summary = sectionText("摘要");
  if (!summary) fail("收录文件摘要为空");
  const points = sectionText("要点").split(/\r?\n/u)
    .filter((line) => /^\s*-\s+\S/u.test(line))
    .map((line) => line.replace(/^\s*-\s+/u, "").trim());
  if (points.length < 3 || points.length > 5) fail("收录文件要点结构不完整（需要 3–5 条）");
  const original = sectionText("公开原文");
  if (!original) fail("收录文件公开原文为空");
  return {
    title,
    summary,
    points,
    original,
    sourceUrl: safeSourceUrl(fields.source_url ?? ""),
    sourceSha256: fields.source_content_sha256,
  };
}

function paragraphs(text) {
  return String(text).split(/\n{2,}/u)
    .map((block) => `<p>${escapeHtml(block).replace(/\n/gu, "<br>")}</p>`)
    .join("\n");
}

export function renderCaptureHtml({ title, summary, points, original, sourceUrl }) {
  const safeUrl = safeSourceUrl(sourceUrl);
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(title)}</title>
<style>
:root{color-scheme:light;--paper:oklch(96% 0.025 85);--paper-edge:oklch(93% 0.03 84);--ink:oklch(29% 0.055 275);--muted:oklch(48% 0.03 275);--gold:oklch(55% 0.085 78);--rule:oklch(84% 0.045 82)}
*{box-sizing:border-box}
html{background:var(--paper-edge)}
body{margin:0;background:var(--paper);color:var(--ink);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;font-size:17px;line-height:1.78;padding:calc(28px + env(safe-area-inset-top)) calc(20px + env(safe-area-inset-right)) calc(48px + env(safe-area-inset-bottom)) calc(20px + env(safe-area-inset-left))}
main{max-width:68ch;margin:0 auto}
.eyebrow{margin:0 0 10px;color:var(--gold);font-size:12px;font-weight:650;letter-spacing:.16em;text-transform:uppercase}
h1{margin:0;font-size:clamp(26px,7vw,36px);line-height:1.25;letter-spacing:-.01em}
h2{margin:0 0 12px;font-size:15px;letter-spacing:.08em;color:var(--gold)}
.masthead{padding-bottom:24px;border-bottom:1px solid var(--rule)}
.summary{margin:28px 0 26px;padding:20px 22px;background:oklch(99% 0.012 85 / .55);border:1px solid var(--rule);border-radius:10px;font-size:18px;line-height:1.86}
.summary p{margin:0 0 12px}
.summary p:last-child{margin-bottom:0}
.points{margin:0 0 26px}
.points ul{margin:0;padding:0;list-style:none;display:grid;gap:10px}
.points li{position:relative;padding:12px 14px 12px 38px;background:oklch(99% 0.012 85 / .45);border:1px solid var(--rule);border-radius:8px}
.points li::before{content:"";position:absolute;left:16px;top:1.35em;width:7px;height:7px;border-radius:50%;background:var(--gold)}
.source{margin:0 0 18px;color:var(--muted);font-size:14px;overflow-wrap:anywhere}
.source a{color:var(--ink);text-decoration-color:var(--gold);text-underline-offset:3px}
details.original{border-top:1px solid var(--rule);padding-top:18px}
details.original summary{cursor:pointer;color:var(--gold);font-size:15px;font-weight:650;letter-spacing:.04em}
.original-body{margin-top:14px;color:var(--muted);font-size:16px}
.original-body p{margin:0 0 14px}
footer{margin-top:28px;padding-top:16px;border-top:1px solid var(--rule);color:var(--muted);font-size:12px}
</style>
</head>
<body>
<main>
<header class="masthead">
<p class="eyebrow">Syno · 文章解读</p>
<h1>${escapeHtml(title)}</h1>
</header>
<section class="summary">
<h2>摘要</h2>
${paragraphs(summary)}
</section>
<section class="points">
<h2>要点</h2>
<ul>
${points.map((point) => `<li>${escapeHtml(point)}</li>`).join("\n")}
</ul>
</section>
<p class="source">原文：<a href="${escapeHtml(safeUrl)}" rel="noreferrer noopener">${escapeHtml(safeUrl)}</a></p>
<details class="original">
<summary>公开原文</summary>
<div class="original-body">
${paragraphs(original)}
</div>
</details>
<footer>本页由 Syno 根据已验收的公开文章收录生成，仅作个人阅读。</footer>
</main>
</body>
</html>
`;
}

export function previewIdFor(contextId, fileVersion) {
  return sha256(`${contextId}\n${fileVersion}`).slice(0, PREVIEW_ID_BYTES * 2);
}

async function writeOnce(file, content, label) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  await fs.writeFile(temporary, content, { mode: 0o600, flag: "wx" });
  try {
    try {
      await fs.link(temporary, file);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      const existing = await fs.readFile(file, "utf8");
      if (existing !== content) fail(`${label}已存在不同内容，拒绝覆盖：${file}`);
    }
  } finally {
    await fs.rm(temporary, { force: true });
  }
  await fs.chmod(file, 0o600);
}

export async function createCaptureHtmlPreview({
  taskId, contextId, artifactPath, fileVersion, sourceSha256,
  previewRoot, publicOrigin, sourceUrl: expectedSourceUrl = null,
}) {
  for (const [name, value] of Object.entries({ taskId, contextId, artifactPath, fileVersion, sourceSha256, previewRoot, publicOrigin })) {
    if (typeof value !== "string" || value.trim() === "") fail(`缺少 ${name}`);
  }
  if (!/^[a-f0-9]{64}$/u.test(fileVersion)) fail("文件哈希格式无效");
  if (!/^[a-f0-9]{64}$/u.test(sourceSha256)) fail("来源哈希格式无效");
  const bytes = await fs.readFile(artifactPath);
  const actualFileVersion = sha256(bytes);
  if (actualFileVersion !== fileVersion) fail(`验收文件哈希已漂移：${artifactPath}`);
  const parsed = parseCaptureMarkdown(bytes.toString("utf8"));
  if (parsed.sourceSha256 !== sourceSha256) fail("收录文件来源哈希与预期不一致");
  if (expectedSourceUrl !== null && parsed.sourceUrl !== safeSourceUrl(expectedSourceUrl)) {
    fail("收录文件来源 URL 与任务事件不一致");
  }
  const origin = normalizeOrigin(publicOrigin);
  const id = previewIdFor(contextId, fileVersion);
  const htmlPath = path.join(previewRoot, `${id}.html`);
  const manifestPath = path.join(previewRoot, `${id}.json`);
  const html = renderCaptureHtml(parsed);
  const manifest = JSON.stringify({
    taskId,
    contextId,
    artifactPath,
    fileVersion,
    sourceSha256,
    sourceUrl: parsed.sourceUrl,
  }, null, 2);
  await writeOnce(htmlPath, html, "预览文件");
  await writeOnce(manifestPath, `${manifest}\n`, "预览 manifest");
  return {
    id,
    title: parsed.title,
    taskId,
    url: `${origin}/reading/${id}`,
    htmlPath,
    manifestPath,
  };
}
