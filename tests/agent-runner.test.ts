import { describe, it, expect, vi } from "vitest";
import {
  buildProposalPrompt,
  buildReactionPrompt,
  buildVotePrompt,
  parseProposalResponse,
  parseReactionResponse,
  parseVoteResponse,
} from "../src/simulation/agent-runner.js";
import type { Persona, ContentAngle, RoundSummary } from "../src/types.js";

const persona: Persona = {
  id: "persona_01",
  name: "Alex Chen",
  role: "SEO specialist",
  bias: "Data-driven",
  expertise: ["technical SEO", "analytics"],
};

const angles: ContentAngle[] = [
  { id: "angle_1", name: "Comparison Guide", description: "Compare top options", proposed_by: "persona_01", round_proposed: 1 },
  { id: "angle_2", name: "How-To Tutorial", description: "Step by step guide", proposed_by: "persona_02", round_proposed: 1 },
];

const summaries: RoundSummary[] = [
  { round: 1, type: "proposal", summary_text: "ANGLE: Comparison Guide — Compare top options", duration_ms: 2000 },
];

describe("agent-runner prompts", () => {
  it("buildProposalPrompt - basic", () => {
    const req = buildProposalPrompt(persona, "best CRM", undefined, undefined);

    expect(req.messages[0].content).toContain("Alex Chen");
    expect(req.messages[0].content).toContain("SEO specialist");
    expect(req.messages[1].content).toContain("best CRM");
    expect(req.temperature).toBe(0.8);
  });

  it("buildProposalPrompt - with audience + context", () => {
    const req = buildProposalPrompt(persona, "best CRM", "startup founders", {
      search_volume: 12000,
      serp_features: ["featured snippet", "PAA"],
      related_keywords: ["CRM comparison", "CRM pricing"],
    });

    expect(req.messages[1].content).toContain("startup founders");
    expect(req.messages[1].content).toContain("12000");
    expect(req.messages[1].content).toContain("featured snippet");
  });

  it("buildReactionPrompt - standard", () => {
    const req = buildReactionPrompt(persona, "best CRM", angles, summaries, false);

    expect(req.messages[0].content).toContain("Alex Chen");
    expect(req.messages[1].content).toContain("angle_1");
    expect(req.messages[1].content).toContain("Comparison Guide");
    expect(req.messages[1].content).toContain("Round 1");
    expect(req.messages[0].content).not.toContain("OVERRIDE");
  });

  it("buildReactionPrompt - contrarian", () => {
    const req = buildReactionPrompt(
      persona, "best CRM", angles, summaries, true, "Comparison Guide"
    );

    expect(req.messages[0].content).toContain("OVERRIDE");
    expect(req.messages[0].content).toContain("Comparison Guide");
    expect(req.messages[0].content).toContain("skeptical");
  });

  it("buildVotePrompt - lists all angle IDs", () => {
    const req = buildVotePrompt(persona, "best CRM", angles);

    expect(req.messages[1].content).toContain("angle_1");
    expect(req.messages[1].content).toContain("angle_2");
    expect(req.messages[1].content).toContain("top 3");
    expect(req.temperature).toBe(0.3);
  });
});

describe("agent-runner parsers", () => {
  it("parseProposalResponse - valid JSON", () => {
    const raw = '[{"name": "Cost Analysis", "description": "Break down pricing"}]';
    const action = parseProposalResponse(raw, "persona_01", 1);

    expect(action.type).toBe("propose");
    expect(action.angles).toHaveLength(1);
    expect(action.angles[0].name).toBe("Cost Analysis");
    expect(action.angles[0].proposed_by).toBe("persona_01");
  });

  it("parseProposalResponse - malformed returns empty", () => {
    const action = parseProposalResponse("not json!", "persona_01", 1);

    expect(action.type).toBe("propose");
    expect(action.angles).toHaveLength(0);
  });

  it("parseReactionResponse - upvote", () => {
    const raw = '{"angle_id": "angle_1", "reaction": "upvote", "rationale": "Great approach"}';
    const action = parseReactionResponse(raw, "persona_01", 3);

    expect(action.type).toBe("react");
    expect(action.reaction).toBe("upvote");
    expect(action.target_angle_id).toBe("angle_1");
    expect(action.rationale).toBe("Great approach");
  });

  it("parseReactionResponse - downvote", () => {
    const raw = '{"angle_id": "angle_2", "reaction": "downvote", "rationale": "Too generic"}';
    const action = parseReactionResponse(raw, "persona_01", 4);

    expect(action.reaction).toBe("downvote");
  });

  it("parseVoteResponse - valid IDs", () => {
    const raw = '{"ranked": ["angle_1", "angle_2", "angle_1"]}';
    const action = parseVoteResponse(raw, "persona_01", 9, ["angle_1", "angle_2"]);

    expect(action.type).toBe("vote");
    expect(action.ranked_angle_ids[0]).toBe("angle_1");
    expect(action.ranked_angle_ids[1]).toBe("angle_2");
    // Duplicate angle_1 filtered, padded with remaining valid IDs
  });

  it("parseVoteResponse - invalid IDs graceful fallback", () => {
    const raw = '{"ranked": ["nope", "invalid", "bad"]}';
    const action = parseVoteResponse(raw, "persona_01", 9, ["angle_1", "angle_2"]);

    expect(action.type).toBe("vote");
    // Should be padded with valid IDs
    expect(action.ranked_angle_ids[0]).toBe("angle_1");
    expect(action.ranked_angle_ids[1]).toBe("angle_2");
  });
});
