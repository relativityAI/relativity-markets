/**
 * Prompt builders. The prompt text itself lives in editable markdown docs under
 * `agents/prompts/` (beside AGENTS.md); these functions only fill the values.
 */
import { renderPrompt } from "./agents/promptFiles.js";

export function buildDraftParametersPrompt(
  persona: string,
  count: number,
  scope: string,
  toolCatalog: { name: string; description: string }[] = [],
): string {
  return renderPrompt("draft-parameters", {
    persona: persona.slice(0, 4000),
    count,
    scope,
    tools: toolCatalog.map((t) => `- ${t.name}: ${t.description}`).join("\n"),
  });
}

// ============================================================================
// 2. Conversational Agent Builder
// Used by the interactive Agent Builder to construct configurations.
// ============================================================================

export function buildAgentBuilderSystemPrompt(
  toolCatalog: { name: string; description: string }[] = [],
  skillCatalog: { id: string; name: string; description: string; category: string }[] = [],
): string {
  return renderPrompt("agent-builder", {
    skillList: skillCatalog
      .map((s) => `  - id: ${s.id} | name: ${s.name} | category: ${s.category} | ${s.description}`)
      .join("\n"),
    toolSection: toolCatalog.map((t) => `- ${t.name}: ${t.description}`).join("\n"),
  });
}

export function buildBuilderRecoveryPrompt(prompt: string, rawText: string): string {
  return renderPrompt("builder-recovery", { prompt, rawText });
}

export function buildDocumentExtractionPrompt(docContent: string): string {
  return renderPrompt("document-extraction", { docContent });
}

// ── rubric compiler (plan §6.3) ────────────────────────────────────────────

// Instances where a criterion IS answerable from the feature catalog get a
// PREDICATE; everything requiring language understanding (management quality,
// moat evidence in text, risks in filings) becomes a JUDGE criterion.
export function buildCompileRubricPrompt(input: {
  investorProfile: string;
  parameters: { parameter: string; content: string; weightage: number; section: string }[];
  featureCatalog: string;
  compilerVersion: string;
}): string {
  const items = input.parameters
    .map(
      (p) =>
        `- "${p.parameter}" (section: ${p.section}, weightage ${p.weightage})${p.content ? `\n  Guidelines: ${p.content}` : ""}`,
    )
    .join("\n");
  return renderPrompt("compile-rubric", {
    investorProfile: input.investorProfile,
    featureCatalog: input.featureCatalog,
    items,
    compilerVersion: input.compilerVersion,
  });
}

// ============================================================================
// Layout agent prompt — emits markdown prose.
// ============================================================================
export const LAYOUT_AGENT_SYSTEM_PROMPT = renderPrompt("layout-agent");

// ============================================================================
// Iterative author prompt — formats the agent's analysis as markdown prose.
// ============================================================================
export function buildIterativeAuthorPrompt(): string {
  return renderPrompt("iterative-author");
}

export const ITERATIVE_AUTHOR_SYSTEM_PROMPT = renderPrompt("iterative-author");
export const ITERATIVE_SECTION_SYSTEM_PROMPT = renderPrompt("iterative-author");
