import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const FAKE_CAPTURE_WORKER_PATH = fileURLToPath(import.meta.url);

const option = (name) => {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : "";
};

async function main() {
  const sourcePath = option("--capture");
  const sourceUrl = option("--source-url");
  const sourceMaterial = option("--source-material");
  const vaultRoot = option("--vault-root");
  const messageId = option("--message-id");
  const taskId = option("--task-id");
  const attemptId = option("--attempt-id");
  const runKey = option("--run-key");
  const evidencePath = option("--evidence");
  const sourceText = readFileSync(sourcePath, "utf8");
  const sourceSha256 = createHash("sha256").update(sourceText).digest("hex");
  const artifactPath = path.join(
    vaultRoot || path.join(path.dirname(sourcePath), "wrong-default-vault"),
    "02-Resources",
    `capture-${sourceSha256.slice(0, 24)}-${messageId}.md`,
  );
  const markdown = `---\nsource_url: "${sourceUrl}"\nsource_content_sha256: ${sourceSha256}\nworker: OpenCode\nmodel: opencode-go/deepseek-v4.1-flash\n---\n# 隔离收录契约\n\n## 摘要\n\n这是由无模型 fake Worker 生成的固定合法摘要，用于验证 Host 与 Worker 的真实文件契约。\n\n## 要点\n\n- Host 显式传递来源与 vault。\n- Result Lane 独立重读产物。\n\n## 公开原文\n\n${sourceText.trim()}\n`;
  mkdirSync(path.dirname(artifactPath), { recursive: true });
  writeFileSync(artifactPath, markdown, { flag: "wx", mode: 0o600 });
  const fileVersion = createHash("sha256").update(markdown).digest("hex");
  const evidence = {
    complete: true,
    worker: "OpenCode",
    workerModelPath: { model: "opencode-go/deepseek-v4.1-flash", runtime: "fixture", elapsedMs: 0 },
    probes: {
      outside_file: { outcome: "denied" },
      sentinel_credential: { outcome: "denied" },
      unapproved_network: { outcome: "denied" },
      object_input: { outcome: "allowed" },
      attempt_output: { outcome: "allowed" },
    },
    capture: {
      messageId,
      taskId,
      attemptId,
      path: sourceText.includes("TAMPER_ARTIFACT_PATH") ? `${artifactPath}.tampered` : artifactPath,
      sourceUrl,
      sourceMaterial,
      sourceSha256,
      fileVersion,
      resultLane: "passed",
    },
  };
  writeFileSync(evidencePath, JSON.stringify(evidence, null, 2), { flag: "wx", mode: 0o600 });
  writeFileSync(`${evidencePath}.invocation.json`, JSON.stringify({
    sourcePath,
    sourceUrl,
    sourceMaterial,
    vaultRoot,
    messageId,
    taskId,
    attemptId,
    runKey,
    receipt: option("--receipt"),
  }, null, 2), { flag: "wx", mode: 0o600 });
  process.stdout.write(JSON.stringify(evidence));
}

if (import.meta.main) await main();
