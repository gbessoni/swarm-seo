import type { Persona, LLMClient } from "../types.js";

// 12 named archetypes — seed diversity in persona generation
// These are generic templates. The ICP inference prompt will customize them for the keyword.
const ARCHETYPES = [
  { archetype: "The Skeptical Redditor", bias: "Prove it. Show me data, not hype." },
  { archetype: "The Ready Buyer", bias: "Just tell me which one to buy." },
  { archetype: "The SEO Practitioner", bias: "Will this actually rank?" },
  { archetype: "The Content Manager", bias: "Can my team produce this at scale?" },
  { archetype: "The First-Timer", bias: "ELI5 — I'm just getting started." },
  { archetype: "The Comparison Shopper", bias: "How does X compare to Y?" },
  { archetype: "The Technical Expert", bias: "Skip the basics, go deep." },
  { archetype: "The Budget Optimizer", bias: "What's the cheapest way to do this?" },
  { archetype: "The Social Sharer", bias: "Would I share this on LinkedIn?" },
  { archetype: "The Business Owner", bias: "How does this affect my revenue?" },
  { archetype: "The Journalist", bias: "What's the story? What's new?" },
  { archetype: "The Contrarian", bias: "Everyone's wrong about this." },
];

const ARCHETYPE_BLOCK = ARCHETYPES.map(
  (a) => `- ${a.archetype}: "${a.bias}"`
).join("\n");

export async function generatePersonas(
  client: LLMClient,
  keyword: string,
  targetAudience: string | undefined,
  model: string,
  agentCount: number = 25
): Promise<{ personas: Persona[]; usedFallback: boolean }> {
  const audienceClause = targetAudience
    ? `\nTarget audience: ${targetAudience}`
    : "";

  const minRequired = Math.floor(agentCount * 0.8);

  const archetypeInstruction =
    agentCount <= 12
      ? `Select the ${agentCount} most relevant archetypes for this keyword and customize each one.`
      : `Use all 12 archetypes as starting points, customizing each for the keyword. Add ${agentCount - 12} additional diverse personas beyond these archetypes.`;

  const prompt = `STEP 1 — INFER THE IDEAL CUSTOMER PROFILE (ICP):
Before generating personas, reason about WHO actually types "${keyword}" into Google.
Consider:
- Demographics: age range, income level, life stage, location
- Context: what situation are they in RIGHT NOW? (planning a trip? comparing prices? panicking about logistics?)
- Urgency: is this a casual browse or do they need to act soon?
- Pain points: what problem are they trying to solve? What's their current workaround?
- Decision factors: what will make them click, trust, and convert?
${audienceClause ? `\nHint from the user — target audience: ${targetAudience}` : ""}

STEP 2 — GENERATE ${agentCount} PERSONAS WHO MATCH THE ICP:
Every persona must be someone who would ACTUALLY search for "${keyword}".
Do NOT generate generic marketing personas (no "SEO practitioners", no "content managers", no "journalists" — unless they would genuinely search this term).

Use these archetypes as inspiration for DIVERSITY OF PERSPECTIVE, but customize each for the actual searcher:
${ARCHETYPE_BLOCK}

${archetypeInstruction}

For each persona, provide:
- "name": realistic full name matching likely demographics
- "role": who they are in real life (NOT a marketing persona label — e.g. "retired teacher planning a cruise" not "Content Manager")
- "bias": what they specifically care about when evaluating "${keyword}" content (1 sentence)
- "expertise": array of 2-3 things they know about from personal experience
- "icp_context": 1 sentence about their specific situation right now (e.g. "flying out of LAX at 5am next Tuesday, needs parking sorted tonight")

Return ONLY a JSON array of ${agentCount} objects. No other text.`;

  // Attempt 1
  let personas = await attemptGeneration(client, model, prompt, agentCount);
  if (personas.length >= minRequired) {
    return {
      personas: personas.slice(0, agentCount).map((p, i) => ({
        ...p,
        id: `persona_${String(i + 1).padStart(2, "0")}`,
      })),
      usedFallback: false,
    };
  }

  // Attempt 2 — tighter prompt with ICP context
  const retryPrompt = `Return ONLY a JSON array of ${agentCount} persona objects for the keyword "${keyword}". These must be REAL people who would search this — not marketers. Each object: {"name":"...","role":"...","bias":"...","expertise":["...","..."],"icp_context":"1 sentence about their specific situation right now"}. No explanation. No markdown. Just the array.`;
  personas = await attemptGeneration(client, model, retryPrompt, agentCount);
  if (personas.length >= minRequired) {
    return {
      personas: personas.slice(0, agentCount).map((p, i) => ({
        ...p,
        id: `persona_${String(i + 1).padStart(2, "0")}`,
      })),
      usedFallback: false,
    };
  }

  // Fallback
  return { personas: getFallbackPersonas(), usedFallback: true };
}

async function attemptGeneration(
  client: LLMClient,
  model: string,
  prompt: string,
  agentCount: number
): Promise<Omit<Persona, "id">[]> {
  try {
    const response = await client.complete({
      model,
      messages: [
        {
          role: "system",
          content:
            "You are an ICP (Ideal Customer Profile) analyst and persona generator. Your job is to figure out WHO actually searches a given keyword — their real demographics, life situation, and decision context — then generate personas that match those real people. Never generate generic marketing personas. Every persona must be someone who would genuinely type this query into Google. Return only valid JSON arrays. No markdown fences. No explanation.",
        },
        { role: "user", content: prompt },
      ],
      max_tokens: Math.max(6000, agentCount * 250),
      temperature: 0.9,
    });

    const parsed = parsePersonaResponse(response.content);
    if (parsed.length === 0) {
      console.error(`[persona-gen] LLM returned content but parsing failed. First 500 chars: ${response.content.slice(0, 500)}`);
    } else {
      console.error(`[persona-gen] Successfully parsed ${parsed.length} personas`);
    }
    return parsed;
  } catch (e) {
    console.error(`[persona-gen] LLM call failed:`, e);
    return [];
  }
}

function parsePersonaResponse(raw: string): Omit<Persona, "id">[] {
  // Strip markdown fences
  let cleaned = raw.trim();
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");

  // Find the array
  const start = cleaned.indexOf("[");
  const end = cleaned.lastIndexOf("]");
  if (start === -1 || end === -1 || end <= start) return [];

  try {
    const arr = JSON.parse(cleaned.slice(start, end + 1));
    if (!Array.isArray(arr)) return [];

    return arr
      .filter(
        (item: unknown): item is Record<string, unknown> =>
          typeof item === "object" && item !== null
      )
      .map((item) => ({
        id: "",
        name: String(item.name ?? "Unknown"),
        role: String(item.role ?? "General reader"),
        bias: String(item.bias ?? "No specific bias"),
        expertise: Array.isArray(item.expertise)
          ? item.expertise.map(String)
          : ["general"],
        icp_context: item.icp_context ? String(item.icp_context) : undefined,
      }));
  } catch {
    return [];
  }
}

export function getFallbackPersonas(): Persona[] {
  // Generic but ICP-aware fallback personas — covers common searcher archetypes
  return [
    {
      id: "persona_01",
      name: "Barbara Mitchell",
      role: "Retired school teacher planning a vacation",
      bias: "Wants clear, simple instructions — no confusing jargon",
      expertise: ["trip planning", "budget management", "reading reviews"],
      icp_context: "Flying out early next week, first time trying this kind of service",
    },
    {
      id: "persona_02",
      name: "Mike Torres",
      role: "Small business owner who travels monthly",
      bias: "Price-sensitive, wants to see the total cost upfront",
      expertise: ["comparing deals", "expense tracking", "frequent travel logistics"],
      icp_context: "Looking for a reliable recurring option near the airport",
    },
    {
      id: "persona_03",
      name: "Linda and Frank Davis",
      role: "Retired couple visiting grandchildren across the country",
      bias: "Wants peace of mind — safety and reliability matter most",
      expertise: ["senior travel", "early morning logistics", "hotel quality"],
      icp_context: "5am flight next Tuesday, need somewhere to park and sleep the night before",
    },
    {
      id: "persona_04",
      name: "Jason Kim",
      role: "Young professional booking his first solo trip",
      bias: "Skeptical of deals that sound too good — wants proof it works",
      expertise: ["online research", "Reddit reviews", "price comparison"],
      icp_context: "Never used park-sleep-fly before, found it on a travel forum",
    },
    {
      id: "persona_05",
      name: "Patricia Nguyen",
      role: "Working mom coordinating family travel",
      bias: "Needs it to be easy — no complicated steps with kids in tow",
      expertise: ["family logistics", "booking platforms", "hotel amenities"],
      icp_context: "Flying with two kids under 10, husband is driving them to the hotel",
    },
    {
      id: "persona_06",
      name: "Robert Johnson",
      role: "Budget-conscious retiree on a fixed income",
      bias: "Every dollar counts — show me the savings vs alternatives",
      expertise: ["coupon hunting", "cost comparison", "senior discounts"],
      icp_context: "Comparing this against just paying for airport parking",
    },
    {
      id: "persona_07",
      name: "Sarah Chen",
      role: "Anxious traveler who plans everything in advance",
      bias: "Needs to know exactly what happens step by step — no surprises",
      expertise: ["detailed planning", "reading fine print", "backup plans"],
      icp_context: "Already worried about whether the shuttle will be on time at 4am",
    },
    {
      id: "persona_08",
      name: "Dave Williams",
      role: "Last-minute traveler who just realized he needs parking",
      bias: "Just tell me which one to book RIGHT NOW",
      expertise: ["quick decisions", "mobile booking", "same-day availability"],
      icp_context: "Flight is tomorrow, just realized airport parking is $35/day",
    },
  ];
}
