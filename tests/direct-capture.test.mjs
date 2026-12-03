import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { prepareDirectCaptureSource } from "../experiments/superagent-p0/direct-capture.mjs";
import { openNativeButlerRuntime } from "../experiments/superagent-p0/native-butler-runtime.mjs";

const DIRECT_URL = "https://mp.weixin.qq.com/s/c0ZCogDPFyonSrOnyAOXmg";
const DEFAULT_URL = "https://code.claude.com/docs/en/best-practices";
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), "syno-direct-capture-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sourcePath = path.join(root, "default-source.txt");
  const defaultText = "默认文章不能被微信消息冒用。";
  writeFileSync(sourcePath, defaultText);
  const runtime = openNativeButlerRuntime({
    databasePath: path.join(root, "runtime", "native.db"),
    vaultRoot: path.join(root, "vault"),
    sourcePath,
    sourceUrl: DEFAULT_URL,
    indexFile: path.join(root, "runtime", "knowledge-index.json"),
    resultRoot: path.join(root, "results"),
  });
  t.after(() => runtime.close());
  return { root, home: path.join(root, "p5-radar"), runtime, defaultText };
}

test("a direct WeChat request freezes and completes its own source, never the default article", async (t) => {
  const { home, runtime, defaultText } = fixture(t);
  let fetches = 0;
  const fetchArticle = async (url) => {
    fetches += 1;
    assert.equal(url, DIRECT_URL);
    return { text: "快手稳定性 Agent 公开正文。".repeat(30) };
  };
  const source = await prepareDirectCaptureSource({
    home, messageId: "om_wechat", sourceUrl: DIRECT_URL, fetchArticle,
  });
  assert.equal(source.sourceUrl, DIRECT_URL);
  assert.equal(source.sourceMaterial, "verified-public-direct-snapshot");
  assert.equal(path.dirname(source.sourcePath), path.join(home, "capture-sources"));
  const frozen = readFileSync(source.sourcePath, "utf8");
  assert.ok(frozen.includes("快手稳定性 Agent 公开正文。"));
  assert.notEqual(sha256(frozen), sha256(defaultText));

  const capture = runtime.captureSource(source);
  const execution = capture.begin({
    appId: "cli_test", messageId: "om_wechat", chatId: "oc_test", ownerId: "ou_test", worker: "OpenCode",
  });
  assert.equal(capture.trace(execution.taskId).sourceSha256, sha256(frozen));
  const markdown = `---\nsource_url: "${DIRECT_URL}"\nsource_content_sha256: ${sha256(frozen)}\nworker: OpenCode\nmodel: opencode-go/deepseek-v4.1-flash\n---\n# 微信文章\n\n${frozen.trim()}\n`;
  writeFileSync(execution.artifactPath, markdown, { flag: "wx" });
  assert.equal(capture.complete(execution).taskState, "completed");

  const replay = await prepareDirectCaptureSource({
    home, messageId: "om_wechat", sourceUrl: DIRECT_URL,
    fetchArticle: async () => { throw new Error("replay must reuse frozen bytes"); },
  });
  assert.equal(replay.sourcePath, source.sourcePath);
  assert.equal(fetches, 1);
  assert.equal(readFileSync(replay.sourcePath, "utf8"), frozen);
});

test("a verification wall falls back to the same URL in a browser and completes its own source", async (t) => {
  const { home, runtime, defaultText } = fixture(t);
  const browserCalls = [];
  const browserText = "浏览器读取到的微信公开正文。".repeat(30);
  const source = await prepareDirectCaptureSource({
    home, messageId: "om_wechat_wall", sourceUrl: DIRECT_URL,
    fetchArticle: async () => {
      throw Object.assign(new Error("来源需要处理：verification_redirect"), { code: "SOURCE_VERIFICATION_REQUIRED" });
    },
    browserCapture: {
      async capture(input) {
        browserCalls.push(input);
        return { status: "completed", finalUrl: DIRECT_URL, content: browserText, truncated: false };
      },
    },
  });
  assert.deepEqual(browserCalls, [{ workflowId: "workflow-direct-om-wechat-wall", exactUrl: DIRECT_URL }]);
  assert.equal(source.sourceUrl, DIRECT_URL);
  assert.equal(source.sourceMaterial, "verified-public-browser-snapshot");
  const frozen = readFileSync(source.sourcePath, "utf8");
  assert.ok(frozen.includes(browserText));
  assert.notEqual(sha256(frozen), sha256(defaultText));

  const capture = runtime.captureSource(source);
  const execution = capture.begin({
    appId: "cli_test", messageId: "om_wechat_wall", chatId: "oc_test", ownerId: "ou_test", worker: "OpenCode",
  });
  assert.equal(capture.trace(execution.taskId).sourceSha256, sha256(frozen));
  const markdown = `---\nsource_url: "${DIRECT_URL}"\nsource_content_sha256: ${sha256(frozen)}\nworker: OpenCode\nmodel: opencode-go/deepseek-v4.1-flash\n---\n# 微信文章\n\n${frozen.trim()}\n`;
  writeFileSync(execution.artifactPath, markdown, { flag: "wx" });
  assert.equal(capture.complete(execution).taskState, "completed");
});

test("a short direct response falls back to the same URL instead of rejecting before BSK", async (t) => {
  const { home } = fixture(t);
  const browserCalls = [];
  const browserText = "短正文直抓后由浏览器取得完整微信正文。".repeat(20);
  const source = await prepareDirectCaptureSource({
    home, messageId: "om_short", sourceUrl: DIRECT_URL,
    fetchArticle: async () => { throw new Error("正文为空或过短"); },
    browserCapture: {
      async capture(input) {
        browserCalls.push(input);
        return { status: "completed", finalUrl: DIRECT_URL, content: browserText, truncated: false };
      },
    },
  });
  assert.deepEqual(browserCalls, [{ workflowId: "workflow-direct-om-short", exactUrl: DIRECT_URL }]);
  assert.equal(source.sourceMaterial, "verified-public-browser-snapshot");
  assert.ok(readFileSync(source.sourcePath, "utf8").includes(browserText));
});

test("a verification wall or unsafe URL fails before any direct capture source is accepted", async (t) => {
  const { home, runtime } = fixture(t);
  const browserCalls = [];
  await assert.rejects(prepareDirectCaptureSource({
    home, messageId: "om_wall", sourceUrl: DIRECT_URL,
    fetchArticle: async () => ({ text: "当前环境异常，完成验证后即可继续访问。去验证".repeat(10) }),
    browserCapture: {
      async capture(input) {
        browserCalls.push(input);
        return {
          status: "failed",
          error: { code: "BROWSER_BLOCKED_UNATTENDED", message: "页面要求登录或人机验证" },
        };
      },
    },
  }), /浏览器来源准备失败|人机验证/u);
  assert.deepEqual(browserCalls, [{ workflowId: "workflow-direct-om-wall", exactUrl: DIRECT_URL }]);
  assert.throws(
    () => readFileSync(path.join(home, "capture-sources", "direct-om_wall.md"), "utf8"),
    { code: "ENOENT" },
  );
  assert.deepEqual(runtime.status().taskCounts, { active: 0, settled: 0, completed: 0, cancelled: 0 });
  assert.deepEqual(runtime.queued("capture"), []);
  let fetches = 0;
  await assert.rejects(prepareDirectCaptureSource({
    home, messageId: "om_private", sourceUrl: "http://127.0.0.1/private",
    fetchArticle: async () => { fetches += 1; return { text: "不允许抓取".repeat(100) }; },
  }), /内网|本机/u);
  assert.equal(fetches, 0);
});
