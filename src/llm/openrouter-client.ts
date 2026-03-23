import type { LLMClient, LLMRequest, LLMResponse } from "../types.js";

const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1/chat/completions";

export interface LLMClientConfig {
  apiKey: string;
  defaultModel: string;
  timeoutMs?: number;
  maxRetries?: number;
}

// Pricing per 1M tokens: [input, output]
const MODEL_PRICING: Record<string, [number, number]> = {
  "anthropic/claude-3.5-haiku": [0.8, 4.0],
  "anthropic/claude-3-5-haiku-20241022": [0.8, 4.0],
  "anthropic/claude-sonnet-4-20250514": [3.0, 15.0],
  "qwen/qwen-2.5-7b-instruct": [0.27, 0.27],
  "qwen/qwen-2.5-32b-instruct": [0.79, 0.79],
};

export function estimateCost(
  usage: { prompt_tokens: number; completion_tokens: number },
  model: string
): number {
  const pricing = MODEL_PRICING[model] ?? [1.0, 2.0]; // fallback: reasonable default
  const inputCost = (usage.prompt_tokens / 1_000_000) * pricing[0];
  const outputCost = (usage.completion_tokens / 1_000_000) * pricing[1];
  // Add ~20% for OpenRouter markup
  return (inputCost + outputCost) * 1.2;
}

export function createLLMClient(config: LLMClientConfig): LLMClient {
  const timeoutMs = config.timeoutMs ?? 30_000;
  const maxRetries = config.maxRetries ?? 2;
  let totalUsage = { prompt_tokens: 0, completion_tokens: 0 };

  async function complete(request: LLMRequest): Promise<LLMResponse> {
    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const res = await fetch(OPENROUTER_BASE_URL, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${config.apiKey}`,
            "HTTP-Referer": "https://swarm-mcp.local",
            "X-Title": "Swarm MCP",
          },
          body: JSON.stringify({
            model: request.model,
            messages: request.messages,
            max_tokens: request.max_tokens,
            temperature: request.temperature,
          }),
          signal: controller.signal,
        });

        clearTimeout(timer);

        if (res.status === 429) {
          lastError = new Error(`Rate limited (429)`);
          if (attempt < maxRetries) {
            await sleep(1000 * (attempt + 1));
            continue;
          }
          throw lastError;
        }

        if (res.status >= 500) {
          lastError = new Error(`Server error (${res.status})`);
          if (attempt < maxRetries) {
            await sleep(1000);
            continue;
          }
          throw lastError;
        }

        if (!res.ok) {
          const body = await res.text();
          throw new Error(`OpenRouter API error (${res.status}): ${body}`);
        }

        const data = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number };
        };

        const content = data.choices?.[0]?.message?.content ?? "";
        const usage = {
          prompt_tokens: data.usage?.prompt_tokens ?? 0,
          completion_tokens: data.usage?.completion_tokens ?? 0,
        };

        totalUsage.prompt_tokens += usage.prompt_tokens;
        totalUsage.completion_tokens += usage.completion_tokens;

        return { content, usage };
      } catch (err) {
        clearTimeout(timer);
        if (err instanceof DOMException && err.name === "AbortError") {
          throw new Error(`Request timed out after ${timeoutMs}ms`);
        }
        if (attempt === maxRetries) throw err;
        lastError = err instanceof Error ? err : new Error(String(err));
      }
    }

    throw lastError ?? new Error("Unexpected retry exhaustion");
  }

  async function completeBatch(requests: LLMRequest[]): Promise<LLMResponse[]> {
    const results = await Promise.allSettled(
      requests.map((r) => complete(r))
    );

    return results.map((r) =>
      r.status === "fulfilled"
        ? r.value
        : { content: "", usage: { prompt_tokens: 0, completion_tokens: 0 } }
    );
  }

  function getTotalUsage() {
    return { ...totalUsage };
  }

  return { complete, completeBatch, getTotalUsage };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
