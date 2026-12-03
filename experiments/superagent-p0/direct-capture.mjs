import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { BrowserCaptureAdapter } from "../../packages/syno-core/browser-capture-adapter.mjs";
import { validatePublicUrl } from "../../packages/syno-core/intake.mjs";
import { assertValidSource } from "../../packages/syno-core/source-validity.mjs";
import { fetchArticleText } from "./p5-radar/article.mjs";

const DIRECT_SOURCE_MATERIAL = "verified-public-direct-snapshot";
const BROWSER_SOURCE_MATERIAL = "verified-public-browser-snapshot";
const SOURCE_MATERIALS = new Set([DIRECT_SOURCE_MATERIAL, BROWSER_SOURCE_MATERIAL]);

/** Freeze the exact Owner-supplied public URL before a capture Task exists. */
export async function prepareDirectCaptureSource({ home, messageId, sourceUrl: inputUrl, proxy = "", fetchArticle = fetchArticleText, browserCapture = null }) {
  assert.match(messageId, /^[A-Za-z0-9_-]{1,48}$/u, "直接收录消息 ID 不符合约束");
  const sourceUrl = validatePublicUrl(inputUrl);
  const directory = path.join(home, "capture-sources");
  const sourcePath = path.join(directory, `direct-${messageId}.md`);
  try {
    const existing = await fs.readFile(sourcePath, "utf8");
    const match = /^Source-URL: (https?:\/\/\S+)$/mu.exec(existing);
    const material = /^Source-Material: (\S+)$/mu.exec(existing)?.[1];
    if (match?.[1] !== sourceUrl || !SOURCE_MATERIALS.has(material)) {
      throw new Error("既有直接收录快照与当前 URL 或来源材料不匹配");
    }
    return { sourcePath, sourceUrl, sourceMaterial: material };
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  let fetchProxy = proxy;
  if (!fetchProxy) {
    try {
      const runtimeConfig = JSON.parse(await fs.readFile(path.join(home, "config.json"), "utf8"));
      fetchProxy = String(runtimeConfig.proxy || "");
    } catch {}
  }
  let fetched;
  let content;
  let sourceMaterial = DIRECT_SOURCE_MATERIAL;
  try {
    fetched = await fetchArticle(sourceUrl, { proxy: fetchProxy });
    content = String(fetched.text || fetched.content || fetched || "").trim();
    assertValidSource({ text: content, url: sourceUrl, truncated: fetched.truncated === true });
  } catch (error) {
    // Legacy proxy fetching reports its bounded short-content failure without an error code.
    if (error.code !== "SOURCE_VERIFICATION_REQUIRED" && error.message !== "正文为空或过短") throw error;
    const browser = browserCapture ?? new BrowserCaptureAdapter();
    const observation = await browser.capture({
      workflowId: `workflow-direct-${messageId.replaceAll("_", "-")}`,
      exactUrl: sourceUrl,
    });
    if (observation.status !== "completed") {
      const detail = String(observation.error?.message || "浏览器未返回可收录正文");
      throw Object.assign(new Error(`浏览器来源准备失败：${detail}`), {
        code: observation.error?.code || "BROWSER_CAPTURE_FAILED",
      });
    }
    content = String(observation.content || "").trim();
    sourceMaterial = BROWSER_SOURCE_MATERIAL;
    assertValidSource({
      text: content,
      url: observation.finalUrl || sourceUrl,
      truncated: observation.truncated === true,
    });
  }
  if (content.length < 200) throw new Error("公开正文不足，未创建收录 Task；请先对账来源");
  const snapshot = [
    `Source-URL: ${sourceUrl}`,
    `Source-Material: ${sourceMaterial}`,
    "",
    content,
    "",
  ].join("\n");
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(sourcePath, snapshot, { encoding: "utf8", mode: 0o600, flag: "wx" });
  return { sourcePath, sourceUrl, sourceMaterial };
}
