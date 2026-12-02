import { promises as fs } from "node:fs";
import path from "node:path";

import { DEFAULT_MODEL, createOpenCodeClient } from "./opencode.mjs";
import { summarizeArticle, summarizeVideoDoc } from "./article.mjs";
import { applyRadarReactions, ensurePreferences, loadRadarReactions, rankEntries, rankWeeklyEntries } from "./preferences.mjs";
import { historicalItemIds } from "./exposure.mjs";
import { translateFeedItems } from "./translate.mjs";
import { fetchTranscript } from "./youtube.mjs";

function fallbackSummary(item, error) {
  return {
    titleZh: item.title,
    summaryZh: item.summary || "资料不足。",
    points: [],
    whyZh: "",
    sourceStatus: `translation-fallback:${String(error?.message || error).slice(0, 120)}`,
  };
}

function isVideoItem(item) {
  return item.kind === "video" || /(?:youtube\.com|youtu\.be)/iu.test(item.url);
}

function hasInsufficientSummary(summary) {
  if (!summary) return true;
  const text = String(summary.summaryZh || "").trim();
  const status = String(summary.sourceStatus || "");
  return text.length < 20
    || /^资料不足/u.test(text)
    || text.startsWith("模型未返回可解析")
    || status.startsWith("feed-summary:")
    || status.includes("llm-parse-fallback");
}

export async function buildDailyDoc({
  store,
  home,
  date,
  proxy = "",
  configPath,
  stateFile = path.join(home, "feishu-doc.json"),
  client = null,
  model = DEFAULT_MODEL,
  ytDlp = process.env.P5_YTDLP || "yt-dlp",
  windowDays = 7,
  limit = 200,
  maxItems = 50,
  timeoutMs = 420_000,
  log = () => {},
  renderOnly = false,
  docPublisher,
  includePreviouslyShown = false,
  selection = "daily",
} = {}) {
  if (!store) throw new Error("每日文档缺少 store");
  if (!date) throw new Error("每日文档缺少 date");
  const weekly = selection === "weekly";
  // Anchor the window to the document's China date so a delayed render or a
  // same-week retry selects the same candidate range.
  const anchor = Date.parse(`${date}T00:00:00+08:00`);
  const since = new Date((Number.isFinite(anchor) ? anchor : Date.now()) - Number(windowDays) * 86_400_000).toISOString();
  const allItems = store.listItemsForDoc({ since, limit });
  const shown = includePreviouslyShown || weekly ? new Set() : await historicalItemIds({ home, date });
  const items = allItems.filter((item) => !shown.has(Number(item.item_id)));
  const cached = new Map();
  const pending = [];
  const videos = [];
  const articlesToEnrich = [];
  for (const item of items) {
    const summary = store.getArticleSummary(item.item_id);
    if (isVideoItem(item)) {
      if (summary && String(summary.sourceStatus || "").startsWith("transcript")) cached.set(item.item_id, summary);
      else videos.push(item);
    } else if (!hasInsufficientSummary(summary)) {
      cached.set(item.item_id, summary);
    } else {
      articlesToEnrich.push(item);
    }
  }

  const ownsClient = client === null;
  const needsModel = pending.length > 0 || videos.length > 0 || articlesToEnrich.length > 0;
  const openCode = client || (needsModel ? await createOpenCodeClient({ model }) : null);
  const budget = Number(timeoutMs);
  const deadline = Date.now() + (Number.isFinite(budget) && budget > 0 ? budget : 420_000);
  // Reserve 180s for a final 120s transcript fetch and cleanup before the Host's 600s kill.
  const budgetedClient = openCode ? {
    ...openCode,
    generate: async (options = {}) => {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error("日报生成时间预算已耗尽");
      return openCode.generate({ ...options, timeout: Math.max(1, Math.min(options.timeout ?? 180_000, remaining)) });
    },
  } : null;
  const generated = new Map();
  try {
    // Videos are deep-read automatically, independent of the old profile score.
    // A video without subtitles falls back to its feed summary.
    for (const item of videos) {
      if (Date.now() >= deadline) continue;
      const full = store.getItem(item.item_id) ?? item;
      let transcript = String(full.content || "");
      const hasTimestamps = /\[\d{1,2}:\d{2}(?::\d{2})?\]/u.test(transcript);
      // A previously confirmed missing transcript is not retried every render;
      // otherwise one subtitle-less video adds ~2 minutes to every document.
      const knownMissing = transcript.length < 200 && full.transcript_status === "missing";
      if (!knownMissing && (transcript.length < 200 || !hasTimestamps)) {
        try {
          const fetched = await fetchTranscript(item.url, { ytDlp, proxy });
          transcript = fetched.timedText || fetched.text || "";
          store.updateItemContent(item.item_id, { content: transcript, transcriptStatus: fetched.status });
          if (fetched.status !== "ok") {
            log("p5-video-transcript-missing", { itemId: item.item_id, status: fetched.status });
          }
        } catch (error) {
          log("p5-video-transcript-failed", { itemId: item.item_id, error: String(error?.message || error).slice(0, 200) });
        }
      } else if (knownMissing) {
        log("p5-video-transcript-skip-missing", { itemId: item.item_id });
      }
      if (transcript.length >= 200) {
        try {
          const summary = await summarizeVideoDoc({
            item,
            transcript,
            client: budgetedClient,
            model,
          });
          generated.set(item.item_id, summary);
          store.saveArticleSummary(item.item_id, {
            model: summary.model,
            titleZh: summary.titleZh,
            summaryZh: summary.summaryZh,
            points: summary.points,
            whyZh: summary.whyZh,
            sourceStatus: summary.sourceStatus,
          });
          continue;
        } catch (error) {
          log("p5-video-summary-failed", { itemId: item.item_id, error: String(error?.message || error).slice(0, 200) });
        }
      }
      pending.push(item);
    }

    // HF and some sources ship empty RSS descriptions. Enrich those articles
    // from their body via the proxy-backed curl fetcher instead of showing 资料不足.
    for (const item of articlesToEnrich) {
      if (Date.now() >= deadline) continue;
      try {
        const summary = await summarizeArticle({
          item: { ...item, source_name: item.source_name },
          client: budgetedClient,
          model,
          proxy,
        });
        generated.set(item.item_id, summary);
        store.saveArticleSummary(item.item_id, {
          model: summary.model,
          titleZh: summary.titleZh,
          summaryZh: summary.summaryZh,
          points: summary.points,
          whyZh: summary.whyZh,
          sourceStatus: summary.sourceStatus,
        });
      } catch (error) {
        log("p5-article-enrich-failed", { itemId: item.item_id, error: String(error?.message || error).slice(0, 200) });
        pending.push(item);
      }
    }

    if (pending.length && budgetedClient) {
      const results = await translateFeedItems({
        items: pending,
        client: budgetedClient,
        model,
        log,
      });
      for (const summary of results) {
        generated.set(summary.itemId, summary);
        store.saveArticleSummary(summary.itemId, {
          model: summary.model || `${model.providerID}/${model.id}`,
          titleZh: summary.titleZh,
          summaryZh: summary.summaryZh,
          points: summary.points,
          whyZh: summary.whyZh,
          sourceStatus: summary.sourceStatus,
        });
      }
    }

    const entries = items.map((item) => ({
      item,
      summary: cached.get(item.item_id) || generated.get(item.item_id) || fallbackSummary(item, new Error("未生成中文摘要")),
    }));
    const preferences = await ensurePreferences({ store, home });
    applyRadarReactions({ preferences, reactions: await loadRadarReactions(home), store });
    const rankedEntries = weekly
      ? rankWeeklyEntries(entries, preferences, { maxItems })
      : rankEntries(entries, preferences, { maxItems });
    const shortMessage = weekly
      ? [
        `本周 P5 信息雷达精选：${rankedEntries.length} 条（从近 ${windowDays} 天候选中重新选择）。`,
        "每日静默更新，每周一精选 8 条，无需补读。回复「跟进 日期 编号」创建真实收录任务，或「忽略 日期 编号」降低相关权重。",
      ].join("\n")
      : [
        `每日 P5 信息雷达静默更新：本次 ${rankedEntries.length} 条；每日静默采集，每周一精选 8 条，无需补读。`,
        "回复「跟进 日期 编号」创建真实收录任务，或「忽略 日期 编号」降低相关权重。",
      ].join("\n");
    if (renderOnly) return { entries: rankedEntries, itemCount: rankedEntries.length, totalItems: entries.length, candidateCount: allItems.length, message: shortMessage };

    const { createFeishuDailyDoc } = await import("./feishu-doc.mjs");
    const doc = await createFeishuDailyDoc({
      date,
      items: rankedEntries,
      configPath,
      stateFile,
      ...(docPublisher ? { publisher: docPublisher } : {}),
      log,
    });
    const manifestItems = rankedEntries.map((entry, index) => ({
      index: index + 1,
      itemId: entry.item.item_id,
      title: entry.item.title,
      titleZh: entry.summary.titleZh,
      publishedAt: entry.item.published_at,
      kind: entry.item.kind,
    }));
    const manifest = {
      date,
      link: doc.link,
      nodeToken: doc.nodeToken,
      docId: doc.docId,
      itemCount: doc.itemCount,
      unfiltered: true,
      windowDays,
      items: manifestItems,
      createdAt: new Date().toISOString(),
    };
    await fs.writeFile(path.join(home, `daily-doc-${date}.json`), JSON.stringify(manifest, null, 2), { encoding: "utf8", mode: 0o600 });
    // Numbering for 跟进/忽略 must follow this document's latest-first order.
    await fs.writeFile(path.join(home, `digest-${date}.json`), JSON.stringify({ date, items: manifestItems }, null, 2), { encoding: "utf8", mode: 0o600 });
    const message = `今日 P5 信息雷达已整理：${doc.link}\n${shortMessage}`;
    return { ...doc, entries: rankedEntries, totalItems: entries.length, message };
  } finally {
    if (ownsClient && openCode) await openCode.close();
  }
}
