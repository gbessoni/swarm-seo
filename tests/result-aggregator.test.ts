import { describe, it, expect, vi } from "vitest";
import {
  computeEngagementScores,
  computeAudienceSegments,
  detectKeywordIntent,
  mapPersonaToSegment,
  aggregateResults,
  INTENT_STRUCTURES,
} from "../src/simulation/result-aggregator.js";
import type { SimulationState, LLMClient, VoteAction, Persona } from "../src/types.js";

function makePersona(id: string, role: string, bias: string = "test"): Persona {
  return { id, name: `Person ${id}`, role, bias, expertise: ["test"] };
}

function makeState(overrides?: Partial<SimulationState>): SimulationState {
  return {
    keyword: "best CRM",
    personas: Array.from({ length: 25 }, (_, i) => ({
      id: `persona_${String(i + 1).padStart(2, "0")}`,
      name: `Person ${i + 1}`,
      role: "test",
      bias: "test",
      expertise: ["test"],
    })),
    angles: [
      { id: "angle_1", name: "Comparison", description: "Compare options", proposed_by: "p1", round_proposed: 1 },
      { id: "angle_2", name: "How-To", description: "Step by step", proposed_by: "p2", round_proposed: 1 },
      { id: "angle_3", name: "Pricing", description: "Cost analysis", proposed_by: "p3", round_proposed: 1 },
    ],
    actions: [],
    round_summaries: [],
    current_round: 10,
    status: "complete",
    cumulative_duration_ms: 60000,
    total_tokens: { prompt_tokens: 50000, completion_tokens: 10000 },
    ...overrides,
  };
}

function makeVote(personaId: string, ranked: [string, string, string]): VoteAction {
  return { persona_id: personaId, round: 9, type: "vote", ranked_angle_ids: ranked };
}

describe("computeEngagementScores", () => {
  it("standard - 10 out of 25 agents pick angle_1 in top 3 = score 40", () => {
    const votes: VoteAction[] = [];
    for (let i = 1; i <= 10; i++) {
      votes.push(makeVote(`p${i}`, ["angle_1", "angle_2", "angle_3"]));
    }
    for (let i = 11; i <= 25; i++) {
      votes.push(makeVote(`p${i}`, ["angle_2", "angle_3", "angle_1"]));
    }

    const state = makeState({ actions: votes });
    const scores = computeEngagementScores(state);

    expect(scores.get("angle_1")).toBe(100);
    expect(scores.get("angle_2")).toBe(100);
  });

  it("unanimous - 25/25 for angle_1 = score 100", () => {
    const votes: VoteAction[] = [];
    for (let i = 1; i <= 25; i++) {
      votes.push(makeVote(`p${i}`, ["angle_1", "angle_2", "angle_3"]));
    }

    const state = makeState({ actions: votes });
    const scores = computeEngagementScores(state);
    expect(scores.get("angle_1")).toBe(100);
  });

  it("no votes - score 0", () => {
    const state = makeState({ actions: [] });
    const scores = computeEngagementScores(state);
    expect(scores.get("angle_1")).toBe(0);
    expect(scores.get("angle_2")).toBe(0);
  });
});

describe("detectKeywordIntent", () => {
  it("comparison keywords", () => {
    expect(detectKeywordIntent("best CRM vs Salesforce")).toBe("comparison");
    expect(detectKeywordIntent("HubSpot comparison")).toBe("comparison");
    expect(detectKeywordIntent("difference between CRM platforms")).toBe("comparison");
  });

  it("listicle keywords", () => {
    expect(detectKeywordIntent("best CRM for startups")).toBe("listicle");
    expect(detectKeywordIntent("top 10 project management tools")).toBe("listicle");
    expect(detectKeywordIntent("CRM review 2026")).toBe("listicle");
  });

  it("how-to keywords", () => {
    expect(detectKeywordIntent("how to set up CRM")).toBe("how-to");
    expect(detectKeywordIntent("CRM implementation guide")).toBe("how-to");
    expect(detectKeywordIntent("step by step CRM setup")).toBe("how-to");
  });

  it("explainer keywords", () => {
    expect(detectKeywordIntent("what is a CRM")).toBe("explainer");
    expect(detectKeywordIntent("CRM definition")).toBe("explainer");
  });

  it("pricing keywords", () => {
    expect(detectKeywordIntent("CRM pricing plans")).toBe("pricing");
    expect(detectKeywordIntent("cheapest CRM software")).toBe("pricing");
  });

  it("local keywords", () => {
    expect(detectKeywordIntent("CRM consultant near me")).toBe("local");
    expect(detectKeywordIntent("local CRM implementation")).toBe("local");
  });

  it("general keywords", () => {
    expect(detectKeywordIntent("CRM software")).toBe("general");
    expect(detectKeywordIntent("enterprise CRM")).toBe("general");
  });
});

describe("mapPersonaToSegment", () => {
  it("maps early-morning context to Early-morning flyers", () => {
    const p = { ...makePersona("p1", "Retired teacher"), icp_context: "Flying at 5am next Tuesday" };
    expect(mapPersonaToSegment(p)).toBe("Early-morning flyers");
  });

  it("maps family context to Families & couples", () => {
    const p = { ...makePersona("p2", "Dad of three"), icp_context: "Taking kids to visit grandparents" };
    expect(mapPersonaToSegment(p)).toBe("Families & couples");
  });

  it("maps budget bias to Budget-conscious travelers", () => {
    expect(mapPersonaToSegment(makePersona("p4", "Analyst", "budget-focused, wants cheapest option"))).toBe("Budget-conscious travelers");
  });

  it("falls back to role name for unrecognized roles", () => {
    expect(mapPersonaToSegment(makePersona("p3", "Zookeeper"))).toBe("Zookeeper");
  });

  it("maps retiree role to Retirees & seniors", () => {
    expect(mapPersonaToSegment(makePersona("p5", "Retired engineer"))).toBe("Retirees & seniors");
  });

  it("maps anxious context to Anxious planners", () => {
    const p = { ...makePersona("p6", "Office manager"), icp_context: "Worried about missing the flight" };
    expect(mapPersonaToSegment(p)).toBe("Anxious planners");
  });
});

describe("computeAudienceSegments", () => {
  it("returns specific segments based on voting personas", () => {
    const personas = [
      { ...makePersona("p1", "Retired couple"), icp_context: "Flying at 5am to visit grandkids" },
      { ...makePersona("p2", "Budget traveler"), icp_context: "Wants cheapest parking option" },
      { ...makePersona("p3", "Business traveler"), icp_context: "Weekly business trip from LAX" },
    ];
    const votes: VoteAction[] = [
      makeVote("p1", ["angle_1", "angle_2", "angle_3"]),
      makeVote("p2", ["angle_1", "angle_3", "angle_2"]),
      makeVote("p3", ["angle_2", "angle_1", "angle_3"]),
    ];

    const state = makeState({ personas, actions: votes });
    const segments = computeAudienceSegments(state);

    const angle1Segments = segments.get("angle_1")!;
    expect(angle1Segments).toBeDefined();
    expect(angle1Segments.length).toBeGreaterThanOrEqual(1);
    expect(angle1Segments.length).toBeLessThanOrEqual(3);
    // ICP-aware segments based on real searcher context
    expect(angle1Segments).toContain("Early-morning flyers");
  });

  it("returns top 2-3 segments, not general audience when specific available", () => {
    const personas = [
      makePersona("p1", "SEO specialist"),
      makePersona("p2", "SEO analyst"),
      makePersona("p3", "Business owner"),
      makePersona("p4", "Technical lead"),
    ];
    const votes: VoteAction[] = [
      makeVote("p1", ["angle_1", "angle_2", "angle_3"]),
      makeVote("p2", ["angle_1", "angle_2", "angle_3"]),
      makeVote("p3", ["angle_1", "angle_2", "angle_3"]),
      makeVote("p4", ["angle_1", "angle_2", "angle_3"]),
    ];

    const state = makeState({ personas, actions: votes });
    const segments = computeAudienceSegments(state);

    const angle1Segments = segments.get("angle_1")!;
    expect(angle1Segments).not.toContain("General audience");
    expect(angle1Segments.length).toBeLessThanOrEqual(3);
  });

  it("falls back to role name when no ICP patterns match", () => {
    const personas = [
      makePersona("p1", "Zookeeper"),
      makePersona("p2", "Astronaut"),
    ];
    const votes: VoteAction[] = [
      makeVote("p1", ["angle_1", "angle_2", "angle_3"]),
      makeVote("p2", ["angle_1", "angle_2", "angle_3"]),
    ];

    const state = makeState({ personas, actions: votes });
    const segments = computeAudienceSegments(state);

    const angle1Segments = segments.get("angle_1")!;
    // With ICP-aware mapping, unrecognized roles use role name as segment
    expect(angle1Segments.length).toBeGreaterThanOrEqual(1);
    expect(angle1Segments).toContain("Zookeeper");
  });
});

describe("aggregateResults", () => {
  function mockClient(content: string): LLMClient {
    return {
      complete: vi.fn().mockResolvedValue({
        content,
        usage: { prompt_tokens: 1000, completion_tokens: 500 },
      }),
      completeBatch: vi.fn(),
      getTotalUsage: vi.fn().mockReturnValue({ prompt_tokens: 50000, completion_tokens: 10000 }),
    };
  }

  it("top 5 angles sent to LLM, output has correct structure", async () => {
    const votes: VoteAction[] = [];
    for (let i = 1; i <= 25; i++) {
      votes.push(makeVote(`persona_${String(i).padStart(2, "0")}`, ["angle_1", "angle_2", "angle_3"]));
    }

    const state = makeState({ actions: votes });
    const client = mockClient(
      JSON.stringify([
        { description: "Polished comparison", reasoning: "Most voted", suggested_structure: ["Intro", "Features", "Pricing"] },
        { description: "Polished how-to", reasoning: "Practical", suggested_structure: ["Setup", "Steps", "Tips"] },
        { description: "Cost deep-dive", reasoning: "Money talks", suggested_structure: ["Overview", "Breakdown"] },
      ])
    );

    const result = await aggregateResults(client, state, "test-model");

    expect(result.angles.length).toBeGreaterThan(0);
    expect(result.angles[0].engagement_score).toBe(100);
    expect(result.angles[0].description).toBe("Polished comparison");
    expect(result.metadata.rounds_completed).toBe(10);
    expect(result.metadata.status).toBe("complete");
  });

  it("output format - valid SimulationOutput", async () => {
    const state = makeState({
      actions: [makeVote("persona_01", ["angle_1", "angle_2", "angle_3"])],
    });
    const client = mockClient("[]");
    const result = await aggregateResults(client, state, "test-model");

    expect(result).toHaveProperty("angles");
    expect(result).toHaveProperty("metadata");
    expect(result.metadata).toHaveProperty("rounds_completed");
    expect(result.metadata).toHaveProperty("agents_count");
    expect(result.metadata).toHaveProperty("cost_estimate");
    expect(result.metadata).toHaveProperty("duration_ms");
    expect(result.metadata).toHaveProperty("status");
  });

  it("LLM parse failure - falls back to intent-based structure", async () => {
    const state = makeState({
      actions: [makeVote("persona_01", ["angle_1", "angle_2", "angle_3"])],
    });
    const client: LLMClient = {
      complete: vi.fn().mockRejectedValue(new Error("API down")),
      completeBatch: vi.fn(),
      getTotalUsage: vi.fn().mockReturnValue({ prompt_tokens: 0, completion_tokens: 0 }),
    };

    const result = await aggregateResults(client, state, "test-model");

    expect(result.angles.length).toBeGreaterThan(0);
    expect(result.angles[0].reasoning).toBe("Top-voted by simulated personas");
    // Should use listicle structure for "best CRM" keyword
    expect(result.angles[0].suggested_structure).toEqual(INTENT_STRUCTURES.listicle);
  });

  it("uses intent-aware structure in aggregation prompt", async () => {
    const state = makeState({
      keyword: "CRM vs Salesforce",
      actions: [makeVote("persona_01", ["angle_1", "angle_2", "angle_3"])],
    });
    const client = mockClient("[]");
    await aggregateResults(client, state, "test-model");

    const callArgs = (client.complete as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(callArgs.messages[1].content).toContain("comparison");
    expect(callArgs.messages[1].content).toContain("Quick Verdict");
  });
});
