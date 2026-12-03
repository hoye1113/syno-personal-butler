import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { executeCaptureWorker } from "../experiments/superagent-p0/capture-worker-executor.mjs";
import { openNativeCaptureRuntime } from "../experiments/superagent-p0/native-capture-runtime.mjs";
import { FAKE_CAPTURE_WORKER_PATH } from "./fixtures/capture-worker.mjs";

const SOURCE_URL = "https://example.com/public-article";
const SOURCE_MATERIAL = "verified-public-browser-snapshot";

function fixture(t, sourceText = "一篇确定性的公开文章原文，只用于隔离集成测试。") {
  const root = mkdtempSync(path.join(tmpdir(), "syno-capture-worker-contract-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sourcePath = path.join(root, "source.txt");
  writeFileSync(sourcePath, sourceText, { mode: 0o600 });
  const vaultRoot = path.join(root, "host-vault");
  const runtime = openNativeCaptureRuntime({
    databasePath: path.join(root, "runtime", "native.db"),
    vaultRoot,
    sourcePath,
    sourceUrl: SOURCE_URL,
    sourceMaterial: SOURCE_MATERIAL,
  });
  t.after(() => runtime.close());
  const execution = runtime.begin({
    appId: "cli_test",
    messageId: "contract1",
    chatId: "oc_test",
    ownerId: "ou_test",
    worker: "OpenCode",
  });
  return { root, runtime, execution, sourcePath, vaultRoot };
}

test("Host executes a release-local fake Worker and the real Result Lane rereads its artifact", async (t) => {
  const { root, runtime, execution, sourcePath, vaultRoot } = fixture(t);
  const evidencePath = path.join(root, "inbox", "capture-contract1-evidence.json");
  mkdirSync(path.dirname(evidencePath), { recursive: true });
  const evidence = await executeCaptureWorker({
    workerPath: FAKE_CAPTURE_WORKER_PATH,
    source: { sourcePath, sourceUrl: SOURCE_URL, sourceMaterial: SOURCE_MATERIAL },
    vaultRoot,
    messageId: execution.messageId,
    execution,
    evidencePath,
  });
  const invocation = JSON.parse(readFileSync(`${evidencePath}.invocation.json`, "utf8"));
  assert.deepEqual(invocation, {
    sourcePath,
    sourceUrl: SOURCE_URL,
    sourceMaterial: SOURCE_MATERIAL,
    vaultRoot,
    messageId: "contract1",
    taskId: execution.taskId,
    attemptId: execution.attemptId,
    runKey: "contract1",
    receipt: "Native Runtime delivery pending after Result Lane; at_least_once; delivery is not read receipt",
  });
  const trace = runtime.complete(execution, evidence);
  assert.equal(trace.taskState, "completed");
  assert.equal(trace.nativeRunState, "done");
  assert.equal(trace.deliveryState, "queued");
  assert.equal(trace.maySend, true);
  assert.equal(trace.path, execution.artifactPath);
  assert.ok(trace.fileVersion);
});

async function invokeWorker({ root, execution, sourcePath, vaultRoot }, overrides = {}) {
  const evidencePath = path.join(root, "inbox", "capture-contract1-evidence.json");
  mkdirSync(path.dirname(evidencePath), { recursive: true });
  const evidence = await executeCaptureWorker({
    workerPath: FAKE_CAPTURE_WORKER_PATH,
    source: { sourcePath, sourceUrl: SOURCE_URL, sourceMaterial: SOURCE_MATERIAL },
    vaultRoot,
    messageId: execution.messageId,
    execution,
    evidencePath,
    ...overrides,
  });
  return { evidence, evidencePath };
}

function assertNoDelivery(runtime, execution) {
  const trace = runtime.trace(execution.taskId);
  assert.equal(trace.taskState, "running");
  assert.equal(trace.nativeRunState, "claimed");
  assert.equal(trace.deliveryState, null);
}

test("a missing release-local Worker fails before Result Lane and creates no delivery", async (t) => {
  const context = fixture(t);
  await assert.rejects(
    invokeWorker(context, { workerPath: path.join(context.root, "missing-release", "real-worker-probe.mjs") }),
    (error) => error.code === 1 && String(error.stderr).includes("Cannot find module"),
  );
  assertNoDelivery(context.runtime, context.execution);
  assert.equal(existsSync(context.execution.artifactPath), false);
});

test("an omitted Host vault root is rejected without invoking the Worker or creating a delivery", async (t) => {
  const context = fixture(t);
  await assert.rejects(invokeWorker(context, { vaultRoot: undefined }), /显式传递 vault root/u);
  assertNoDelivery(context.runtime, context.execution);
  assert.equal(existsSync(path.join(context.root, "inbox", "capture-contract1-evidence.json.invocation.json")), false);
});

test("a forged Worker evidence path is rejected by the real Result Lane without a delivery", async (t) => {
  const context = fixture(t, "TAMPER_ARTIFACT_PATH\n一篇确定性的公开文章原文，只用于隔离集成测试。");
  const { evidence } = await invokeWorker(context);
  assert.throws(() => context.runtime.complete(context.execution, evidence), /证据路径不匹配/u);
  assertNoDelivery(context.runtime, context.execution);
  assert.equal(existsSync(context.execution.artifactPath), true);
});
