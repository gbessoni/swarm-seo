import { describe, it, expect, vi, beforeEach } from "vitest";
import { createLLMClient, estimateCost } from "../src/llm/openrouter-client.js";

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeRequest() {
  return {
    model: "anthropic/claude-3.5-haiku",
    messages: [{ role: "user" as const, content: "test" }],
    max_tokens: 100,
    temperature: 0.7,
  };
}

describe("openrouter-client", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("complete() - successful request with correct headers", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        choices: [{ message: { content: "Hello world" } }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      })
    );

    const client = createLLMClient({ apiKey: "test-key", defaultModel: "test" });
    const result = await client.complete(makeRequest());

    expect(result.content).toBe("Hello world");
    expect(result.usage).toEqual({ prompt_tokens: 10, completion_tokens: 5 });

    const [url, opts] = mockFetch.mock.calls[0];
    expect(url).toContain("openrouter.ai");
    expect(opts.headers.Authorization).toBe("Bearer test-key");
    expect(opts.headers["X-Title"]).toBe("Swarm MCP");
  });

  it("complete() - retries on 429 rate limit", async () => {
    mockFetch
      .mockResolvedValueOnce(new Response("", { status: 429 }))
      .mockResolvedValueOnce(
        jsonResponse({
          choices: [{ message: { content: "ok" } }],
          usage: { prompt_tokens: 5, completion_tokens: 3 },
        })
      );

    const client = createLLMClient({
      apiKey: "test-key",
      defaultModel: "test",
      maxRetries: 2,
    });
    const result = await client.complete(makeRequest());

    expect(result.content).toBe("ok");
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it("complete() - retries once on 5xx server error", async () => {
    mockFetch
      .mockResolvedValueOnce(new Response("", { status: 502 }))
      .mockResolvedValueOnce(
        jsonResponse({
          choices: [{ message: { content: "recovered" } }],
          usage: { prompt_tokens: 5, completion_tokens: 3 },
        })
      );

    const client = createLLMClient({ apiKey: "test-key", defaultModel: "test" });
    const result = await client.complete(makeRequest());

    expect(result.content).toBe("recovered");
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it("complete() - throws on timeout", async () => {
    mockFetch.mockImplementation(
      (_url: string, opts: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          opts.signal.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError"))
          );
        })
    );

    const client = createLLMClient({
      apiKey: "test-key",
      defaultModel: "test",
      timeoutMs: 50,
      maxRetries: 0,
    });

    await expect(client.complete(makeRequest())).rejects.toThrow("timed out");
  });

  it("complete() - accumulates token usage", async () => {
    const makeResp = (p: number, c: number) =>
      jsonResponse({
        choices: [{ message: { content: "x" } }],
        usage: { prompt_tokens: p, completion_tokens: c },
      });

    mockFetch
      .mockResolvedValueOnce(makeResp(10, 5))
      .mockResolvedValueOnce(makeResp(20, 10));

    const client = createLLMClient({ apiKey: "test-key", defaultModel: "test" });
    await client.complete(makeRequest());
    await client.complete(makeRequest());

    expect(client.getTotalUsage()).toEqual({
      prompt_tokens: 30,
      completion_tokens: 15,
    });
  });

  it("completeBatch() - handles partial failures", async () => {
    mockFetch
      .mockResolvedValueOnce(
        jsonResponse({
          choices: [{ message: { content: "success" } }],
          usage: { prompt_tokens: 5, completion_tokens: 3 },
        })
      )
      .mockRejectedValueOnce(new Error("network error"))
      .mockResolvedValueOnce(
        jsonResponse({
          choices: [{ message: { content: "also ok" } }],
          usage: { prompt_tokens: 5, completion_tokens: 3 },
        })
      );

    const client = createLLMClient({
      apiKey: "test-key",
      defaultModel: "test",
      maxRetries: 0,
    });
    const results = await client.completeBatch([
      makeRequest(),
      makeRequest(),
      makeRequest(),
    ]);

    expect(results[0].content).toBe("success");
    expect(results[1].content).toBe(""); // failed → empty
    expect(results[2].content).toBe("also ok");
  });

  it("estimateCost() - haiku pricing", () => {
    const cost = estimateCost(
      { prompt_tokens: 50000, completion_tokens: 10000 },
      "anthropic/claude-3.5-haiku"
    );
    // Input: 50K/1M * 0.8 = 0.04, Output: 10K/1M * 4.0 = 0.04, total 0.08, +20% = 0.096
    expect(cost).toBeCloseTo(0.096, 3);
  });

  it("estimateCost() - sonnet pricing", () => {
    const cost = estimateCost(
      { prompt_tokens: 3000, completion_tokens: 1000 },
      "anthropic/claude-sonnet-4-20250514"
    );
    // Input: 3K/1M * 3.0 = 0.009, Output: 1K/1M * 15.0 = 0.015, total 0.024, +20% = 0.0288
    expect(cost).toBeCloseTo(0.0288, 4);
  });
});
