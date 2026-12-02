import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { buildDailyDoc } from "../experiments/superagent-p0/p5-radar/daily-doc.mjs";
import { buildDocumentAst } from "../experiments/superagent-p0/p5-radar/document-model.mjs";
import { isSpotlightItem, rankWeeklyEntries } from "../experiments/superagent-p0/p5-radar/preferences.mjs";
import { publishRadarSiteDigest } from "../experiments/superagent-p0/p5-radar/site-digest.mjs";
import { buildWeeklyDoc } from "../experiments/superagent-p0/p5-radar/weekly-doc.mjs";

const WEEKLY_DATE = "2026-11-30";

async function fixture(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "p5-weekly-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  await fs.writeFile(path.join(home, "preferences.json"), JSON.stringify({
    version: 1,
    seededAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    topics: { "Harness / Agent 工程": 10 },
    sources: {},
    explicit: [],
  }));
  return home;
}

function item(id, { topics = [], score = 50, source = `source-${id}`, url = `https://example.com/${id}`, kind = "article", publishedAt } = {}) {
  return {
    item_id: id,
    title: `Fixture ${id}`,
    url,
    summary: `公开摘要 ${id}`,
    published_at: publishedAt || new Date(Date.now() - id * 60_000).toISOString(),
    kind,
    source_id: source,
    source_name: source,
    score,
    topics,
  };
}

function summaryFor(id) {
  return {
    model: "fixture",
    titleZh: `中文标题 ${id}`,
    summaryZh: "这是一段足够长的公开中文摘要，用于隔离测试，不需要调用外部模型。",
    points: [`要点 ${id}`],
    whyZh: "与项目相关",
    sourceStatus: "article",
  };
}

function fakeStore(items) {
  const summaries = new Map(items.map((entry) => [entry.item_id, summaryFor(entry.item_id)]));
  return {
    listItemsForDoc: ({ limit = 200 } = {}) => items.slice(0, limit),
    getArticleSummary: (itemId) => summaries.get(Number(itemId)) || null,
    saveArticleSummary: (itemId, value) => summaries.set(Number(itemId), value),
    getItem: (itemId) => items.find((entry) => entry.item_id === Number(itemId)) || null,
    listCandidates: () => [],
    getScore: () => null,
  };
}

async function markPreviouslyShown(home, ids, date = "2026-11-29") {
  await fs.writeFile(path.join(home, `daily-doc-${date}.json`), JSON.stringify({
    date,
    items: ids.map((itemId, index) => ({ itemId, index: index + 1 })),
  }));
}

test("weekly selection rebuilds from seven-day candidates already shown by daily manifests with 5+2+1 composition", async (t) => {
  const home = await fixture(t);
  const items = [
    item(1, { topics: ["Harness / Agent 工程"], score: 90 }),
    item(2, { topics: ["Harness / Agent 工程"], score: 89 }),
    item(3, { topics: ["Harness / Agent 工程"], score: 88 }),
    item(4, { topics: ["Harness / Agent 工程"], score: 87 }),
    item(5, { topics: ["Harness / Agent 工程"], score: 86 }),
    item(6, { topics: ["模型 / 前沿"], score: 40, source: "explore-1" }),
    item(7, { topics: ["模型 / 前沿"], score: 39, source: "explore-2" }),
    item(8, { topics: ["模型 / 前沿"], score: 38, source: "explore-3" }),
    item(9, { score: 10, source: "open-source", url: "https://github.com/example/agent-harness" }),
  ];
  await markPreviouslyShown(home, items.map((entry) => entry.item_id));
  const store = fakeStore(items);

  const daily = await buildDailyDoc({ store, home, date: WEEKLY_DATE, renderOnly: true });
  assert.equal(daily.entries.length, 0, "daily exposure history would hide all previously shown items");

  const result = await buildWeeklyDoc({
    store,
    home,
    date: WEEKLY_DATE,
    publicOrigin: "https://radar.example.com",
    windowDays: 7,
    maxItems: 8,
  });
  assert.equal(result.entries.length, 8);
  const byGroup = (group) => result.entries.filter((entry) => entry.group === group);
  assert.deepEqual(byGroup("preferred").map((entry) => entry.item.item_id), [1, 2, 3, 4, 5]);
  assert.deepEqual(byGroup("explore").map((entry) => entry.item.item_id), [6, 7]);
  assert.deepEqual(byGroup("spotlight").map((entry) => entry.item.item_id), [9]);
  assert.match(result.message, /本周 P5 信息雷达精选/u);
  assert.doesNotMatch(result.message, /未读/u);
  assert.doesNotMatch(result.message, /仍待阅读/u);
});

test("spotlight recognition covers video and public Git hosts and keeps the highest-priority candidate", () => {
  assert.equal(isSpotlightItem({ kind: "video", url: "https://example.com/talk" }), true);
  assert.equal(isSpotlightItem({ kind: "article", url: "https://github.com/example/repo" }), true);
  assert.equal(isSpotlightItem({ kind: "article", url: "https://gitlab.com/example/repo" }), true);
  assert.equal(isSpotlightItem({ kind: "article", url: "https://codeberg.org/example/repo" }), true);
  assert.equal(isSpotlightItem({ kind: "article", url: "https://example.com/blog" }), false);
  const entries = [
    { item: item(51, { score: 20, url: "https://example.com/talk", kind: "video" }), summary: summaryFor(51) },
    { item: item(52, { score: 50, url: "https://gitlab.com/example/repo" }), summary: summaryFor(52) },
    { item: item(53, { score: 80, url: "https://codeberg.org/example/repo" }), summary: summaryFor(53) },
  ];
  const ranked = rankWeeklyEntries(entries, { topics: {}, sources: {}, explicit: [], seededAt: "x" });
  assert.deepEqual(ranked.filter((entry) => entry.group === "spotlight").map((entry) => entry.item.item_id), [53]);
});

test("weekly selection fills without a spotlight and never fabricates missing candidates", async (t) => {
  const home = await fixture(t);
  const items = Array.from({ length: 8 }, (_, index) => item(index + 1, { score: 80 - index }));
  await markPreviouslyShown(home, items.map((entry) => entry.item_id));
  const store = fakeStore(items);
  const result = await buildWeeklyDoc({ store, home, date: WEEKLY_DATE, publicOrigin: "https://radar.example.com", maxItems: 8 });
  assert.equal(result.entries.length, 8);
  assert.equal(result.entries.filter((entry) => entry.group === "preferred").length, 5);
  assert.equal(result.entries.filter((entry) => entry.group === "explore").length, 2);
  assert.equal(result.entries.filter((entry) => entry.group === "spotlight").length, 0);
  assert.equal(result.entries.filter((entry) => entry.group === "rest").length, 1);

  const sparseHome = await fixture(t);
  const sparse = [item(21, { score: 70 }), item(22, { score: 60 }), item(23, { score: 50 })];
  const sparseStore = fakeStore(sparse);
  const smaller = await buildWeeklyDoc({ store: sparseStore, home: sparseHome, date: WEEKLY_DATE, publicOrigin: "https://radar.example.com", maxItems: 8 });
  assert.equal(smaller.entries.length, 3, "candidate shortage reduces the weekly edition instead of inventing items");
  assert.equal(smaller.entries.filter((entry) => entry.group === "preferred").length, 3);
});

test("empty weekly editions publish an empty snapshot but return no notification text", async (t) => {
  const home = await fixture(t);
  const result = await buildWeeklyDoc({
    store: fakeStore([]),
    home,
    date: WEEKLY_DATE,
    publicOrigin: "https://radar.example.com",
    maxItems: 8,
  });
  assert.equal(result.message, "");
  assert.equal(result.ast.edition, "weekly");
  assert.equal(result.ast.details.length, 0);
  const manifest = JSON.parse(await fs.readFile(path.join(home, `daily-doc-${WEEKLY_DATE}.json`), "utf8"));
  const snapshot = JSON.parse(await fs.readFile(path.join(home, `radar-day-${WEEKLY_DATE}.json`), "utf8"));
  assert.equal(manifest.edition, "weekly");
  assert.equal(manifest.itemCount, 0);
  assert.equal(snapshot.items.length, 0);
});

test("weekly manifest, digest and site snapshot keep one continuous numbering map", async (t) => {
  const home = await fixture(t);
  const items = [item(31, { score: 80 }), item(32, { score: 70 }), item(33, { score: 60 })];
  const result = await buildWeeklyDoc({
    store: fakeStore(items),
    home,
    date: WEEKLY_DATE,
    publicOrigin: "https://radar.example.com",
    maxItems: 8,
  });
  const manifest = JSON.parse(await fs.readFile(path.join(home, `daily-doc-${WEEKLY_DATE}.json`), "utf8"));
  const digest = JSON.parse(await fs.readFile(path.join(home, `digest-${WEEKLY_DATE}.json`), "utf8"));
  const snapshot = JSON.parse(await fs.readFile(path.join(home, `radar-day-${WEEKLY_DATE}.json`), "utf8"));
  const expected = result.entries.map((entry, index) => ({ index: index + 1, itemId: entry.item.item_id }));
  assert.deepEqual(manifest.items.map(({ index, itemId }) => ({ index, itemId })), expected);
  assert.deepEqual(digest.items.map(({ index, itemId }) => ({ index, itemId })), expected);
  assert.deepEqual(snapshot.items.map(({ index, itemId }) => ({ index, itemId })), expected);
  assert.deepEqual(snapshot.items.map((entry) => entry.index), [1, 2, 3]);
});

test("site digest weekly edition uses details over stale redundant ast.items and labels the spotlight group", async (t) => {
  const home = await fixture(t);
  const entries = [
    {
      item: item(41, { score: 90 }),
      summary: summaryFor(41),
      group: "preferred",
      groupReason: "偏好优先",
    },
    {
      item: item(42, { score: 10, url: "https://gitlab.com/example/harness" }),
      summary: summaryFor(42),
      group: "spotlight",
      groupReason: "开源项目",
    },
  ];
  const ast = buildDocumentAst({ date: WEEKLY_DATE, entries, edition: "weekly" });
  ast.items = [{ index: 99, itemId: 999 }];
  assert.match(ast.title, /本周精选/u);
  assert.ok(ast.blocks.some((block) => block.type === "paragraph" && block.text.includes("每周一精选")));
  assert.ok(ast.blocks.some((block) => block.type === "heading" && block.text.includes("开源 / 视频精选")));
  const published = await publishRadarSiteDigest({ home, publicOrigin: "https://radar.example.com", ast });
  assert.equal(published.manifest.edition, "weekly");
  assert.deepEqual(published.manifest.items.map((entry) => entry.itemId), [41, 42]);
  assert.deepEqual(published.manifest.items.map((entry) => entry.index), [1, 2]);
  assert.match(published.message, /本周 P5 信息雷达精选/u);
  assert.doesNotMatch(published.message, /未读/u);
});
