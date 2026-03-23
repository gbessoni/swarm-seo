import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { createLLMClient } from "./llm/openrouter-client.js";
import { runSimulation } from "./simulation/orchestrator.js";
import type { OrchestratorConfig, KeywordContext } from "./types.js";

const server = new McpServer({
  name: "swarm-mcp",
  version: "1.0.0",
});

server.registerTool(
  "simulate_content_angle",
  {
    description:
      "Simulate a multi-agent debate to predict winning content angles for an SEO keyword. 10-25 AI personas (configurable) with diverse backgrounds propose, critique, and vote on content approaches. Returns ranked angles with engagement scores, specific audience segments, and keyword-intent-aware content structure. Takes ~60-90 seconds.",
    inputSchema: {
      keyword: z
        .string()
        .min(1)
        .max(200)
        .describe("The SEO keyword or topic to analyze."),
      target_audience: z
        .string()
        .max(500)
        .optional()
        .describe(
          "Optional target audience description (e.g., 'startup founders', 'enterprise IT managers')."
        ),
      keyword_context: z
        .object({
          search_volume: z.number().optional(),
          serp_features: z.array(z.string()).optional(),
          related_keywords: z.array(z.string()).optional(),
        })
        .optional()
        .describe(
          "Optional keyword data from a keyword research tool (search volume, SERP features, related keywords)."
        ),
      agent_count: z
        .number()
        .min(10)
        .max(25)
        .optional()
        .describe(
          "Number of AI personas (10-25, default 25). More = deeper debate, slower + costlier."
        ),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ keyword, target_audience, keyword_context, agent_count }, extra) => {
    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) {
      return {
        content: [
          {
            type: "text" as const,
            text: "Error: OPENROUTER_API_KEY environment variable is required. Set it in your MCP server configuration.",
          },
        ],
        isError: true,
      };
    }

    const client = createLLMClient({
      apiKey,
      defaultModel:
        process.env.SWARM_AGENT_MODEL ?? "anthropic/claude-3.5-haiku",
    });

    const config: OrchestratorConfig = {
      agentModel:
        process.env.SWARM_AGENT_MODEL ?? "anthropic/claude-3.5-haiku",
      orchestratorModel:
        process.env.SWARM_ORCHESTRATOR_MODEL ??
        "anthropic/claude-sonnet-4-20250514",
      roundTimeoutMs: 15_000,
      totalTimeoutMs: 180_000,
      agentsPerRound: [5, 8],
      maxCostUsd: 0.50,
      agentCount: agent_count ?? 25,
    };

    try {
      const result = await runSimulation(
        client,
        keyword.trim(),
        target_audience?.trim(),
        keyword_context as KeywordContext | undefined,
        config,
        (progress, total) => {
          // Send MCP progress notification if client supports it
          const progressToken = (
            extra as Record<string, unknown>
          )?._meta as Record<string, unknown> | undefined;
          if (progressToken?.progressToken) {
            extra
              .sendNotification({
                method: "notifications/progress",
                params: {
                  progressToken: progressToken.progressToken as
                    | string
                    | number,
                  progress,
                  total,
                },
              })
              .catch(() => {
                // Progress notifications are best-effort
              });
          } else {
            // Fallback: log to stderr (visible in MCP server logs)
            process.stderr.write(
              `[swarm-mcp] Round ${progress}/${total} complete\n`
            );
          }
        }
      );

      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    } catch (err) {
      return {
        content: [
          {
            type: "text" as const,
            text: `Error: ${err instanceof Error ? err.message : String(err)}`,
          },
        ],
        isError: true,
      };
    }
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
