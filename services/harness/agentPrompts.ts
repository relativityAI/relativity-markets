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

