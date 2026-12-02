import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  createCaptureHtmlPreview,
  parseCaptureMarkdown,
  previewIdFor,
  renderCaptureHtml,
} from "../experiments/superagent-p0/capture-html-preview.mjs";

const ORIGIN = "https://radar.example.com";
const SOURCE_URL = "https://example.com/articles/context";
const SOURCE = "公开原文第一段。\n\n<script>alert('original')</script>\n";
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

function captureMarkdown({
  title = "一个足够长的标题",
  summary = "这是摘要，必须出现在首屏，并且包含足够的信息。",
  points = ["第一个要点足够长，可以独立阅读。", "第二个要点足够长，可以独立阅读。", "第三个要点足够长，可以独立阅读。"],
  original = SOURCE,
  sourceUrl = SOURCE_URL,
  sourceSha256 = sha256(SOURCE),
} = {}) {
  return `---\nnote_id: capture-fixture\nsource_url: ${JSON.stringify(sourceUrl)}\nsource_content_sha256: ${sourceSha256}\ncaptured_at: 2026-12-02T00:00:00.000Z\nworker: OpenCode\nmodel: opencode-go/deepseek-v4.1-flash\n---\n# ${title}\n\n## 摘要\n\n${summary}\n\n## 要点\n\n${points.map((point) => `- ${point}`).join("\n")}\n\n## 公开原文\n\n${original.trim()}\n`;
}

function fixture(markdown = captureMarkdown(), { contextId = "capture:fixture-0001" } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "syno-capture-html-"));
  const artifactPath = path.join(root, "capture.md");
  writeFileSync(artifactPath, markdown, { mode: 0o600 });
  const previewRoot = path.join(root, "article-previews");
  return {
    root,
    previewRoot,
    input: {
      taskId: "task-fixture",
      contextId,
      artifactPath,
      fileVersion: sha256(markdown),
      sourceSha256: sha256(SOURCE),
      previewRoot,
      publicOrigin: ORIGIN,
    },
  };
}

test("parses the deterministic capture markdown structure", () => {
  const parsed = parseCaptureMarkdown(captureMarkdown());
  assert.equal(parsed.title, "一个足够长的标题");
  assert.match(parsed.summary, /这是摘要/u);
  assert.equal(parsed.points.length, 3);
  assert.equal(parsed.sourceUrl, SOURCE_URL);
  assert.match(parsed.original, /公开原文第一段/u);

  const nested = parseCaptureMarkdown(captureMarkdown({
    original: "## 摘要\n\n原文自有标题。\n\n## 要点\n\n原文自有要点。\n",
  }));
  assert.match(nested.original, /原文自有标题/u);
  assert.match(nested.original, /原文自有要点/u);
});

test("renders a mobile-first, escaped single-file article preview", async () => {
  const { root, input } = fixture(captureMarkdown({
    title: `<script>alert('title')</script> & "quoted"`,
    summary: "摘要 <img src=x onerror=alert(1)> & 更多内容。",
    points: [
      "要点 <a href=\"javascript:alert(1)\">第一</a>",
      "要点 <b onmouseover=alert(1)>第二</b>",
      "要点 <iframe src=\"https://evil.example\"></iframe>",
    ],
    original: "<script>alert('original')</script>\n\n普通原文 & 符号。",
  }));
  try {
    const preview = await createCaptureHtmlPreview(input);
    const html = readFileSync(preview.htmlPath, "utf8");
    assert.equal(preview.id, previewIdFor(input.contextId, input.fileVersion));
    assert.match(preview.url, /^https:\/\/radar\.example\.com\/reading\/[a-f0-9]{24}$/u);
    assert.match(html, /<meta name="viewport" content="width=device-width,initial-scale=1"/u);
    assert.match(html, /env\(safe-area-inset-/u);
    assert.match(html, /font-family:-apple-system/u);
    assert.match(html, /max-width:\s*6[5-9]ch/u);
    assert.match(html, /<details[^>]*>\s*<summary>公开原文<\/summary>/u);
    assert.doesNotMatch(html, /<details[^>]*\sopen[^>]*>/u);
    assert.doesNotMatch(html, /<script/iu);
    assert.doesNotMatch(html, /href="javascript:/iu);
    assert.doesNotMatch(html, /<(?:img|iframe|form|link|style src)/iu);
    assert.match(html, /&lt;script&gt;alert\(&#39;title&#39;\)&lt;\/script&gt;/u);
    assert.match(html, /&lt;script&gt;alert\(&#39;original&#39;\)&lt;\/script&gt;/u);
    assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/u);
    assert.match(html, /href="https:\/\/example\.com\/articles\/context"/u);
    assert.equal(statSync(preview.htmlPath).mode & 0o777, 0o600);
    assert.equal(statSync(preview.manifestPath).mode & 0o777, 0o600);
    const manifest = JSON.parse(readFileSync(preview.manifestPath, "utf8"));
    assert.deepEqual(
      Object.keys(manifest).sort(),
      ["artifactPath", "contextId", "fileVersion", "sourceSha256", "sourceUrl", "taskId"],
    );
    assert.equal(manifest.taskId, input.taskId);
    assert.equal(manifest.contextId, input.contextId);
    assert.equal(manifest.artifactPath, input.artifactPath);
    assert.equal(manifest.fileVersion, input.fileVersion);
    assert.equal(manifest.sourceSha256, input.sourceSha256);
    assert.equal(manifest.sourceUrl, SOURCE_URL);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("uses OKLCH design tokens and no decorative side bars", () => {
  const source = readFileSync(
    new URL("../experiments/superagent-p0/capture-html-preview.mjs", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(source, /#[0-9a-f]{3,8}\b/iu);
  assert.doesNotMatch(source, /\b(?:rgba?|hsla?)\(/iu);
  for (const token of ["--paper", "--paper-edge", "--ink", "--muted", "--gold", "--rule"]) {
    assert.match(source, new RegExp(`${token}:oklch\\(`, "u"), token);
  }

  const html = renderCaptureHtml(parseCaptureMarkdown(captureMarkdown()));
  assert.doesNotMatch(html, /#[0-9a-f]{3,8}\b/iu);
  assert.doesNotMatch(html, /border-(?:left|right)\s*:\s*(?:[2-9]|\d{2,})px/iu);
});

test("rejects drift, tampered source hashes and unsafe source URLs", async () => {
  const { root, input } = fixture();
  try {
    await assert.rejects(
      () => createCaptureHtmlPreview({ ...input, fileVersion: "0".repeat(64) }),
      /文件哈希/u,
    );
    await assert.rejects(
      () => createCaptureHtmlPreview({ ...input, sourceSha256: "1".repeat(64) }),
      /来源哈希/u,
    );
    const tampered = fixture(captureMarkdown({ sourceUrl: "javascript:alert(1)" }));
    try {
      await assert.rejects(() => createCaptureHtmlPreview(tampered.input), /http/u);
    } finally {
      rmSync(tampered.root, { recursive: true, force: true });
    }
    const incomplete = fixture(captureMarkdown().replace("## 要点", "## 其他"));
    try {
      await assert.rejects(() => createCaptureHtmlPreview(incomplete.input), /结构|要点/u);
    } finally {
      rmSync(incomplete.root, { recursive: true, force: true });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("different capture objects get distinct URLs and never share text", async () => {
  const first = fixture(captureMarkdown({ summary: "对象甲独有摘要。" }), { contextId: "capture:alpha" });
  const second = fixture(captureMarkdown({ summary: "对象乙独有摘要。" }), { contextId: "capture:beta" });
  try {
    const a = await createCaptureHtmlPreview(first.input);
    const b = await createCaptureHtmlPreview(second.input);
    assert.notEqual(a.id, b.id);
    assert.notEqual(a.url, b.url);
    const htmlA = readFileSync(a.htmlPath, "utf8");
    const htmlB = readFileSync(b.htmlPath, "utf8");
    assert.match(htmlA, /对象甲独有摘要/u);
    assert.doesNotMatch(htmlA, /对象乙独有摘要/u);
    assert.match(htmlB, /对象乙独有摘要/u);
    assert.doesNotMatch(htmlB, /对象甲独有摘要/u);
  } finally {
    rmSync(first.root, { recursive: true, force: true });
    rmSync(second.root, { recursive: true, force: true });
  }
});

test("same input is idempotent and existing different bytes are never overwritten", async () => {
  const { root, input } = fixture();
  try {
    const first = await createCaptureHtmlPreview(input);
    const original = readFileSync(first.htmlPath, "utf8");
    const second = await createCaptureHtmlPreview(input);
    assert.equal(second.id, first.id);
    assert.equal(second.url, first.url);
    assert.equal(readFileSync(second.htmlPath, "utf8"), original);

    writeFileSync(first.htmlPath, "<!doctype html><title>tampered</title>", { mode: 0o600 });
    await assert.rejects(() => createCaptureHtmlPreview(input), /覆盖|不一致/u);
    assert.equal(readFileSync(first.htmlPath, "utf8"), "<!doctype html><title>tampered</title>");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
