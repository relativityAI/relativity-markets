/**
 * Model construction — the heavy half of the model layer.
 *
 * Split from model.ts so the API's boot graph (keypool, provision, models —
 * all of which import model.ts) stays free of the provider SDKs. Only code
 * about to make a real model call imports this file; tsx-watch restarts
 * therefore don't re-load LangChain providers.
 */
import { randomUUID } from "node:crypto";
import { ChatOpenAI } from "@langchain/openai";
import { ChatAnthropic } from "@langchain/anthropic";
import { ChatGoogle } from "@langchain/google";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { modelLimits } from "./model-limits.js";
import {
  providerFor,
  modelNameFor,
  assertProviderKeyAvailable,
  customProviders,
  ENV_KEYS,
  type LlmKeys,
} from "./model.js";

/**
 * OpenCode Console gateway. The Go plan REQUIRES an `x-opencode-session`
 * header — without it every request 400s with MissingSessionID. One id per
 * process keeps routed conversations on their prompt cache.
 *
 * ponytail: one session id per process; per-run ids if prompt-cache reuse
 * across a long-lived server ever matters.
 */
const opencodeSessionId = process.env.OPENCODE_SESSION_ID || `ses_${randomUUID()}`;

/**
 * Fallback per-call output cap for the gateway when the model has no
 * catalog entry. Cataloged models (config/models.yaml `max_output`) get
 * their REAL limit — an 8K cap truncated a deepseek reasoning turn
 * mid-thought, which silently ended the run with an empty reply.
 */
const OPENCODE_MAX_OUTPUT_TOKENS = 8_192;

function openCodeConfiguration(key: string) {
  const base = (process.env.OPENCODE_BASE_URL || "https://opencode.ai/inference/go").replace(/\/+$/, "");
  return {
    baseURL: `${base}/openai/v1`,
    apiKey: key,
    defaultHeaders: {
      "x-opencode-session": opencodeSessionId,
      "User-Agent": "relativity-agents/1.0",
    },
  };
}

interface OpenAiCompatGateway {
  baseURL?: string;
}

/** OpenAI-compatible gateways that ride ChatOpenAI with a custom baseURL. */
const GATEWAYS: Record<string, OpenAiCompatGateway> = {
  cerebras: { baseURL: "https://api.cerebras.ai/v1" },
  groq: { baseURL: "https://api.groq.com/openai/v1" },
  openrouter: { baseURL: "https://openrouter.ai/api/v1" },
  mistral: { baseURL: "https://api.mistral.ai/v1" },
  nvidia: { baseURL: "https://integrate.api.nvidia.com/v1" },
  cohere: { baseURL: "https://api.cohere.ai/compatibility/v1" },
  zai: { baseURL: "https://api.z.ai/api/paas/v4" },
};

export function buildModel(modelId: string, keys: LlmKeys, apiKey?: string, temperature = 0, maxTokens?: number): BaseChatModel {
  const provider = providerFor(modelId);
  const name = modelNameFor(modelId);
  const key = apiKey || keys[provider as keyof LlmKeys] || ENV_KEYS[provider];
  // A user-added OpenAI-compatible endpoint wins over the fixed map — that is
  // the whole point of "Add provider" in Settings. Local servers (Ollama,
  // vLLM, LM Studio) legitimately have no key, so the hard key assert applies
  // to built-in providers only.
  const custom = customProviders(keys).find((c) => c.id === provider);
  if (!custom) assertProviderKeyAvailable(provider, key);
  const opts = { model: name, temperature, ...(maxTokens ? { maxTokens } : {}) };
  switch (provider) {
    case "openai":
      return new ChatOpenAI({ ...opts, apiKey: key });
    case "anthropic":
      return new ChatAnthropic({ ...opts, apiKey: key });
    case "opencode":
      return new ChatOpenAI({
        model: name,
        temperature,
        maxTokens: maxTokens ?? modelLimits(modelId)?.maxOutput ?? OPENCODE_MAX_OUTPUT_TOKENS,
        configuration: openCodeConfiguration(key!),
      });
    case "gemini":
      return new ChatGoogle({
        model: name,
        apiKey: key,
        temperature,
        ...(maxTokens ? { maxOutputTokens: maxTokens } : {}),
      });
    default: {
      const gateway = custom ? { baseURL: custom.baseURL } : GATEWAYS[provider];
      if (!gateway) throw new Error(`Unknown model provider: ${provider}`);
      return new ChatOpenAI({
        ...opts,
        // The OpenAI SDK rejects an empty apiKey by reading OPENAI_API_KEY
        // from env (and throwing when that is unset too). The top-level apiKey
        // flows into clientConfig — never repeat it inside `configuration`,
        // whose spread would clobber it with "" and kill keyless providers.
        apiKey: key || (custom ? "not-required" : ""),
        configuration: { baseURL: gateway.baseURL },
      });
    }
  }
}
