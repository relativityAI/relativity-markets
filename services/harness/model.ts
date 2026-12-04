/**
 * Model layer — `provider/model` ids → LangChain chat models.
 *
 * Same provider matrix the old harness served, rebuilt on @langchain/*.
 * Every OpenAI-compatible gateway (cerebras, groq, openrouter, mistral,
 * nvidia, cohere, zai, opencode) collapses into ChatOpenAI with a
 * custom baseURL, so the whole matrix is one map + two first-class clients.
 *
 * The caller owns key selection: it passes the picked key (usually from the
 * API's key pool) and we fail LOUDLY when a provider has none — otherwise the
 * call goes out with no Authorization header, the provider answers 401, and a
 * run burns its whole time budget retrying a request that can never succeed.
 */
// Light module: constants and routing only. The provider SDK imports
// (@langchain/openai|anthropic|google) live in model-build.ts so importing
// this file at boot (keypool, provision, models) doesn't pull LangChain —
// that graph loads on the first real model call, keeping tsx-watch
// restarts fast.

export interface LlmKeys {
  openai?: string;
  gemini?: string;
  anthropic?: string;
  cerebras?: string;
  groq?: string;
  openrouter?: string;
  mistral?: string;
  nvidia?: string;
  cohere?: string;
  zai?: string;
  opencode?: string;
  /**
   * JSON bundle of user-added OpenAI-compatible providers (see CustomProvider).
   * Server-attached from prefs by fetchUserKeys — the keys record is the one
   * object every model call already carries, so custom routing needs no extra
   * parameter through the call graph. Never returned to the client: it reads
   * the same list from prefs.custom_providers, which is not masked.
   */
  __custom?: string;
}

/**
 * A provider the user added themselves: any endpoint speaking the OpenAI
 * Chat Completions format (Ollama, vLLM, LM Studio, LiteLLM, a company
 * gateway). `id` is the model-id prefix, so its models are `id/model-id`.
 * The API key is optional — local servers usually need none.
 */
export interface CustomProvider {
  id: string;
  name: string;
  baseURL: string;
  models: string[];
}

export const CUSTOM_KEY = "__custom";

/** Parse the custom-provider bundle off a keys record; [] when absent/malformed. */
export function customProviders(keys: Record<string, string | undefined> | LlmKeys): CustomProvider[] {
  try {
    const list = JSON.parse((keys as Record<string, string | undefined>)?.[CUSTOM_KEY] || "[]");
    return Array.isArray(list) ? list.filter((c) => c && typeof c.id === "string") : [];
  } catch {
    return [];
  }
}

export function providerFor(modelId: string): string {
  return modelId.slice(0, Math.max(modelId.indexOf("/"), 0));
}

export function modelNameFor(modelId: string): string {
  return modelId.slice(modelId.indexOf("/") + 1);
}

const PROVIDER_LABELS: Record<string, string> = {
  openai: "OpenAI",
  gemini: "Gemini",
  anthropic: "Anthropic",
  cerebras: "Cerebras",
  groq: "Groq",
  openrouter: "OpenRouter",
  mistral: "Mistral",
  nvidia: "NVIDIA NIM",
  cohere: "Cohere",
  zai: "Z.AI",
  opencode: "OpenCode",
};

export function assertProviderKeyAvailable(provider: string, key: string | undefined): void {
  if (!key || !String(key).trim()) {
    throw new Error(
      `No API key configured for "${PROVIDER_LABELS[provider] || provider}" — add one in Settings or pick a model from a provider that has a key.`,
    );
  }
}

// Legacy single-key env fallbacks (superseded by the key pool, kept safe).
export const ENV_KEYS: Record<string, string | undefined> = {
  openai: process.env.OPENAI_API_KEY,
  gemini: process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY,
  anthropic: process.env.ANTHROPIC_API_KEY,
  cerebras: process.env.CEREBRAS_API_KEY,
  groq: process.env.GROQ_API_KEY,
  openrouter: process.env.OPENROUTER_API_KEY,
  mistral: process.env.MISTRAL_API_KEY,
  nvidia: process.env.NVIDIA_API_KEY || process.env.NVIDIA_NIM_API_KEY,
  cohere: process.env.COHERE_API_KEY || process.env.COHERE_API_TOKEN,
  zai: process.env.ZAI_API_KEY || process.env.Z_AI_API_KEY,
  opencode: process.env.OPENCODE_API_KEY,
};


