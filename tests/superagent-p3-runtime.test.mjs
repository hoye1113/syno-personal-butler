import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openNativeButlerRuntime } from "../experiments/superagent-p0/native-butler-runtime.mjs";
import { answerKnowledgeQuery, knowledgeDocumentId } from "../experiments/superagent-p0/knowledge-query.mjs";

const SOURCE_URL = "https://code.claude.com/docs/en/best-practices";
const source = "Public unified Runtime fixture\n\nKeep objects isolated.\n";
const sourceSha256 = createHash("sha256").update(source).digest("hex");
const message = (id) => ({ appId: "cli_test", messageId: id, chatId: "oc_test", ownerId: "ou_test" });

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), "syno-p3-runtime-"));
  const vaultRoot = path.join(root, "vault");
  mkdirSync(path.join(vaultRoot, "02-Resources"), { recursive: true });
  const sourcePath = path.join(root, "source.txt");
  writeFileSync(sourcePath, source);
  writeFileSync(path.join(vaultRoot, "02-Resources", "a.md"), "对象 A：阿尔法事实。\n");
  writeFileSync(path.join(vaultRoot, "02-Resources", "b.md"), "对象 B：贝塔事实。\n");
  return {
    root,
    options: {
      databasePath: path.join(root, "runtime", "native.db"), vaultRoot, sourcePath, sourceUrl: SOURCE_URL,
      indexFile: path.join(root, "runtime", "knowledge-index.json"), resultRoot: path.join(root, "results"),
    },
    documentA: knowledgeDocumentId("vault/02-Resources/a.md"),
    documentB: knowledgeDocumentId("vault/02-Resources/b.md"),
  };
}

function writeCapture(execution) {
  const markdown = `---\nsource_url: "${SOURCE_URL}"\nsource_content_sha256: ${sourceSha256}\nworker: OpenCode\nmodel: opencode-go/deepseek-v4.1-flash\n---\n# Unified Runtime\n\n${source.trim()}\n`;
  writeFileSync(execution.artifactPath, markdown, { flag: "wx" });
}

function captureMarkdown({ title, body, sourceUrl, sourceSha256 }) {
  return `---\nsource_url: ${JSON.stringify(sourceUrl)}\nsource_content_sha256: ${sourceSha256}\nworker: OpenCode\nmodel: opencode-go/deepseek-v4.1-flash\n---\n# ${title}\n\n## 摘要\n\n${title} 的摘要。\n\n## 要点\n\n- 第一个要点足够长。\n- 第二个要点足够长。\n- 第三个要点足够长。\n\n## 公开原文\n\n${body.trim()}\n`;
}

test("one Root Router and Specialist Registry share one fact log without cross-domain rule loss", async () => {
  const { root, options, documentA, documentB } = fixture();
  const runtime = openNativeButlerRuntime(options);
  try {
    assert.deepEqual([...runtime.specialists.keys()], ["capture", "knowledge", "idea", "project", "memory"]);
    assert.ok(runtime.decisions);
    assert.equal(runtime.route(SOURCE_URL, []).domain, "capture");
    assert.equal(runtime.route(`查询 ${documentA}：阿尔法`, [documentA, documentB]).documentId, documentA);
    const beforeAmbiguity = runtime.factCount();
    assert.equal(runtime.route("继续查询", [documentA, documentB]).status, "ambiguous");
    assert.equal(runtime.factCount(), beforeAmbiguity);

    const capture = runtime.specialist("capture");
    const knowledge = runtime.specialist("knowledge");
    const first = capture.begin(message("om_first"));
    assert.throws(() => capture.begin(message("om_second")), /当前事件保持 queued/);
    const queued = runtime.queued("capture");
    assert.equal(queued.length, 1);
    assert.equal(queued[0].messageId, "om_second");
    assert.equal(queued[0].chatId, "oc_test");
    assert.equal(queued[0].ownerId, "ou_test");

    const a = await knowledge.begin({ ...message("om_knowledge_a"), documentId: documentA, query: "阿尔法" });
    const b = await knowledge.begin({ ...message("om_knowledge_b"), documentId: documentB, query: "贝塔" });
    const answerB = await answerKnowledgeQuery(options, b);
    writeFileSync(b.artifactPath, JSON.stringify({ ...answerB, messageId: b.messageId, taskId: b.taskId, attemptId: b.attemptId }), { flag: "wx" });
    assert.equal((await knowledge.complete(b)).taskState, "completed");
    assert.equal(capture.trace(first.taskId).taskState, "running");

    writeCapture(first);
    assert.equal(capture.complete(first).contextVersion, 1);
    const resumed = capture.begin(runtime.queued("capture")[0]);
    assert.equal(resumed.contextVersion, 2);
    writeCapture(resumed);
    assert.equal(capture.complete(resumed).taskState, "completed");
    assert.equal(runtime.queued("capture").length, 0);

    const answerA = await answerKnowledgeQuery(options, a);
    writeFileSync(a.artifactPath, JSON.stringify({ ...answerA, messageId: a.messageId, taskId: a.taskId, attemptId: a.attemptId }), { flag: "wx" });
    assert.equal((await knowledge.complete(a)).taskState, "completed");
    assert.equal(readdirSync(path.join(options.vaultRoot, "02-Resources")).filter((name) => name.startsWith("capture-")).length, 2);
    assert.equal(readdirSync(options.resultRoot).length, 2);
    assert.equal(runtime.specialist("capture"), capture);
    assert.equal(runtime.specialist("knowledge"), knowledge);
  } finally {
    runtime.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("unified Runtime restart does not rewrite identical rules", () => {
  const { root, options } = fixture();
  const runtime = openNativeButlerRuntime(options);
  const before = runtime.factCount();
  runtime.close();
  const recovered = openNativeButlerRuntime(options);
  try {
    assert.equal(recovered.factCount(), before);
  } finally {
    recovered.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("capture html intent routes explicitly and never steals project or idea text", () => {
  const { root, options } = fixture();
  const runtime = openNativeButlerRuntime(options);
  try {
    for (const text of [
      "生成 HTML 给我看",
      "生成html给我看",
      "把文章解读生成 HTML",
      "把文章解读生成html给我看",
      "请生成文章 HTML 预览",
    ]) {
      assert.deepEqual(runtime.route(text, []), { status: "routed", domain: "capture", action: "html-preview" }, text);
    }
    assert.notEqual(runtime.route("项目计划生成 HTML 给我看", []).action, "html-preview");
    assert.notEqual(runtime.route("继续想法：生成 HTML 给我看", []).action, "html-preview");
    assert.equal(runtime.route(SOURCE_URL, []).domain, "capture");
    assert.equal(runtime.route(SOURCE_URL, []).action, undefined);
  } finally {
    runtime.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("latestCapture binds a Task to its own capture.request event inside a shared run", () => {
  const { root, options } = fixture();
  const runtime = openNativeButlerRuntime(options);
  const targetSource = "Target public article body.\n";
  const targetPath = path.join(root, "source-target.txt");
  const targetUrl = "https://example.com/target-article";
  const otherSource = "Another owner's public article body.\n";
  const otherPath = path.join(root, "source-other.txt");
  writeFileSync(targetPath, targetSource);
  writeFileSync(otherPath, otherSource);
  const targetCapture = runtime.captureSource({
    sourcePath: targetPath, sourceUrl: targetUrl, sourceMaterial: "verified-public-browser-snapshot",
  });
  const otherCapture = runtime.captureSource({
    sourcePath: otherPath, sourceUrl: "https://example.com/other-article", sourceMaterial: "verified-public-browser-snapshot",
  });
  try {
    // Hold the single capture lane so both later requests merge into one queued run whose first event belongs to another Owner.
    const held = runtime.specialist("capture").begin(message("om_held"));
    assert.throws(
      () => otherCapture.begin({ appId: "cli_test", messageId: "om_other", chatId: "oc_other", ownerId: "ou_other" }),
      /queued/u,
    );
    assert.throws(() => targetCapture.begin(message("om_target")), /queued/u);
    const queued = runtime.queued("capture");
    assert.equal(queued.length, 2);
    assert.equal(new Set(queued.map((item) => item.nativeRunId)).size, 1, "both events must share one native run");

    writeCapture(held);
    runtime.specialist("capture").complete(held);

    const target = targetCapture.begin(message("om_target"));
    writeFileSync(target.artifactPath, captureMarkdown({
      title: "目标对象", body: targetSource, sourceUrl: targetUrl,
      sourceSha256: createHash("sha256").update(targetSource).digest("hex"),
    }), { flag: "wx" });
    targetCapture.complete(target);

    const selected = runtime.latestCapture({ chatId: "oc_test", ownerId: "ou_test" });
    assert.equal(selected.taskId, target.taskId);
    assert.equal(selected.eventId, "om_target");
    assert.equal(selected.sourceUrl, targetUrl);
    assert.equal(selected.chatId, "oc_test");
    assert.equal(selected.ownerId, "ou_test");
    assert.equal(runtime.latestCapture({ chatId: "oc_other", ownerId: "ou_other" }), null);
  } finally {
    runtime.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("latestCapture selects only the same chat and Owner's newest accepted capture across restart", () => {
  const { root, options } = fixture();
  let runtime = openNativeButlerRuntime(options);
  const chatId = "oc_test";
  const ownerId = "ou_test";
  try {
    assert.equal(runtime.latestCapture({ chatId, ownerId }), null);

    const first = runtime.specialist("capture").begin(message("om_capture_first"));
    writeFileSync(first.artifactPath, captureMarkdown({
      title: "对象甲", body: source, sourceUrl: SOURCE_URL, sourceSha256,
    }), { flag: "wx" });
    assert.equal(runtime.latestCapture({ chatId, ownerId }), null, "running Task must stay invisible");
    runtime.specialist("capture").complete(first);
    const selected = runtime.latestCapture({ chatId, ownerId });
    assert.equal(selected.taskId, first.taskId);
    assert.equal(selected.contextId, first.contextId);
    assert.equal(selected.artifactPath, first.artifactPath);
    assert.equal(selected.sourceSha256, sourceSha256);
    assert.equal(selected.sourceUrl, SOURCE_URL);
    assert.match(selected.fileVersion, /^[a-f0-9]{64}$/u);
    assert.equal(runtime.latestCapture({ chatId: "oc_other", ownerId }), null);
    assert.equal(runtime.latestCapture({ chatId, ownerId: "ou_other" }), null);

    runtime.close();
    runtime = openNativeButlerRuntime(options);
    assert.equal(runtime.latestCapture({ chatId, ownerId }).taskId, first.taskId);

    const sourceB = "Public article BETA.\n\nOnly object B text.\n";
    const sourceBPath = path.join(root, "source-b.txt");
    writeFileSync(sourceBPath, sourceB);
    const captureB = runtime.captureSource({
      sourcePath: sourceBPath, sourceUrl: "https://example.com/beta", sourceMaterial: "verified-public-browser-snapshot",
    });
    const second = captureB.begin(message("om_capture_second"));
    writeFileSync(second.artifactPath, captureMarkdown({
      title: "对象乙", body: sourceB, sourceUrl: "https://example.com/beta",
      sourceSha256: createHash("sha256").update(sourceB).digest("hex"),
    }), { flag: "wx" });
    captureB.complete(second);
    const newest = runtime.latestCapture({ chatId, ownerId });
    assert.equal(newest.taskId, second.taskId);
    assert.notEqual(newest.contextId, first.contextId);
    assert.equal(newest.sourceUrl, "https://example.com/beta");

    const sourceC = "Public article GAMMA running.\n";
    const sourceCPath = path.join(root, "source-c.txt");
    writeFileSync(sourceCPath, sourceC);
    const captureC = runtime.captureSource({
      sourcePath: sourceCPath, sourceUrl: "https://example.com/gamma", sourceMaterial: "verified-public-browser-snapshot",
    });
    captureC.begin(message("om_capture_third"));
    assert.equal(runtime.latestCapture({ chatId, ownerId }).taskId, second.taskId, "newer running Task must stay invisible");
  } finally {
    runtime.close();
    rmSync(root, { recursive: true, force: true });
  }
});
