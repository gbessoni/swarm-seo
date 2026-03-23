import type {
  Persona,
  ContentAngle,
  RoundSummary,
  RoundAction,
  ProposalAction,
  ReactionAction,
  VoteAction,
  LLMRequest,
  LLMClient,
  KeywordContext,
} from "../types.js";

// --- Prompt Builders ---

export function buildProposalPrompt(
  persona: Persona,
  keyword: string,
  targetAudience: string | undefined,
  keywordContext: KeywordContext | undefined
): LLMRequest {
  const audienceClause = targetAudience
    ? `\nTarget audience: ${targetAudience}`
    : "";
  const contextClause = keywordContext
    ? `\nKeyword data: search volume ${keywordContext.search_volume ?? "unknown"}, SERP features: ${(keywordContext.serp_features ?? []).join(", ") || "unknown"}, related keywords: ${(keywordContext.related_keywords ?? []).join(", ") || "none"}`
    : "";

  const icpClause = persona.icp_context
    ? `\nYour current situation: ${persona.icp_context}`
    : "";

  return {
    model: "",
    messages: [
      {
        role: "system",
        content: `You are ${persona.name}, a ${persona.role}. Your bias: ${persona.bias}. Your expertise: ${persona.expertise.join(", ")}.${icpClause}\n\nYou are someone who would ACTUALLY search for "${keyword}" on Google. Think from your real-life perspective — what content would make you click, trust, and take action?`,
      },
      {
        role: "user",
        content: `Propose 1-2 unique content angles for the keyword "${keyword}".${audienceClause}${contextClause}

For each angle, provide a short name (3-5 words) and a description (1-2 sentences explaining why this angle would resonate with REAL searchers like you — not marketers, not SEOs, but the actual person typing this into Google).

Respond in JSON: [{"name": "...", "description": "..."}]`,
      },
    ],
    max_tokens: 300,
    temperature: 0.8,
  };
}

export function buildReactionPrompt(
  persona: Persona,
  keyword: string,
  currentAngles: ContentAngle[],
  recentSummaries: RoundSummary[],
  isContrarian: boolean,
  dominantAngle?: string
): LLMRequest {
  const anglesList = currentAngles
    .map((a) => `- [${a.id}] "${a.name}": ${a.description}`)
    .join("\n");

  const summaryText = recentSummaries
    .map((s) => `Round ${s.round} (${s.type}):\n${s.summary_text}`)
    .join("\n\n");

  const icpClause = persona.icp_context
    ? ` Your current situation: ${persona.icp_context}.`
    : "";
  let systemContent = `You are ${persona.name}, a ${persona.role}. Your bias: ${persona.bias}. Your expertise: ${persona.expertise.join(", ")}.${icpClause}`;

  if (isContrarian && dominantAngle) {
    systemContent += `\n\nOVERRIDE: You are now skeptical of "${dominantAngle}" and must argue against it with specific reasoning.`;
  }

  return {
    model: "",
    messages: [
      { role: "system", content: systemContent },
      {
        role: "user",
        content: `The keyword is "${keyword}". Here are the current content angles:\n${anglesList}\n\nRecent discussion:\n${summaryText}\n\nReact to ONE angle: upvote or downvote with a 1-sentence rationale. Optionally suggest a refinement.\n\nRespond in JSON: {"angle_id": "...", "reaction": "upvote"|"downvote", "rationale": "...", "refinement": "..."}`,
      },
    ],
    max_tokens: 200,
    temperature: 0.7,
  };
}

export function buildVotePrompt(
  persona: Persona,
  keyword: string,
  currentAngles: ContentAngle[]
): LLMRequest {
  const anglesList = currentAngles
    .map((a) => `- [${a.id}] "${a.name}": ${a.description}`)
    .join("\n");

  return {
    model: "",
    messages: [
      {
        role: "system",
        content: `You are ${persona.name}, a ${persona.role}. Your bias: ${persona.bias}.${persona.icp_context ? ` Your situation: ${persona.icp_context}.` : ""}`,
      },
      {
        role: "user",
        content: `The keyword is "${keyword}". From these content angles:\n${anglesList}\n\nRank your top 3 by id. Respond in JSON: {"ranked": ["angle_id_1", "angle_id_2", "angle_id_3"]}`,
      },
    ],
    max_tokens: 100,
    temperature: 0.3,
  };
}

// --- Agent Runner ---

export async function runAgent(
  client: LLMClient,
  request: LLMRequest,
  model: string
): Promise<string> {
  const response = await client.complete({ ...request, model });
  return response.content;
}

// --- Response Parsers ---

export function parseProposalResponse(
  raw: string,
  personaId: string,
  round: number
): ProposalAction {
  const angles = extractAnglesFromJSON(raw, personaId, round);
  return { persona_id: personaId, round, type: "propose", angles };
}

export function parseReactionResponse(
  raw: string,
  personaId: string,
  round: number
): ReactionAction {
  const parsed = extractJSON(raw);
  if (!parsed) {
    return {
      persona_id: personaId,
      round,
      type: "react",
      target_angle_id: "",
      reaction: "upvote",
      rationale: "No response",
    };
  }

  return {
    persona_id: personaId,
    round,
    type: "react",
    target_angle_id: String(parsed.angle_id ?? ""),
    reaction: parsed.reaction === "downvote" ? "downvote" : "upvote",
    rationale: String(parsed.rationale ?? ""),
    refinement: parsed.refinement ? String(parsed.refinement) : undefined,
  };
}

export function parseVoteResponse(
  raw: string,
  personaId: string,
  round: number,
  validAngleIds: string[]
): VoteAction {
  const parsed = extractJSON(raw);
  const ranked: string[] = [];

  if (parsed?.ranked && Array.isArray(parsed.ranked)) {
    for (const id of parsed.ranked) {
      const strId = String(id);
      if (validAngleIds.includes(strId) && !ranked.includes(strId)) {
        ranked.push(strId);
      }
      if (ranked.length >= 3) break;
    }
  }

  // Pad with random valid IDs if we don't have 3
  for (const id of validAngleIds) {
    if (ranked.length >= 3) break;
    if (!ranked.includes(id)) ranked.push(id);
  }

  return {
    persona_id: personaId,
    round,
    type: "vote",
    ranked_angle_ids: [ranked[0] ?? "", ranked[1] ?? "", ranked[2] ?? ""],
  };
}

// --- Helpers ---

function extractJSON(raw: string): Record<string, unknown> | null {
  let cleaned = raw.trim();
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");

  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;

  try {
    return JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return null;
  }
}

function extractAnglesFromJSON(
  raw: string,
  personaId: string,
  round: number
): ContentAngle[] {
  let cleaned = raw.trim();
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");

  const start = cleaned.indexOf("[");
  const end = cleaned.lastIndexOf("]");
  if (start === -1 || end === -1 || end <= start) return [];

  try {
    const arr = JSON.parse(cleaned.slice(start, end + 1));
    if (!Array.isArray(arr)) return [];

    return arr
      .filter(
        (item: unknown): item is Record<string, unknown> =>
          typeof item === "object" && item !== null && "name" in item
      )
      .slice(0, 2)
      .map((item, i) => ({
        id: `angle_${round}_${personaId}_${i + 1}`,
        name: String(item.name ?? "Untitled"),
        description: String(item.description ?? ""),
        proposed_by: personaId,
        round_proposed: round,
      }));
  } catch {
    return [];
  }
}
