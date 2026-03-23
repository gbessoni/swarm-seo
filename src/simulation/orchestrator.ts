import type {
  SimulationState,
  SimulationOutput,
  LLMClient,
  OrchestratorConfig,
  ProgressCallback,
  KeywordContext,
  Persona,
  ContentAngle,
  RoundAction,
  RoundSummary,
  ReactionAction,
} from "../types.js";
import { generatePersonas } from "./persona-generator.js";
import {
  buildProposalPrompt,
  buildReactionPrompt,
  buildVotePrompt,
  runAgent,
  parseProposalResponse,
  parseReactionResponse,
  parseVoteResponse,
} from "./agent-runner.js";
import { aggregateResults } from "./result-aggregator.js";
import { estimateCost } from "../llm/openrouter-client.js";

export async function runSimulation(
  client: LLMClient,
  keyword: string,
  targetAudience: string | undefined,
  keywordContext: KeywordContext | undefined,
  config: OrchestratorConfig,
  onProgress?: ProgressCallback
): Promise<SimulationOutput> {
  // Step 1: Generate personas (use agentModel — faster/cheaper for JSON generation)
  const { personas, usedFallback } = await generatePersonas(
    client,
    keyword,
    targetAudience,
    config.agentModel,
    config.agentCount
  );

  const totalRounds = usedFallback ? 5 : 10;
  const proposalRounds = usedFallback ? 1 : 2;
  const voteRoundsStart = usedFallback ? 4 : 9;

  const state: SimulationState = {
    keyword,
    target_audience: targetAudience,
    keyword_context: keywordContext,
    personas,
    angles: [],
    actions: [],
    round_summaries: [],
    current_round: 0,
    status: "running",
    cumulative_duration_ms: 0,
    total_tokens: { ...client.getTotalUsage() },
  };

  onProgress?.(0, totalRounds);

  let skipToVote = false;
  let skipToAggregation = false;

  // Step 2-4: Run rounds
  for (let round = 1; round <= totalRounds; round++) {
    if (skipToAggregation) break;

    // If we need to skip to vote, jump to the last 2 rounds
    if (skipToVote && round < voteRoundsStart) {
      continue;
    }

    const roundStart = Date.now();
    let roundActions: RoundAction[] = [];

    if (round <= proposalRounds) {
      // Proposal rounds
      roundActions = await runProposalRound(
        client,
        state,
        round,
        config,
        usedFallback
      );
    } else if (round >= voteRoundsStart) {
      // Vote rounds — ALL agents vote
      roundActions = await runVoteRound(client, state, round, config);
    } else {
      // Reaction rounds
      roundActions = await runReactionRound(
        client,
        state,
        round,
        config,
        usedFallback
      );
    }

    const roundDuration = Date.now() - roundStart;

    // Record actions and summary
    state.actions.push(...roundActions);
    const summary = buildRoundSummary(round, roundActions, state.angles);
    state.round_summaries.push({ ...summary, duration_ms: roundDuration });
    state.current_round = round;
    state.cumulative_duration_ms += roundDuration;
    state.total_tokens = { ...client.getTotalUsage() };

    onProgress?.(round, totalRounds);

    // Degradation checks (only during reaction rounds)
    if (round > proposalRounds && round < voteRoundsStart) {
      if (roundDuration > config.roundTimeoutMs) {
        state.status = "degraded";
        skipToVote = true;
      }
      if (state.cumulative_duration_ms > config.totalTimeoutMs) {
        state.status = "degraded";
        skipToAggregation = true;
      }
    }

    // Cost check
    const currentCost = estimateCost(state.total_tokens, config.agentModel);
    if (currentCost > config.maxCostUsd) {
      state.status = "degraded";
      skipToAggregation = true;
    }
  }

  // Step 5: Aggregate
  if (state.status === "running") {
    state.status = "complete";
  }

  return aggregateResults(client, state, config.orchestratorModel);
}

// --- Round Runners ---

async function runProposalRound(
  client: LLMClient,
  state: SimulationState,
  round: number,
  config: OrchestratorConfig,
  usedFallback: boolean
): Promise<RoundAction[]> {
  const selected = usedFallback
    ? state.personas
    : selectRandomAgents(state.personas, config.agentsPerRound[0], config.agentsPerRound[1]);

  const requests = selected.map((p) =>
    buildProposalPrompt(p, state.keyword, state.target_audience, state.keyword_context)
  );

  const responses = await client.completeBatch(
    requests.map((r) => ({ ...r, model: config.agentModel }))
  );

  const actions: RoundAction[] = [];
  for (let i = 0; i < selected.length; i++) {
    const action = parseProposalResponse(
      responses[i].content,
      selected[i].id,
      round
    );
    // Add new angles to state
    for (const angle of action.angles) {
      state.angles.push(angle);
    }
    actions.push(action);
  }

  return actions;
}

async function runReactionRound(
  client: LLMClient,
  state: SimulationState,
  round: number,
  config: OrchestratorConfig,
  usedFallback: boolean
): Promise<RoundAction[]> {
  const selected = usedFallback
    ? state.personas
    : selectRandomAgents(state.personas, config.agentsPerRound[0], config.agentsPerRound[1]);

  // Convergence detection
  const { converged, dominantAngleName } = detectConvergence(state, round);
  const contrarianIds = new Set<string>();
  if (converged) {
    // Mark 3 random agents as contrarian
    const shuffled = [...selected].sort(() => Math.random() - 0.5);
    for (let i = 0; i < Math.min(3, shuffled.length); i++) {
      contrarianIds.add(shuffled[i].id);
    }
  }

  const recentSummaries = getRecentSummaries(state.round_summaries, 3);

  const requests = selected.map((p) =>
    buildReactionPrompt(
      p,
      state.keyword,
      state.angles,
      recentSummaries,
      contrarianIds.has(p.id),
      dominantAngleName
    )
  );

  const responses = await client.completeBatch(
    requests.map((r) => ({ ...r, model: config.agentModel }))
  );

  return selected.map((p, i) =>
    parseReactionResponse(responses[i].content, p.id, round)
  );
}

async function runVoteRound(
  client: LLMClient,
  state: SimulationState,
  round: number,
  config: OrchestratorConfig
): Promise<RoundAction[]> {
  // ALL personas vote in vote rounds
  const requests = state.personas.map((p) =>
    buildVotePrompt(p, state.keyword, state.angles)
  );

  const validIds = state.angles.map((a) => a.id);

  const responses = await client.completeBatch(
    requests.map((r) => ({ ...r, model: config.agentModel }))
  );

  return state.personas.map((p, i) =>
    parseVoteResponse(responses[i].content, p.id, round, validIds)
  );
}

// --- Helpers ---

export function selectRandomAgents(
  personas: Persona[],
  min: number,
  max: number
): Persona[] {
  const count = min + Math.floor(Math.random() * (max - min + 1));
  const shuffled = [...personas].sort(() => Math.random() - 0.5);
  return shuffled.slice(0, Math.min(count, personas.length));
}

function buildRoundSummary(
  round: number,
  actions: RoundAction[],
  allAngles: ContentAngle[]
): RoundSummary {
  const lines: string[] = [];

  for (const action of actions) {
    if (action.type === "propose") {
      for (const angle of action.angles) {
        lines.push(`ANGLE: ${angle.name} — ${angle.description}`);
      }
    } else if (action.type === "react") {
      const angle = allAngles.find((a) => a.id === action.target_angle_id);
      const arrow = action.reaction === "upvote" ? "UP" : "DOWN";
      lines.push(
        `ANGLE: ${angle?.name ?? "unknown"} — ${arrow} — ${action.rationale}`
      );
    } else if (action.type === "vote") {
      const names = action.ranked_angle_ids
        .map((id) => allAngles.find((a) => a.id === id)?.name ?? "unknown")
        .join(", ");
      lines.push(`RANKED: 1. ${names.split(", ")[0]}, 2. ${names.split(", ")[1]}, 3. ${names.split(", ")[2]}`);
    }
  }

  // Truncate to ~500 tokens (~2000 chars)
  const summaryText = lines.join("\n").slice(0, 2000);

  const type: RoundSummary["type"] =
    actions[0]?.type === "propose"
      ? "proposal"
      : actions[0]?.type === "vote"
        ? "vote"
        : "reaction";

  return { round, type, summary_text: summaryText, duration_ms: 0 };
}

function detectConvergence(
  state: SimulationState,
  currentRound: number
): { converged: boolean; dominantAngleName?: string } {
  if (currentRound < 5) return { converged: false };

  const reactions = state.actions.filter(
    (a): a is ReactionAction => a.type === "react"
  );
  if (reactions.length === 0) return { converged: false };

  const upvoteCounts = new Map<string, number>();
  let totalUpvotes = 0;

  for (const r of reactions) {
    if (r.reaction === "upvote") {
      upvoteCounts.set(r.target_angle_id, (upvoteCounts.get(r.target_angle_id) ?? 0) + 1);
      totalUpvotes++;
    }
  }

  if (totalUpvotes === 0) return { converged: false };

  for (const [angleId, count] of upvoteCounts) {
    if (count / totalUpvotes > 0.8) {
      const angle = state.angles.find((a) => a.id === angleId);
      return { converged: true, dominantAngleName: angle?.name };
    }
  }

  return { converged: false };
}

function getRecentSummaries(
  summaries: RoundSummary[],
  count: number
): RoundSummary[] {
  return summaries.slice(-count);
}
