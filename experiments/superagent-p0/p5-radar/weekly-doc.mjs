import path from "node:path";

import { buildDailyDoc } from "./daily-doc.mjs";
import { buildDocumentAst } from "./document-model.mjs";
import { publishRadarSiteDigest } from "./site-digest.mjs";
import { openStore } from "./store.mjs";

/**
 * Weekly edition pipeline. It shares the daily article enrichment and public
 * site snapshot, but selects again from the full seven-day candidate window
 * instead of inheriting the daily exposure history. An empty week still
 * publishes an empty snapshot; the returned message is empty so the Host can
 * skip sending an empty notification.
 */
export async function buildWeeklyDoc({
  home,
  date,
  store = null,
  publicOrigin = "",
  proxy = "",
  windowDays = 7,
  maxItems = 8,
  limit = 200,
  client = null,
  model,
  ytDlp,
  timeoutMs,
  log = () => {},
  dependencies = {},
} = {}) {
  if (!home) throw new Error("周报缺少 home");
  if (!date) throw new Error("周报缺少 date");
  const {
    buildDailyDocImpl = buildDailyDoc,
    buildDocumentAstImpl = buildDocumentAst,
    publishImpl = publishRadarSiteDigest,
    openStoreImpl = openStore,
  } = dependencies;
  const ownsStore = !store;
  const activeStore = store || openStoreImpl({ file: path.join(home, "p5-radar.db") });
  try {
    const result = await buildDailyDocImpl({
      store: activeStore,
      home,
      date,
      proxy,
      windowDays,
      limit,
      maxItems,
      renderOnly: true,
      selection: "weekly",
      includePreviouslyShown: true,
      timeoutMs,
      log,
      ...(client ? { client } : {}),
      ...(model ? { model } : {}),
      ...(ytDlp ? { ytDlp } : {}),
    });
    const ast = buildDocumentAstImpl({
      date,
      entries: result.entries,
      totalItems: result.totalItems,
      edition: "weekly",
    });
    const published = await publishImpl({ home, publicOrigin, ast });
    return {
      ...published,
      ast,
      entries: result.entries,
      message: ast.details.length === 0 ? "" : published.message,
    };
  } finally {
    if (ownsStore) activeStore.close();
  }
}
