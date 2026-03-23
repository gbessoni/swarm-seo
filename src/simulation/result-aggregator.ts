import type {
  SimulationState,
  AngleResult,
  SimulationOutput,
  LLMClient,
  VoteAction,
  Persona,
} from "../types.js";
import { estimateCost } from "../llm/openrouter-client.js";

// --- Keyword Intent Detection ---

export type ContentIntent =
  | "comparison"
  | "listicle"
  | "how-to"
  | "explainer"
  | "pricing"
  | "local"
  | "general";

export function detectKeywordIntent(keyword: string): ContentIntent {
  const kw = keyword.toLowerCase();

  if (/\bvs\b|compare|comparison|versus|difference/.test(kw))
    return "comparison";
  if (/\bbest\b|top \d|review/.test(kw))
    return "listicle";
  if (/\bhow to\b|guide|tutorial|step/.test(kw))
    return "how-to";
  if (/\bwhat is\b|definition|meaning|explain/.test(kw))
    return "explainer";
  if (/\bprice|cost|pricing|cheap|affordable/.test(kw))
    return "pricing";
  if (/\bnear me\b|\blocal\b|\bin my (city|area|town)\b/.test(kw))
    return "local";

  return "general";
}

export const INTENT_STRUCTURES: Record<ContentIntent, string[]> = {
  comparison: [
    "Quick Verdict",
    "Feature Comparison Table",
    "Pricing Comparison",
    "Use Case Breakdown",
    "Winner by Category",
    "FAQ",
  ],
  listicle: [
    "Our Top Pick",
    "Quick Comparison Table",
    "Detailed Reviews",
    "How We Evaluated",
    "Best For [Segment]",
    "FAQ",
  ],
  "how-to": [
    "Prerequisites",
    "Step-by-Step Guide",
    "Common Mistakes",
    "Troubleshooting",
    "Expected Results",
    "FAQ",
  ],
  explainer: [
    "TL;DR Definition",
    "How It Works",
    "Real-World Examples",
    "Common Misconceptions",
    "When You Need This",
    "FAQ",
  ],
  pricing: [
    "Quick Price Summary",
    "Pricing Tiers Table",
    "Hidden Costs to Watch",
    "Value Per Dollar",
    "Free Alternatives",
    "FAQ",
  ],
  local: [
    "Top Picks Near You",
    "Pricing & Hours",
    "What to Expect",
    "Insider Tips",
    "Alternatives",
    "FAQ",
  ],
  general: [
    "Key Takeaway",
    "What You Need to Know",
    "Deep Dive",
    "Expert Perspective",
    "Next Steps",
  ],
};

// --- Audience Segment Mapping ---
// Segments are derived from the persona's ICP context and role, not hardcoded marketing labels.
// The goal: segments should describe WHO is searching, not what job they have.

export function mapPersonaToSegment(persona: Persona): string {
  // Use icp_context first — it's the most specific signal about the real searcher
  const context = persona.icp_context ?? "";
  const text = `${persona.role} ${persona.bias} ${context}`.toLowerCase();

  // Travel / logistics intent
  if (/early morning|red.?eye|5\s?am|6\s?am|dawn|overnight/i.test(text))
    return "Early-morning flyers";
  if (/family|kids|grandkid|children|spouse|couple/i.test(text))
    return "Families & couples";
  if (/retire|senior|older|60|65|70|empty.?nest|fixed income/i.test(text))
    return "Retirees & seniors";
  if (/business trip|corporate|frequent flyer|work travel/i.test(text))
    return "Business travelers";
  if (/budget|cheap|save|frugal|cost|afford|price/i.test(text))
    return "Budget-conscious travelers";
  if (/first time|never|new to|don.?t know|confused|overwhelm/i.test(text))
    return "First-time users";
  if (/anxious|worr(y|ied)|stress|nervous|paranoid|safe/i.test(text))
    return "Anxious planners";
  if (/solo|alone|single|independent/i.test(text))
    return "Solo travelers";
  if (/vacation|cruise|holiday|getaway|resort/i.test(text))
    return "Vacation travelers";
  if (/review|research|compare|option|which one/i.test(text))
    return "Active researchers";
  if (/last.?minute|urgent|tomorrow|tonight|soon/i.test(text))
    return "Last-minute bookers";

  // Fallback: derive from role if nothing else matches
  if (/buy|purchas|shop|book/i.test(text)) return "Ready buyers";
  if (/skeptic|doubt|prove|scam/i.test(text)) return "Skeptics";

  // Use the first few words of role as the segment name
  const roleSegment = persona.role.split(/[,.]/)[ 0]?.trim();
  if (roleSegment && roleSegment.length < 40) return roleSegment;

  return "General audience";
}

export function computeAudienceSegments(
  state: SimulationState
): Map<string, string[]> {
  const voteActions = state.actions.filter(
    (a): a is VoteAction => a.type === "vote"
  );

  // Deduplicate: latest vote per persona
  const latestVoteByPersona = new Map<string, VoteAction>();
  for (const vote of voteActions) {
    const existing = latestVoteByPersona.get(vote.persona_id);
    if (!existing || vote.round > existing.round) {
      latestVoteByPersona.set(vote.persona_id, vote);
    }
  }

  // Build persona lookup
  const personaById = new Map(state.personas.map((p) => [p.id, p]));

  // For each angle, collect segments of personas who voted for it
  const angleSegments = new Map<string, Map<string, number>>();
  for (const angle of state.angles) {
    angleSegments.set(angle.id, new Map());
  }

  for (const vote of latestVoteByPersona.values()) {
    const persona = personaById.get(vote.persona_id);
    if (!persona) continue;
    const segment = mapPersonaToSegment(persona);

    for (const angleId of vote.ranked_angle_ids) {
      const segmentCounts = angleSegments.get(angleId);
      if (segmentCounts) {
        segmentCounts.set(segment, (segmentCounts.get(segment) ?? 0) + 1);
      }
    }
  }

  // Return top 2-3 segments per angle
  const result = new Map<string, string[]>();
  for (const [angleId, segmentCounts] of angleSegments) {
    const sorted = [...segmentCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .filter(([seg]) => seg !== "General audience") // prefer specific segments
      .slice(0, 3)
      .map(([seg]) => seg);

    // If no specific segments, fall back
    if (sorted.length === 0) sorted.push("General audience");
    result.set(angleId, sorted);
  }

  return result;
}

// --- Engagement Scoring ---

export function computeEngagementScores(
  state: SimulationState
): Map<string, number> {
  const voteActions = state.actions.filter(
    (a): a is VoteAction => a.type === "vote"
  );

  const totalVoters = new Set(voteActions.map((v) => v.persona_id)).size;
  if (totalVoters === 0) {
    return new Map(state.angles.map((a) => [a.id, 0]));
  }

  const topThreeCounts = new Map<string, number>();
  for (const angle of state.angles) {
    topThreeCounts.set(angle.id, 0);
  }

  // Deduplicate: use only the latest vote per persona
  const latestVoteByPersona = new Map<string, VoteAction>();
  for (const vote of voteActions) {
    const existing = latestVoteByPersona.get(vote.persona_id);
    if (!existing || vote.round > existing.round) {
      latestVoteByPersona.set(vote.persona_id, vote);
    }
  }

  for (const vote of latestVoteByPersona.values()) {
    for (const angleId of vote.ranked_angle_ids) {
      if (topThreeCounts.has(angleId)) {
        topThreeCounts.set(angleId, (topThreeCounts.get(angleId) ?? 0) + 1);
      }
    }
  }

  const scores = new Map<string, number>();
  for (const [angleId, count] of topThreeCounts) {
    scores.set(angleId, Math.round((count / totalVoters) * 100));
  }

  return scores;
}

// --- Aggregation ---

export async function aggregateResults(
  client: LLMClient,
  state: SimulationState,
  model: string
): Promise<SimulationOutput> {
  const scores = computeEngagementScores(state);
  const segments = computeAudienceSegments(state);
  const intent = detectKeywordIntent(state.keyword);
  const intentStructure = INTENT_STRUCTURES[intent];

  // Sort angles by score, take top 5
  const sortedAngles = [...state.angles]
    .map((a) => ({ angle: a, score: scores.get(a.id) ?? 0 }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);

  const metadata = {
    rounds_completed: state.current_round,
    agents_count: state.personas.length,
    cost_estimate: estimateCost(state.total_tokens, model),
    duration_ms: state.cumulative_duration_ms,
    status: state.status as "complete" | "partial" | "degraded",
  };

  // Collect sample reactions for context
  const sampleReactions = state.actions
    .filter((a) => a.type === "react")
    .slice(0, 15)
    .map((a) => {
      if (a.type !== "react") return "";
      const angle = state.angles.find((ang) => ang.id === a.target_angle_id);
      return `${a.reaction === "upvote" ? "👍" : "👎"} "${angle?.name ?? "unknown"}": ${a.rationale}`;
    })
    .filter(Boolean)
    .join("\n");

  const anglesDescription = sortedAngles
    .map(
      (sa) =>
        `- "${sa.angle.name}" (score: ${sa.score}/100): ${sa.angle.description}`
    )
    .join("\n");

  try {
    const response = await client.complete({
      model,
      messages: [
        {
          role: "system",
          content:
            "You are a content strategy analyst specializing in search intent and ICP (Ideal Customer Profile) analysis. Your job is to analyze debate results from real searcher personas — not marketers — and explain why certain content angles resonate with the actual humans who type this query into Google.",
        },
        {
          role: "user",
          content: `Keyword: "${state.keyword}"${state.target_audience ? `\nAudience: ${state.target_audience}` : ""}
Detected intent: ${intent}
Suggested structure template: ${JSON.stringify(intentStructure)}

Top content angles from a ${state.personas.length}-persona debate (${state.current_round} rounds):
${anglesDescription}

Sample reactions from the debate:
${sampleReactions}

For each of the top ${sortedAngles.length} angles, provide:
1. A polished 1-2 sentence description
2. Why this angle beats alternatives (1 sentence)
3. Customized content structure based on the template above (array of 4-6 section headings, adapted for this specific angle)

Respond in JSON: [{"description": "...", "reasoning": "...", "suggested_structure": [...]}]`,
        },
      ],
      max_tokens: 1500,
      temperature: 0.4,
    });

    const results = parseAggregationResponse(response.content, sortedAngles.length);

    return {
      angles: sortedAngles.map((sa, i) => ({
        description: results[i]?.description ?? sa.angle.description,
        engagement_score: sa.score,
        audience_segments: segments.get(sa.angle.id) ?? ["General audience"],
        reasoning: results[i]?.reasoning ?? "Top-voted by simulated personas",
        suggested_structure: results[i]?.suggested_structure ?? intentStructure,
      })),
      metadata,
    };
  } catch {
    // Fallback: scores-only output with intent-based structure
    return {
      angles: sortedAngles.map((sa) => ({
        description: sa.angle.description,
        engagement_score: sa.score,
        audience_segments: segments.get(sa.angle.id) ?? ["General audience"],
        reasoning: "Top-voted by simulated personas",
        suggested_structure: intentStructure,
      })),
      metadata,
    };
  }
}

interface ParsedAngle {
  description: string;
  reasoning: string;
  suggested_structure: string[];
}

function parseAggregationResponse(
  raw: string,
  expectedCount: number
): ParsedAngle[] {
  let cleaned = raw.trim();
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");

  const start = cleaned.indexOf("[");
  const end = cleaned.lastIndexOf("]");
  if (start === -1 || end === -1 || end <= start) return [];

  try {
    const arr = JSON.parse(cleaned.slice(start, end + 1));
    if (!Array.isArray(arr)) return [];

    return arr.slice(0, expectedCount).map((item: Record<string, unknown>) => ({
      description: String(item.description ?? ""),
      reasoning: String(item.reasoning ?? ""),
      suggested_structure: Array.isArray(item.suggested_structure)
        ? item.suggested_structure.map(String)
        : [],
    }));
  } catch {
    return [];
  }
}
