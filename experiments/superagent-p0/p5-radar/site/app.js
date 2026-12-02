const $ = (id) => document.getElementById(id);
const state = { view: "today", date: "", q: "", items: [], current: null, days: [], growth: null, polymarket: null, loading: 0 };
const labels = { today: "今日雷达", all: "历史雷达", read: "已阅归档", followed: "跟进记录", ignored: "已忽略", github: "GitHub 增长", skill: "Skill 增长", polymarket: "Polymarket 观察" };
const newsDeck = "每日静默更新，每周一精选 8 条。无需补读。";
const number = new Intl.NumberFormat("zh-CN");
const compactNumber = new Intl.NumberFormat("zh-CN", { notation: "compact", maximumFractionDigits: 1 });
const isGrowthView = () => ["github", "skill"].includes(state.view);
const isPolymarketView = () => state.view === "polymarket";
let toastTimer;
let searchTimer;
let listScroll = 0;

function toast(message) {
  clearTimeout(toastTimer);
  $("toast").textContent = message;
  $("toast").classList.add("is-visible");
  toastTimer = setTimeout(() => $("toast").classList.remove("is-visible"), 2400);
}

async function request(url, options) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json", ...options?.headers }, ...options });
  if (response.status === 401) { location.href = "/login"; throw new Error("需要登录"); }
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || "请求失败");
  return value;
}

function params() {
  const value = new URLSearchParams({ view: state.view });
  if (state.date) value.set("date", state.date);
  if (state.q) value.set("q", state.q);
  return value;
}

function syncUrl({ item = null, push = false } = {}) {
  const url = new URL(location.href);
  for (const key of ["view", "date", "q", "item", "itemDate", "repo", "market"]) url.searchParams.delete(key);
  for (const [key, value] of params()) url.searchParams.set(key, value);
  if (item?.isGrowth) url.searchParams.set("repo", item.repoKey);
  else if (item?.isPolymarket) url.searchParams.set("market", item.marketKey);
  else if (item) { url.searchParams.set("item", item.itemId); url.searchParams.set("itemDate", item.date); }
  history[push ? "pushState" : "replaceState"]({ scroll: listScroll }, "", url);
}

function formatDate(value, withTime = false) {
  if (!value) return "日期未知";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", month: "long", day: "numeric", ...(withTime ? { hour: "2-digit", minute: "2-digit", hour12: false } : {}) }).format(date);
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function isUnread(item) { return !item.readAt && (!item.legacy || Boolean(item.unreadAt)); }
function isCurrent(item) { return state.current && !state.current.isGrowth && item.itemId === state.current.itemId && item.date === state.current.date; }
function syncListSelection() {
  for (const node of $("reading-list").children) {
    if (node.dataset.repo || node.dataset.market) continue;
    const item = state.items.find((candidate) => String(candidate.itemId) === node.dataset.itemId);
    node.classList.toggle("is-current", Boolean(item && isCurrent(item)));
  }
}

function followLabel(follow) {
  return {
    pending: "待收录", running: "收录处理中", captured: "已收录", failed: "收录失败",
    marked: "已收藏 · 待处理", followed: "已标记跟进", ignored: "已忽略", none: "",
  }[follow?.status] || "";
}

function renderGrowth() {
  const snapshot = state.growth;
  $("page-title").textContent = labels[state.view];
  $("issue-date").textContent = snapshot ? `${snapshot.date}${snapshot.stale ? " · 陈旧快照" : ""}` : "尚未采集";
  $("day-deck").textContent = state.view === "github" ? "看真实窗口增量，不把累计 Star 误当增长。连续在榜只更新版本，不产生未读。" : "在明确候选池内寻找 Skill 仓库的 24 小时关注度变化，不自动安装或执行任何 Skill。";
  $("list-heading").textContent = "增长榜单";
  $("result-count").textContent = `${state.items.length} 个项目`;
  $("tools").hidden = true;
  $("bulk-bar").hidden = true;
  $("growth-meta").hidden = !snapshot;
  if (snapshot) {
    $("growth-coverage").textContent = snapshot.coverage;
    $("growth-source").textContent = `数据日期：${snapshot.source?.sourceDate || snapshot.date} · 获取于 ${formatDate(snapshot.source?.fetchedAt, true)}${snapshot.stale ? " · 最近更新失败，展示最近好快照" : ""}`;
    $("growth-attribution").textContent = `${snapshot.attribution.label} ↗`;
    $("growth-attribution").href = snapshot.attribution.url;
    $("growth-license").textContent = `${snapshot.attribution.license} ↗`;
    $("growth-license").href = snapshot.attribution.licenseUrl;
    $("growth-license").hidden = false;
  }
  const list = $("reading-list");
  list.replaceChildren();
  $("status").hidden = state.items.length > 0;
  if (!state.items.length) $("status").textContent = "尚未生成榜单。请运行 pnpm p5:growth 后刷新。";
  for (const item of state.items) {
    const growth = item.growth;
    const li = element("li", "reading-item growth-item");
    li.dataset.repo = item.repoKey;
    li.append(element("span", "item-index", String(item.index).padStart(2, "0")));
    const body = element("div", "item-body");
    body.append(element("p", "item-source", `${state.view === "github" ? "AI / Agent · 7 日" : "Skill · 24 小时"} · ${item.date}`));
    const button = element("button", "item-title-button");
    button.type = "button";
    button.setAttribute("aria-label", `查看项目：${item.repoKey}`);
    button.append(element("span", "item-title", item.repoKey));
    button.addEventListener("click", () => openItem(item, true));
    body.append(button);
    if (item.summary) body.append(element("p", "item-summary", item.summary));
    const footer = element("div", "item-footer");
    footer.append(element("span", "growth-delta", `+${number.format(growth.gained)} Star`));
    footer.append(element("span", "", `总计 ${number.format(growth.stars)}`));
    if (state.view === "github") footer.append(element("span", "", `日均 ${number.format(growth.perDay)}`));
    else if (growth.pushedAt) footer.append(element("span", "", `推送 ${growth.pushedAt.slice(0, 10)}`));
    body.append(footer);
    li.append(body);
    list.append(li);
  }
}

function pricePercent(value) {
  return `${(Number(value) * 100).toFixed(1)}%`;
}

function priceChange(value) {
  if (value === null || value === undefined || value === "" || !Number.isFinite(Number(value))) return "24h 变化未知";
  const points = Number(value) * 100;
  return `24h ${points > 0 ? "+" : ""}${points.toFixed(1)} 个百分点`;
}

function renderPolymarket() {
  const snapshot = state.polymarket;
  $("page-title").textContent = labels.polymarket;
  $("issue-date").textContent = snapshot ? `${snapshot.date}${snapshot.stale ? " · 陈旧快照" : ""}` : "尚未采集";
  $("day-deck").textContent = "观察预测市场的价格与成交变化。它只反映交易行为，不是事实概率或投资建议。";
  $("list-heading").textContent = "市场观察";
  $("result-count").textContent = `${state.items.length} 个市场`;
  $("tools").hidden = true;
  $("bulk-bar").hidden = true;
  $("growth-meta").hidden = !snapshot;
  if (snapshot) {
    $("growth-coverage").textContent = snapshot.coverage;
    $("growth-source").textContent = `获取于 ${formatDate(snapshot.source?.fetchedAt, true)}${snapshot.stale ? " · 最近更新失败，展示最近好快照" : ""}`;
    $("growth-attribution").textContent = `${snapshot.attribution.label} ↗`;
    $("growth-attribution").href = snapshot.attribution.url;
    $("growth-license").hidden = true;
  }
  const list = $("reading-list");
  list.replaceChildren();
  $("status").hidden = state.items.length > 0;
  if (!state.items.length) $("status").textContent = "尚未生成市场快照。";
  for (const item of state.items) {
    const market = item.market;
    const li = element("li", "reading-item");
    li.dataset.market = item.marketKey;
    li.append(element("span", "item-index", String(item.index).padStart(2, "0")));
    const body = element("div", "item-body");
    body.append(element("p", "item-source", `预测市场 · 24 小时 · ${item.date}`));
    const button = element("button", "item-title-button");
    button.type = "button";
    button.setAttribute("aria-label", `查看市场：${item.title}`);
    button.append(element("span", "item-title", item.title));
    button.addEventListener("click", () => openItem(item, true));
    body.append(button);
    if (market.event?.title && market.event.title !== market.question) body.append(element("p", "item-summary", market.event.title));
    const footer = element("div", "item-footer");
    footer.append(element("span", "growth-delta", `YES ${pricePercent(market.yesPrice)}`));
    footer.append(element("span", "", priceChange(market.oneDayPriceChange)));
    footer.append(element("span", "", `24h 成交 ${compactNumber.format(market.volume24hr)}`));
    body.append(footer);
    li.append(body);
    list.append(li);
  }
}

function render() {
  if (isPolymarketView()) return renderPolymarket();
  if (isGrowthView()) return renderGrowth();
  $("tools").hidden = false;
  $("growth-meta").hidden = true;
  $("list-heading").textContent = "阅读清单";
  $("day-deck").textContent = newsDeck;
  $("page-title").textContent = state.date ? `${state.date.slice(5).replace("-", "月")}日` : labels[state.view];
  const latest = state.days[0]?.date;
  $("issue-date").textContent = state.date || latest || "暂无日报";
  $("result-count").textContent = `${state.items.length} 条${state.q ? ` · “${state.q}”` : ""}`;
  $("bulk-bar").hidden = !state.items.length || ["ignored", "followed"].includes(state.view);
  $("read-page").hidden = state.view === "read" || !state.items.some(isUnread);
  $("undo-page").hidden = state.view !== "read";
  const list = $("reading-list");
  list.replaceChildren();
  $("status").hidden = state.items.length > 0;
  if (!state.items.length) $("status").textContent = state.q ? "没有匹配的内容，换个关键词试试。" : state.view === "today" ? "今天没有新增。历史内容仍可在上方查找。" : "这里还没有内容。";
  for (const item of state.items) {
    const li = element("li", `reading-item${item.readAt ? " is-read" : ""}${isCurrent(item) ? " is-current" : ""}`);
    li.dataset.itemId = item.itemId;
    li.append(element("span", "item-index", String(item.index).padStart(2, "0")));
    const body = element("div", "item-body");
    body.append(element("p", "item-source", `${item.source || "未知来源"} · ${item.date}`));
    const button = element("button", "item-title-button");
    button.type = "button";
    button.setAttribute("aria-label", `查看：${item.titleZh || item.title}`);
    button.append(element("span", "item-title", item.titleZh || item.title));
    button.addEventListener("click", () => openItem(item, true));
    body.append(button);
    if (item.summary) body.append(element("p", "item-summary", item.summary));
    const footer = element("div", "item-footer");
    footer.append(element("span", "", item.kind === "video" ? "视频" : "文章"));
    footer.append(element("span", "", formatDate(item.publishedAt)));
    if (item.readAt) footer.append(element("span", "read-mark", "已阅"));
    if (item.reaction) footer.append(element("span", `reaction-mark${item.reaction === "dislike" ? " is-dislike" : ""}`, item.reaction === "like" ? "已点赞" : "已点踩"));
    const follow = followLabel(item.follow);
    if (follow) footer.append(element("span", "follow-mark", follow));
    body.append(footer);
    li.append(body);
    list.append(li);
  }
}

function setLoading(active) {
  $("list-loading").hidden = !active;
  if (active) $("reading-list").setAttribute("aria-busy", "true");
  else $("reading-list").removeAttribute("aria-busy");
}

async function load() {
  const generation = ++state.loading;
  setLoading(true);
  const hasContent = state.items.length > 0;
  $("status").hidden = hasContent;
  if (!hasContent) $("status").textContent = isPolymarketView() ? "正在读取市场快照…" : isGrowthView() ? "正在读取增长榜…" : "正在读取真实日报…";
  try {
    if (isPolymarketView()) {
      const query = new URLSearchParams();
      if (state.date) query.set("date", state.date);
      const value = await request(`/api/polymarket?${query}`);
      if (generation !== state.loading) return;
      state.growth = null;
      state.polymarket = value.polymarket;
      state.items = (value.polymarket?.items || []).map((item) => ({
        ...item,
        isPolymarket: true,
        marketKey: item.id,
        itemId: null,
        date: value.polymarket.date,
        source: value.polymarket.title,
        title: item.question,
        titleZh: item.question,
        market: item,
      }));
    } else if (isGrowthView()) {
      const query = new URLSearchParams({ board: state.view });
      if (state.date) query.set("date", state.date);
      const value = await request(`/api/growth?${query}`);
      if (generation !== state.loading) return;
      state.growth = value.growth;
      state.polymarket = null;
      state.items = (value.growth?.items || []).map((item) => ({
        ...item,
        isGrowth: true,
        repoKey: item.repo,
        itemId: null,
        date: value.growth.date,
        source: value.growth.title,
        title: item.repo,
        titleZh: item.repo,
        summary: item.analysis?.summary || item.description || "资料不足。",
        points: item.analysis?.points || [],
        why: item.analysis?.why || "",
        growth: item,
      }));
    } else {
      const value = await request(`/api/items?${params()}`);
      if (generation !== state.loading) return;
      state.growth = null;
      state.polymarket = null;
      state.items = value.items;
    }
    render();
    if (state.current) {
      const fresh = state.items.find((item) => isPolymarketView()
        ? item.marketKey === state.current.marketKey
        : isGrowthView()
          ? item.repoKey === state.current.repoKey
          : item.itemId === state.current.itemId && item.date === state.current.date);
      if (fresh) state.current = fresh;
      fillDetail();
    }
  } catch (error) {
    if (generation !== state.loading) return;
    state.items = [];
    $("reading-list").replaceChildren();
    $("status").hidden = false;
    $("status").textContent = `${error.message}。请稍后重试。`;
  } finally {
    if (generation === state.loading) setLoading(false);
  }
}

function command(item) { return `跟进 ${item.date} ${item.index}`; }

function fillSourceEvidence(evidence) {
  $("detail-evidence").hidden = !evidence;
  $("detail-evidence-text").textContent = evidence?.text || "";
  const links = $("detail-evidence-links");
  links.replaceChildren();
  for (const link of evidence?.links || []) {
    const anchor = element("a", "", `${link.source} · ${link.title} ↗`);
    anchor.href = link.url;
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    links.append(anchor);
  }
}

function fillGrowthDetail(item) {
  fillSourceEvidence(null);
  const growth = item.growth;
  const analysis = growth.analysis || {};
  const windowLabel = state.view === "github" ? "近 7 日" : "近 24 小时";
  $("detail-number").textContent = `NO. ${String(item.index).padStart(2, "0")} · ${windowLabel}`;
  $("detail-source").textContent = `${labels[state.view]} · ${item.date}`;
  $("detail-title").textContent = item.repoKey;
  $("detail-original-title").textContent = "";
  $("detail-meta").textContent = `${windowLabel} +${number.format(growth.gained)} Star · 总计 ${number.format(growth.stars)} Star`;
  $("detail-read-state").hidden = true;
  $("detail-summary").textContent = analysis.summary || item.summary || "资料不足。";
  const points = $("detail-points");
  points.replaceChildren();
  for (const point of analysis.points || []) points.append(element("li", "", point));
  $("points-section").hidden = !(analysis.points || []).length;
  $("why-section").hidden = !analysis.why;
  $("detail-why").textContent = analysis.why || "";
  const evidence = analysis.status === "generated"
    ? `公开 README 分析 · ${analysis.model || "分析模型"} · SHA-256 ${analysis.readmeSha256 || "未知"}`
    : "公开元数据分析 · 未运行外部模型";
  $("detail-scope").textContent = `${evidence}。${analysis.limitations || ""}${state.growth ? ` 覆盖范围：${state.growth.coverage}` : ""}`;
  $("original-link").href = growth.url;
  $("original-link").textContent = "打开 GitHub 项目 ↗";
  $("follow-command").hidden = true;
  $("reading-actions").hidden = true;
}

function fillPolymarketDetail(item) {
  fillSourceEvidence(null);
  const market = item.market;
  $("detail-number").textContent = `NO. ${String(item.index).padStart(2, "0")} · 24 小时`;
  $("detail-source").textContent = `${labels.polymarket} · ${item.date}`;
  $("detail-title").textContent = market.question;
  $("detail-original-title").textContent = market.event?.title && market.event.title !== market.question ? market.event.title : "";
  $("detail-meta").textContent = `YES ${pricePercent(market.yesPrice)} · ${priceChange(market.oneDayPriceChange)}`;
  $("detail-read-state").hidden = true;
  $("detail-summary").textContent = `当前 YES 市场价格为 ${pricePercent(market.yesPrice)}。${priceChange(market.oneDayPriceChange)}。价格反映交易行为，不代表事件一定会或不会发生。`;
  const points = $("detail-points");
  points.replaceChildren();
  points.append(element("li", "", `过去 24 小时成交量：${compactNumber.format(market.volume24hr)}。`));
  points.append(element("li", "", `报告流动性：${Number.isFinite(market.liquidity) ? compactNumber.format(market.liquidity) : "未知"}。`));
  if (market.endDate) points.append(element("li", "", `市场预计结束时间：${formatDate(market.endDate, true)}。`));
  $("points-section").hidden = false;
  $("why-section").hidden = true;
  $("detail-why").textContent = "";
  $("detail-scope").textContent = `${state.polymarket?.coverage || "预测市场观察"} 数据来自公开只读 Gamma API；本页面不下单、不连接钱包。`;
  $("original-link").href = market.url;
  $("original-link").textContent = "打开 Polymarket 市场 ↗";
  $("follow-command").hidden = true;
  $("reading-actions").hidden = true;
}

function fillDetail() {
  const item = state.current;
  if (!item) return;
  if (item.isPolymarket) return fillPolymarketDetail(item);
  if (item.isGrowth) return fillGrowthDetail(item);
  $("follow-command").hidden = false;
  $("reading-actions").hidden = false;
  $("original-link").textContent = "阅读原文 ↗";
  $("detail-number").textContent = `NO. ${String(item.index).padStart(2, "0")} · ${item.date}`;
  $("detail-source").textContent = item.source || "未知来源";
  $("detail-title").textContent = item.titleZh || item.title;
  $("detail-original-title").textContent = item.title && item.title !== item.titleZh ? item.title : "";
  $("detail-meta").textContent = `${item.kind === "video" ? "视频" : "文章"} · ${formatDate(item.publishedAt, true)}`;
  $("detail-read-state").hidden = !item.readAt;
  $("detail-summary").textContent = item.summary || "资料不足。";
  const points = $("detail-points");
  points.replaceChildren();
  for (const point of item.points || []) points.append(element("li", "", point));
  $("points-section").hidden = !(item.points || []).length;
  $("why-section").hidden = !item.why;
  $("detail-why").textContent = item.why || "";
  $("detail-scope").textContent = `资料范围：${item.sourceStatus || "源摘要"}`;
  fillSourceEvidence(item.sourceEvidence);
  $("original-link").href = item.url;
  $("follow-text").textContent = command(item);
  const marked = item.follow?.status === "marked" && !item.follow?.taskId;
  $("follow-status").textContent = marked ? "已收藏，待管家处理，尚未创建收录任务；再次点击可取消收藏" : followLabel(item.follow);
  $("read-toggle").textContent = item.readAt ? "标为未读" : "标为已阅";
  $("read-toggle").setAttribute("aria-pressed", String(Boolean(item.readAt)));
  $("read-toggle").disabled = false;
  for (const [id, reaction, activeLabel] of [["like-toggle", "like", "已点赞"], ["dislike-toggle", "dislike", "已点踩"]]) {
    const active = item.reaction === reaction;
    $(id).textContent = active ? activeLabel : reaction === "like" ? "点赞" : "点踩";
    $(id).setAttribute("aria-pressed", String(active));
    $(id).disabled = false;
  }
  $("favorite-toggle").textContent = item.follow?.taskId ? followLabel(item.follow) : marked ? "取消收藏" : "收藏";
  $("favorite-toggle").setAttribute("aria-pressed", String(Boolean(marked)));
  $("favorite-toggle").disabled = Boolean(item.follow?.taskId);
}

function setDetailExpanded(expanded, restoreFocus = true) {
  const pane = $("detail-pane");
  const button = $("expand-detail");
  pane.classList.toggle("is-expanded", expanded);
  document.body.style.overflow = expanded || matchMedia("(max-width: 799px)").matches ? "hidden" : "";
  button.setAttribute("aria-pressed", String(expanded));
  button.textContent = expanded ? "退出全屏" : "全屏阅读";
  if (expanded) {
    pane.setAttribute("role", "dialog");
    pane.setAttribute("aria-modal", "true");
    $("detail-title").focus({ preventScroll: true });
  } else {
    pane.removeAttribute("role");
    pane.removeAttribute("aria-modal");
    if (state.current && !matchMedia("(max-width: 799px)").matches) {
      window.scrollTo({ top: document.querySelector(".workspace").offsetTop, behavior: "instant" });
    }
    if (restoreFocus) button.focus({ preventScroll: true });
  }
}

function openItem(item, push) {
  if (push) listScroll = window.scrollY;
  state.current = item;
  syncListSelection();
  setDetailExpanded(false, false);
  fillDetail();
  $("detail-pane").hidden = false;
  $("detail-pane").classList.add("is-open");
  const mobile = matchMedia("(max-width: 799px)").matches;
  document.body.style.overflow = mobile ? "hidden" : "";
  if (!mobile) window.scrollTo({ top: document.querySelector(".workspace").offsetTop, behavior: "instant" });
  $("detail-scroll").scrollTop = 0;
  syncUrl({ item, push });
  $("detail-title").setAttribute("tabindex", "-1");
  if (push && mobile) $("detail-title").focus({ preventScroll: true });
}

function closeDetail(useHistory = false) {
  if (!state.current) return;
  const url = new URL(location.href);
  if (useHistory && (url.searchParams.has("item") || url.searchParams.has("repo") || url.searchParams.has("market"))) { history.back(); return; }
  state.current = null;
  syncListSelection();
  setDetailExpanded(false, false);
  $("detail-pane").hidden = true;
  document.body.style.overflow = "";
  syncUrl();
  requestAnimationFrame(() => window.scrollTo({ top: listScroll, behavior: "instant" }));
}

async function markRead(itemIds, read) {
  setActionBusy(true);
  try {
    const result = await request("/api/read", { method: "POST", body: JSON.stringify({ itemIds, read }) });
    const ids = new Set(itemIds);
    state.items = state.items.map((item) => ids.has(item.itemId)
      ? { ...item, readAt: read ? (item.readAt || result.at) : null }
      : item);
    if (state.current && ids.has(state.current.itemId)) {
      state.current = { ...state.current, readAt: read ? (state.current.readAt || result.at) : null };
    }
    render();
    await loadSummary();
    toast(read ? `已将 ${itemIds.length} 条标为已阅` : `已恢复 ${itemIds.length} 条为未读`);
  } catch (error) { toast(error.message); }
  finally { fillDetail(); }
}

async function copyFollow() {
  if (!state.current) return;
  const text = command(state.current);
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = element("textarea");
    area.value = text;
    document.body.append(area);
    area.select();
    document.execCommand("copy");
    area.remove();
  }
  toast("已复制，请粘贴到飞书发送");
}

function setActionBusy(busy) {
  for (const id of ["read-toggle", "like-toggle", "dislike-toggle", "favorite-toggle"]) $(id).disabled = busy;
}

async function markReaction(reaction) {
  if (!state.current) return;
  const itemId = state.current.itemId;
  const next = state.current.reaction === reaction ? null : reaction;
  setActionBusy(true);
  try {
    const result = await request("/api/reaction", { method: "POST", body: JSON.stringify({ itemId, reaction: next }) });
    state.items = state.items.map((item) => item.itemId === itemId ? { ...item, reaction: result.reaction, readAt: result.readAt } : item);
    if (state.current?.itemId === itemId) {
      state.current = { ...state.current, reaction: result.reaction, readAt: result.readAt };
    }
    render();
    toast(next === "like" ? "已点赞并标为已读" : next === "dislike" ? "已点踩并标为已读" : "已取消反应，保留已读状态");
  } catch (error) {
    toast(error.message);
  } finally {
    if (state.current?.itemId === itemId) fillDetail();
  }
}

async function markFollow() {
  if (!state.current) return;
  const itemId = state.current.itemId;
  const marked = !(state.current.follow?.status === "marked" && !state.current.follow?.taskId);
  $("favorite-toggle").disabled = true;
  try {
    const result = await request("/api/follow", { method: "POST", body: JSON.stringify({ itemId, marked }) });
    const follow = result.follow ?? { status: "none" };
    state.items = state.items.map((item) => item.itemId === itemId ? { ...item, follow } : item);
    if (state.current?.itemId === itemId) {
      state.current = { ...state.current, follow };
      fillDetail();
    }
    render();
    if (follow.taskId) toast(`已有真实任务：${followLabel(follow)}，未覆盖任务状态`);
    else if (follow.status === "marked") toast("已收藏，待管家处理");
    else if (follow.status === "none") toast("已取消收藏");
    else toast(`状态已更新：${followLabel(follow)}`);
  } catch (error) {
    if (state.current?.itemId === itemId) fillDetail();
    toast(error.message);
  }
}

async function loadSummary() {
  const value = await request("/api/summary");
  state.days = value.days;
  const alerts = value.alerts || [];
  $("alerts").hidden = !alerts.length;
  const alertList = $("alerts-list");
  alertList.replaceChildren();
  for (const alert of alerts) {
    const item = element("li");
    item.append(element("strong", "", alert.label));
    item.append(element("span", "", `${alert.message}${alert.at ? ` · ${formatDate(alert.at, true)}` : ""}`));
    alertList.append(item);
  }
  if (!state.date && !isGrowthView() && !isPolymarketView()) $("issue-date").textContent = state.days[0]?.date || "暂无日报";
  const select = $("history-select");
  const selected = state.date;
  select.replaceChildren(element("option", "", "全部历史"));
  select.firstChild.value = "";
  for (const day of state.days) {
    const option = element("option", "", `${day.date} · ${day.itemCount} 条`);
    option.value = day.date;
    select.append(option);
  }
  select.value = selected;
}

for (const button of document.querySelectorAll("[data-view]")) {
  button.addEventListener("click", () => {
    state.view = button.dataset.view;
    state.date = "";
    state.q = "";
    $("search-input").value = "";
    closeDetail();
    for (const peer of document.querySelectorAll("[data-view]")) {
      if (peer === button) peer.setAttribute("aria-current", "page");
      else peer.removeAttribute("aria-current");
    }
    syncUrl({ push: true });
    load();
  });
}

$("search-input").addEventListener("input", (event) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { state.q = event.target.value.trim(); syncUrl(); load(); }, 250);
});
$("history-select").addEventListener("change", (event) => {
  state.date = event.target.value;
  if (state.date) state.view = "all";
  closeDetail();
  syncUrl({ push: true });
  load();
});
$("close-detail").addEventListener("click", () => closeDetail(true));
$("read-toggle").addEventListener("click", () => state.current && markRead([state.current.itemId], !state.current.readAt));
$("like-toggle").addEventListener("click", () => markReaction("like"));
$("dislike-toggle").addEventListener("click", () => markReaction("dislike"));
$("read-page").addEventListener("click", () => markRead(state.items.filter(isUnread).map((item) => item.itemId), true));
$("undo-page").addEventListener("click", () => markRead(state.items.filter((item) => item.readAt).map((item) => item.itemId), false));
$("copy-follow").addEventListener("click", copyFollow);
$("favorite-toggle").addEventListener("click", markFollow);
$("expand-detail").addEventListener("click", () => setDetailExpanded(!$("detail-pane").classList.contains("is-expanded")));
$("theme-toggle").addEventListener("click", () => {
  const dark = document.documentElement.dataset.theme === "dark";
  document.documentElement.dataset.theme = dark ? "light" : "dark";
  localStorage.setItem("p5-radar-theme", dark ? "light" : "dark");
});
document.addEventListener("keydown", (event) => {
  const expanded = $("detail-pane").classList.contains("is-expanded");
  if (event.key === "Escape") {
    if (expanded) setDetailExpanded(false);
    else closeDetail(true);
    return;
  }
  if (event.key !== "Tab" || !expanded) return;
  const focusable = [...$("detail-pane").querySelectorAll("button:not(:disabled), a[href], input, select, [tabindex='0']")]
    .filter((node) => node.getClientRects().length > 0 && getComputedStyle(node).visibility !== "hidden");
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable.at(-1);
  if (event.shiftKey && (document.activeElement === first || !focusable.includes(document.activeElement))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (document.activeElement === last || !focusable.includes(document.activeElement))) {
    event.preventDefault();
    first.focus();
  }
});
window.addEventListener("popstate", () => {
  const url = new URL(location.href);
  if (!url.searchParams.has("item") && !url.searchParams.has("repo") && !url.searchParams.has("market")) closeDetail();
});

async function init() {
  try { document.documentElement.dataset.theme = localStorage.getItem("p5-radar-theme") || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"); } catch { /* system theme remains usable */ }
  const url = new URL(location.href);
  state.view = url.searchParams.get("view") || "today";
  // Older bookmarks may still say unread; keep them working without advertising the view.
  if (state.view === "unread") state.view = "all";
  state.date = url.searchParams.get("date") || "";
  state.q = url.searchParams.get("q") || "";
  $("search-input").value = state.q;
  for (const button of document.querySelectorAll("[data-view]")) {
    if (button.dataset.view === state.view) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  const activeView = document.querySelector('[data-view][aria-current="page"]');
  const viewNav = document.querySelector(".view-nav");
  if (activeView) viewNav.scrollLeft = Math.max(0, activeView.offsetLeft - (viewNav.clientWidth - activeView.offsetWidth) / 2);
  await Promise.all([loadSummary(), load()]);
  const itemId = Number(url.searchParams.get("item"));
  if (itemId) {
    let item = state.items.find((candidate) => candidate.itemId === itemId);
    if (!item) {
      const itemDate = url.searchParams.get("itemDate") || state.date;
      const value = await request(`/api/items?view=all&date=${encodeURIComponent(itemDate)}`);
      item = value.items.find((candidate) => candidate.itemId === itemId);
    }
    if (item) openItem(item, false);
  }
  const repo = url.searchParams.get("repo");
  if (repo && isGrowthView()) {
    const item = state.items.find((candidate) => candidate.repoKey === repo);
    if (item) openItem(item, false);
  }
  const market = url.searchParams.get("market");
  if (market && isPolymarketView()) {
    const item = state.items.find((candidate) => candidate.marketKey === market);
    if (item) openItem(item, false);
  }
}

init().catch((error) => { $("status").hidden = false; $("status").textContent = `雷达站初始化失败：${error.message}`; });
