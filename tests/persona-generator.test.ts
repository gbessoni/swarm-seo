import { describe, it, expect, vi } from "vitest";
import {
  generatePersonas,
  getFallbackPersonas,
} from "../src/simulation/persona-generator.js";
import type { LLMClient } from "../src/types.js";

function mockClient(content: string): LLMClient {
  return {
    complete: vi.fn().mockResolvedValue({
      content,
      usage: { prompt_tokens: 100, completion_tokens: 200 },
    }),
    completeBatch: vi.fn(),
    getTotalUsage: vi.fn().mockReturnValue({ prompt_tokens: 0, completion_tokens: 0 }),
  };
}

function failingClient(): LLMClient {
  return {
    complete: vi.fn().mockRejectedValue(new Error("API down")),
    completeBatch: vi.fn(),
    getTotalUsage: vi.fn().mockReturnValue({ prompt_tokens: 0, completion_tokens: 0 }),
  };
}

function makePersonaJSON(count: number): string {
  return JSON.stringify(
    Array.from({ length: count }, (_, i) => ({
      name: `Person ${i + 1}`,
      role: `Role ${i + 1}`,
      bias: `Bias ${i + 1}`,
      expertise: ["skill1", "skill2"],
    }))
  );
}

const VALID_PERSONAS = makePersonaJSON(25);

describe("persona-generator", () => {
  it("generatePersonas - parses 25 personas from well-formed JSON", async () => {
    const client = mockClient(VALID_PERSONAS);
    const { personas, usedFallback } = await generatePersonas(
      client, "best CRM", undefined, "test-model"
    );

    expect(usedFallback).toBe(false);
    expect(personas).toHaveLength(25);
    expect(personas[0].id).toBe("persona_01");
    expect(personas[0].name).toBe("Person 1");
    expect(personas[24].id).toBe("persona_25");
  });

  it("generatePersonas - strips markdown fences", async () => {
    const client = mockClient("```json\n" + VALID_PERSONAS + "\n```");
    const { personas, usedFallback } = await generatePersonas(
      client, "best CRM", undefined, "test-model"
    );

    expect(usedFallback).toBe(false);
    expect(personas).toHaveLength(25);
  });

  it("generatePersonas - falls back when array too short (below 80% threshold)", async () => {
    // For 25 agents, 80% = 20. 10 personas < 20 → should retry then fallback
    const short = makePersonaJSON(10);
    const client = mockClient(short);
    const { personas, usedFallback } = await generatePersonas(
      client, "best CRM", undefined, "test-model", 25
    );

    expect(usedFallback).toBe(true);
    expect(personas).toHaveLength(8); // expanded fallback
  });

  it("generatePersonas - falls back on invalid JSON", async () => {
    const client = mockClient("This is not JSON at all!");
    const { personas, usedFallback } = await generatePersonas(
      client, "best CRM", undefined, "test-model"
    );

    expect(usedFallback).toBe(true);
    expect(personas).toHaveLength(8);
  });

  it("generatePersonas - falls back when LLM call fails", async () => {
    const client = failingClient();
    const { personas, usedFallback } = await generatePersonas(
      client, "best CRM", undefined, "test-model"
    );

    expect(usedFallback).toBe(true);
    expect(personas).toHaveLength(8);
  });

  it("generatePersonas - retry succeeds on 2nd call", async () => {
    let callCount = 0;
    const client: LLMClient = {
      complete: vi.fn(async () => {
        callCount++;
        // First call returns too few, second call succeeds
        const content = callCount === 1 ? makePersonaJSON(10) : VALID_PERSONAS;
        return { content, usage: { prompt_tokens: 100, completion_tokens: 200 } };
      }),
      completeBatch: vi.fn(),
      getTotalUsage: vi.fn().mockReturnValue({ prompt_tokens: 0, completion_tokens: 0 }),
    };

    const { personas, usedFallback } = await generatePersonas(
      client, "best CRM", undefined, "test-model", 25
    );

    expect(callCount).toBe(2);
    expect(usedFallback).toBe(false);
    expect(personas).toHaveLength(25);
  });

  it("generatePersonas - uses agentCount in prompt (15 agents)", async () => {
    const client = mockClient(makePersonaJSON(15));
    const { personas, usedFallback } = await generatePersonas(
      client, "best CRM", undefined, "test-model", 15
    );

    expect(usedFallback).toBe(false);
    expect(personas).toHaveLength(15);

    // Verify prompt asked for 15
    const callArgs = (client.complete as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(callArgs.messages[1].content).toContain("15");
  });

  it("generatePersonas - threshold adjusts for smaller agent count", async () => {
    // For 15 agents, 80% = 12. 11 personas < 12 → retry
    const short = makePersonaJSON(11);
    let callCount = 0;
    const client: LLMClient = {
      complete: vi.fn(async () => {
        callCount++;
        const content = callCount === 1 ? short : makePersonaJSON(15);
        return { content, usage: { prompt_tokens: 100, completion_tokens: 200 } };
      }),
      completeBatch: vi.fn(),
      getTotalUsage: vi.fn().mockReturnValue({ prompt_tokens: 0, completion_tokens: 0 }),
    };

    const { personas, usedFallback } = await generatePersonas(
      client, "best CRM", undefined, "test-model", 15
    );

    expect(callCount).toBe(2); // retried
    expect(usedFallback).toBe(false);
    expect(personas).toHaveLength(15);
  });

  it("getFallbackPersonas - returns 8 personas with all required fields", () => {
    const personas = getFallbackPersonas();

    expect(personas).toHaveLength(8);
    for (const p of personas) {
      expect(p.id).toBeTruthy();
      expect(p.name).toBeTruthy();
      expect(p.role).toBeTruthy();
      expect(p.bias).toBeTruthy();
      expect(p.expertise.length).toBeGreaterThan(0);
    }
  });
});
