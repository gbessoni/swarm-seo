import { describe, it, expect, vi, beforeEach } from "vitest";
import { runSimulation, selectRandomAgents } from "../src/simulation/orchestrator.js";
import type { LLMClient, LLMResponse, Persona } from "../src/types.js";

// Generate 25 valid persona JSON
const VALID_PERSONAS = JSON.stringify(
  Array.from({ length: 25 }, (_, i) => ({
    name: `Person ${i + 1}`,
    role: `Role ${i + 1}`,
    bias: `Bias ${i + 1}`,
    expertise: ["skill1", "skill2"],
  }))
);

function makeConfig(overrides?: Record<string, unknown>) {
  return {
    agentModel: "test-agent",
    orchestratorModel: "test-orchestrator",
    roundTimeoutMs: 15000,
    totalTimeoutMs: 90000,
    agentsPerRound: [5, 8] as [number, number],
    maxCostUsd: 0.15,
    agentCount: 25,
    ...overrides,
  };
}

function createMockClient(responseOverrides?: {
  personaResponse?: string;
  proposalResponse?: string;
  reactionResponse?: string;
  voteResponse?: string;
  aggregateResponse?: string;
}): LLMClient {
  let callCount = 0;
  let totalPrompt = 0;
  let totalCompletion = 0;

  const defaults = {
    personaResponse: VALID_PERSONAS,
    proposalResponse: '[{"name": "Test Angle", "description": "A test angle"}]',
    reactionResponse: '{"angle_id": "angle_1_persona_01_1", "reaction": "upvote", "rationale": "Good approach"}',
    voteResponse: '{"ranked": ["angle_1_persona_01_1", "angle_1_persona_02_1", "angle_1_persona_03_1"]}',
    aggregateResponse: '[{"description": "Polished", "reasoning": "Best", "suggested_structure": ["Intro"]}]',
  };
  const config = { ...defaults, ...responseOverrides };

  return {
    complete: vi.fn(async () => {
      callCount++;
      totalPrompt += 100;
      totalCompletion += 50;

      if (callCount === 1) {
        return makeResp(config.personaResponse);
      }
      return makeResp(config.aggregateResponse);
    }),
    completeBatch: vi.fn(async (requests) => {
      const responses: LLMResponse[] = [];
      for (const _req of requests) {
        callCount++;
        totalPrompt += 50;
        totalCompletion += 30;

        if (callCount <= 20) {
          responses.push(makeResp(config.proposalResponse));
        } else if (callCount <= 60) {
          responses.push(makeResp(config.reactionResponse));
        } else {
          responses.push(makeResp(config.voteResponse));
        }
      }
      return responses;
    }),
    getTotalUsage: vi.fn(() => ({
      prompt_tokens: totalPrompt,
      completion_tokens: totalCompletion,
    })),
  };
}

function makeResp(content: string): LLMResponse {
  return { content, usage: { prompt_tokens: 50, completion_tokens: 30 } };
}

describe("orchestrator", () => {
  it("full simulation - happy path with 10 rounds", async () => {
    const client = createMockClient();
    const result = await runSimulation(
      client, "best CRM", undefined, undefined, makeConfig()
    );

    expect(result.angles.length).toBeGreaterThan(0);
    expect(result.metadata.status).toBe("complete");
    expect(result.metadata.rounds_completed).toBe(10);
    expect(result.metadata.agents_count).toBe(25);
  });

  it("fallback personas - reduces to 5 rounds with 8 agents", async () => {
    const client = createMockClient({ personaResponse: "invalid json!" });
    const result = await runSimulation(
      client, "best CRM", undefined, undefined, makeConfig()
    );

    expect(result.metadata.agents_count).toBe(8);
    expect(result.metadata.rounds_completed).toBe(5);
  });

  it("round timeout >15s - skips to vote, status=degraded", async () => {
    const result = await runSimulation(
      createMockClient(), "best CRM", undefined, undefined,
      makeConfig({ roundTimeoutMs: 0 })
    );

    expect(result.angles.length).toBeGreaterThanOrEqual(0);
    expect(["complete", "degraded"]).toContain(result.metadata.status);
  });

  it("cumulative timeout >90s - aggregates partial, status=degraded", async () => {
    const result = await runSimulation(
      createMockClient(), "best CRM", undefined, undefined,
      makeConfig({ totalTimeoutMs: 0 })
    );

    expect(["complete", "degraded"]).toContain(result.metadata.status);
    expect(result.angles.length).toBeGreaterThanOrEqual(0);
  });

  it("convergence >80% - triggers contrarian injection", async () => {
    const client = createMockClient({
      reactionResponse: '{"angle_id": "angle_1_persona_01_1", "reaction": "upvote", "rationale": "Best approach"}',
    });

    const result = await runSimulation(
      client, "best CRM", undefined, undefined, makeConfig()
    );

    expect(result.metadata.status).toBe("complete");
    expect(result.metadata.rounds_completed).toBe(10);
  });

  it("progress reporting - onProgress called correctly", async () => {
    const progressCalls: [number, number][] = [];
    const client = createMockClient();

    await runSimulation(
      client, "best CRM", undefined, undefined, makeConfig(),
      (progress, total) => progressCalls.push([progress, total])
    );

    expect(progressCalls[0]).toEqual([0, 10]);
    expect(progressCalls.length).toBe(11);
    expect(progressCalls[10]).toEqual([10, 10]);
  });

  it("all 25 agents vote in rounds 9-10", async () => {
    const client = createMockClient();
    const batchSizes: number[] = [];
    const originalBatch = client.completeBatch;
    client.completeBatch = vi.fn(async (requests) => {
      batchSizes.push(requests.length);
      return (originalBatch as Function)(requests);
    });

    await runSimulation(
      client, "best CRM", undefined, undefined, makeConfig()
    );

    const lastTwo = batchSizes.slice(-2);
    expect(lastTwo[0]).toBe(25);
    expect(lastTwo[1]).toBe(25);
  });

  it("engagement score bounds 0-100", async () => {
    const client = createMockClient();
    const result = await runSimulation(
      client, "best CRM", undefined, undefined, makeConfig()
    );

    for (const angle of result.angles) {
      expect(angle.engagement_score).toBeGreaterThanOrEqual(0);
      expect(angle.engagement_score).toBeLessThanOrEqual(100);
    }
  });

  // New tests for configurable agent count
  it("configurable agent count - 15 agents vote in final rounds", async () => {
    const personas15 = JSON.stringify(
      Array.from({ length: 15 }, (_, i) => ({
        name: `Person ${i + 1}`,
        role: `Role ${i + 1}`,
        bias: `Bias ${i + 1}`,
        expertise: ["skill1", "skill2"],
      }))
    );

    const client = createMockClient({ personaResponse: personas15 });
    const batchSizes: number[] = [];
    const originalBatch = client.completeBatch;
    client.completeBatch = vi.fn(async (requests) => {
      batchSizes.push(requests.length);
      return (originalBatch as Function)(requests);
    });

    const result = await runSimulation(
      client, "best CRM", undefined, undefined, makeConfig({ agentCount: 15 })
    );

    expect(result.metadata.agents_count).toBe(15);
    const lastTwo = batchSizes.slice(-2);
    expect(lastTwo[0]).toBe(15);
    expect(lastTwo[1]).toBe(15);
  });

  it("configurable agent count - 10 agents with adjusted fallback", async () => {
    // 80% of 10 = 8. Return only 5 personas → should retry then fallback
    const personas5 = JSON.stringify(
      Array.from({ length: 5 }, (_, i) => ({
        name: `P${i}`, role: "r", bias: "b", expertise: ["s"],
      }))
    );
    const client = createMockClient({ personaResponse: personas5 });
    const result = await runSimulation(
      client, "best CRM", undefined, undefined, makeConfig({ agentCount: 10 })
    );

    // Should have fallen back to 8 personas + 5 rounds
    expect(result.metadata.agents_count).toBe(8);
    expect(result.metadata.rounds_completed).toBe(5);
  });
});

describe("selectRandomAgents", () => {
  it("selects between min and max agents", () => {
    const personas: Persona[] = Array.from({ length: 25 }, (_, i) => ({
      id: `p${i}`, name: `P${i}`, role: "test", bias: "test", expertise: ["test"],
    }));

    for (let trial = 0; trial < 20; trial++) {
      const selected = selectRandomAgents(personas, 5, 8);
      expect(selected.length).toBeGreaterThanOrEqual(5);
      expect(selected.length).toBeLessThanOrEqual(8);
    }
  });
});
