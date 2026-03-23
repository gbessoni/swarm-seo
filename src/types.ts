// --- Persona & Agent Types ---

export interface Persona {
  id: string;
  name: string;
  role: string;
  bias: string;
  expertise: string[];
  icp_context?: string; // situational context — why this person is searching right now
}

// --- Content Angle Types ---

export interface ContentAngle {
  id: string;
  name: string;
  description: string;
  proposed_by: string;
  round_proposed: number;
}

// --- Round Action Types ---

export interface ProposalAction {
  persona_id: string;
  round: number;
  type: "propose";
  angles: ContentAngle[];
}

export interface ReactionAction {
  persona_id: string;
  round: number;
  type: "react";
  target_angle_id: string;
  reaction: "upvote" | "downvote";
  rationale: string;
  refinement?: string;
}

export interface VoteAction {
  persona_id: string;
  round: number;
  type: "vote";
  ranked_angle_ids: [string, string, string];
}

export type RoundAction = ProposalAction | ReactionAction | VoteAction;

// --- Round Summary ---

export interface RoundSummary {
  round: number;
  type: "proposal" | "reaction" | "vote";
  summary_text: string;
  duration_ms: number;
}

// --- Simulation State ---

export interface KeywordContext {
  search_volume?: number;
  serp_features?: string[];
  related_keywords?: string[];
}

export interface SimulationState {
  keyword: string;
  target_audience?: string;
  keyword_context?: KeywordContext;
  personas: Persona[];
  angles: ContentAngle[];
  actions: RoundAction[];
  round_summaries: RoundSummary[];
  current_round: number;
  status: "running" | "complete" | "partial" | "degraded";
  cumulative_duration_ms: number;
  total_tokens: { prompt_tokens: number; completion_tokens: number };
}

// --- Output Types ---

export interface AngleResult {
  description: string;
  engagement_score: number;
  audience_segments: string[];
  reasoning: string;
  suggested_structure: string[];
}

export interface SimulationOutput {
  angles: AngleResult[];
  metadata: {
    rounds_completed: number;
    agents_count: number;
    cost_estimate: number;
    duration_ms: number;
    status: "complete" | "partial" | "degraded";
  };
}

// --- LLM Types ---

export interface LLMMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface LLMRequest {
  model: string;
  messages: LLMMessage[];
  max_tokens: number;
  temperature: number;
}

export interface LLMResponse {
  content: string;
  usage: { prompt_tokens: number; completion_tokens: number };
}

// --- LLM Client Interface ---

export interface LLMClient {
  complete(request: LLMRequest): Promise<LLMResponse>;
  completeBatch(requests: LLMRequest[]): Promise<LLMResponse[]>;
  getTotalUsage(): { prompt_tokens: number; completion_tokens: number };
}

// --- Orchestrator Config ---

export interface OrchestratorConfig {
  agentModel: string;
  orchestratorModel: string;
  roundTimeoutMs: number;
  totalTimeoutMs: number;
  agentsPerRound: [number, number];
  maxCostUsd: number;
  agentCount: number;
}

export type ProgressCallback = (progress: number, total: number) => void;
