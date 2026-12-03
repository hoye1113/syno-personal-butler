import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const RECEIPT = "Native Runtime delivery pending after Result Lane; at_least_once; delivery is not read receipt";

/** The Host-owned process boundary; Result Lane remains responsible for independently rereading the artifact. */
export async function executeCaptureWorker({ workerPath, source, vaultRoot, messageId, execution, evidencePath }) {
  if (typeof vaultRoot !== "string" || !vaultRoot) throw new Error("Host 必须向 capture Worker 显式传递 vault root");
  const { stdout } = await execFileAsync(process.execPath, [
    workerPath,
    "--capture", source.sourcePath,
    "--source-url", source.sourceUrl,
    "--source-material", source.sourceMaterial,
    "--vault-root", vaultRoot,
    "--message-id", messageId,
    "--task-id", execution.taskId,
    "--attempt-id", execution.attemptId,
    "--run-key", messageId,
    "--evidence", evidencePath,
    "--receipt", RECEIPT,
  ], { timeout: 240_000, maxBuffer: 2 * 1024 * 1024 });
  return JSON.parse(stdout);
}
