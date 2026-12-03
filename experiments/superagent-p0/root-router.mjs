// Root Router chooses a domain and object only; Specialists own execution and Result Lane.
import { parseRadarCommand } from "./p5-radar/command.mjs";
import { resolveDecisionCommand } from "./decision-object.mjs";
import { ideaContextId, resolveIdeaRequest } from "./idea-object.mjs";
import { resolveKnowledgeRequest } from "./knowledge-query.mjs";
import { resolveMemoryCommand } from "./memory-object.mjs";
import { parsePluginCommand } from "./plugin-control.mjs";
import { projectContextId, resolveProjectRequest } from "./project-object.mjs";

const ideaPrompt = (text) => {
  const match = /^继续想法\s*[：:]\s*(\S[\s\S]*)$/u.exec(String(text).trim());
  return match ? match[1].trim() : null;
};

const projectRevision = (text) => {
  const match = /^修订项目\s*[：:]\s*(\S[\s\S]*)$/u.exec(String(text).trim());
  return match ? match[1].trim() : null;
};

// Explicit article-preview intent only. Domain words keep project/idea/radar wording out even when it mentions HTML.
const CAPTURE_HTML_INTENT = /^(?!(?:[\s\S]*(?:项目|想法|计划|步骤|雷达|日报|记忆|查询)))(?:请|麻烦)?\s*(?:把|将)?\s*(?:(?:这篇|这篇文章|本文|文章的?|文章)\s*)?(?:解读|解读稿|解读内容|文章解读)?\s*(?:生成|做成|转成|导出|输出)\s*(?:为|成)?\s*(?:一份|一个|一篇|文章的?)?\s*(?:html|HTML)\s*(?:页面|预览)?\s*(?:给我看|给我|看看)?\s*[。.!！]?$/iu;

/** Only a genuine multi-candidate question gets a Decision; the router never silently picks a candidate. */
function decisionHint({ domain, resolved, text, versions }) {
  const ids = resolved.candidates ?? [];
  if (ids.length < 2) return {};
  if (domain === "idea") {
    if (resolved.reason !== "missing-idea-id") return {};
    const prompt = ideaPrompt(text);
    if (!prompt) return {};
    return {
      frozen: { action: "continue", prompt },
      decisionCandidates: ids.map((id, index) => {
        const contextId = ideaContextId(id);
        return {
          candidateId: `candidate-${index + 1}`, domain: "idea", objectId: id, contextId,
          expectedObjectVersion: versions[contextId] ?? null, action: "continue",
        };
      }),
    };
  }
  if (domain === "project") {
    if (resolved.reason !== "multiple-projects") return {};
    const revision = projectRevision(text);
    if (!revision) return {};
    return {
      frozen: { action: "revise", revision },
      decisionCandidates: ids.map((id, index) => {
        const contextId = projectContextId(id);
        return {
          candidateId: `candidate-${index + 1}`, domain: "project", objectId: id, contextId,
          expectedObjectVersion: versions[contextId] ?? null, action: "revise",
        };
      }),
    };
  }
  return {};
}

export function routeRoot({
  text, sourceUrl, documentIds = [], ideaIds = [], projectIds = [], versions = {},
}) {
  const normalized = text.trim();
  if (normalized === sourceUrl) return { status: "routed", domain: "capture" };
  const directCapture = /^(?:看看\s*)?(?:(https?:\/\/\S+)|\[[^\]\r\n]+\]\((https?:\/\/[^\s)]+)\))$/iu.exec(normalized);
  const directUrl = directCapture?.[1] || directCapture?.[2];
  if (directUrl) {
    try {
      const sourceUrl = new URL(directUrl).toString();
      return { status: "routed", domain: "capture", sourceUrl };
    } catch {}
  }
  const radar = parseRadarCommand(normalized);
  if (radar) return { status: "routed", domain: "radar", ...radar };
  const plugin = parsePluginCommand(normalized);
  if (plugin) return { status: "routed", domain: "plugin", ...plugin };
  const decision = resolveDecisionCommand(normalized);
  if (decision.status === "resolved") return { ...decision, status: "routed", domain: "decision" };
  if (decision.status === "ambiguous") return { ...decision, status: "ambiguous", domain: "decision" };
  const memory = resolveMemoryCommand(normalized);
  if (memory.status === "resolved") return { ...memory, status: "routed", domain: "memory" };
  if (memory.status === "ambiguous") return { ...memory, status: "ambiguous", domain: "memory" };
  if (/^(?:查询\s|继续查询)/u.test(normalized)) {
    const resolved = resolveKnowledgeRequest(normalized, documentIds);
    return resolved.status === "ambiguous"
      ? { status: "ambiguous", domain: "knowledge", candidates: resolved.candidates }
      : { status: "routed", domain: "knowledge", ...resolved };
  }
  const idea = resolveIdeaRequest(normalized, ideaIds);
  if (idea.status === "resolved") return { ...idea, status: "routed", domain: "idea" };
  if (idea.status !== "unsupported") {
    const hint = idea.status === "ambiguous" ? decisionHint({ domain: "idea", resolved: idea, text: normalized, versions }) : {};
    return { domain: "idea", ...idea, ...hint };
  }
  const project = resolveProjectRequest(normalized, projectIds);
  if (project.status === "resolved") return { ...project, status: "routed", domain: "project" };
  if (project.status !== "unsupported") {
    const hint = project.status === "ambiguous" ? decisionHint({ domain: "project", resolved: project, text: normalized, versions }) : {};
    return { domain: "project", ...project, ...hint };
  }
  if (CAPTURE_HTML_INTENT.test(normalized)) return { status: "routed", domain: "capture", action: "html-preview" };
  return { status: "unsupported", domain: null };
}
