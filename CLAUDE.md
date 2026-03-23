# Swarm MCP — Content Angle Prediction

MCP server that simulates multi-agent debates to predict winning content angles for SEO keywords.

## Quick Start

```bash
npm install
npm run build
OPENROUTER_API_KEY=your-key node server/index.js
```

## Commands

- `npm run build` — Bundle TypeScript → `server/index.js` (esbuild)
- `npm test` — Run all tests (vitest)
- `npm run test:watch` — Watch mode
- `npm run dev` — Start MCP server (requires OPENROUTER_API_KEY env var)

## Architecture

```
src/
├── index.ts                      # MCP server entry, tool registration
├── types.ts                      # All shared TypeScript interfaces
├── llm/
│   └── openrouter-client.ts      # OpenRouter API client (retry, timeout, token tracking)
└── simulation/
    ├── orchestrator.ts           # 10-round simulation loop (core logic)
    ├── persona-generator.ts      # Batch persona generation + fallback templates
    ├── agent-runner.ts           # Per-agent prompt construction + JSON parsing
    └── result-aggregator.ts      # Engagement scoring + final LLM ranking
```

## How It Works

1. **Persona Generation** — 1 LLM call generates 25 diverse audience personas
2. **Proposal Rounds (1-2)** — 5-8 agents propose content angles
3. **Reaction Rounds (3-8)** — 5-8 agents debate (upvote/downvote/critique)
4. **Vote Rounds (9-10)** — All 25 agents rank their top 3 angles
5. **Aggregation** — 1 LLM call ranks and explains the top angles

## Environment Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `OPENROUTER_API_KEY` | Yes | — | OpenRouter API key |
| `SWARM_AGENT_MODEL` | No | `anthropic/claude-3.5-haiku` | Model for agent responses (fast/cheap) |
| `SWARM_ORCHESTRATOR_MODEL` | No | `anthropic/claude-sonnet-4-20250514` | Model for persona gen + aggregation (smart) |

## Testing

All tests use mocked LLM clients — no API calls needed to run tests.

```bash
npm test
```

## Cost & Performance

- ~$0.03 per simulation (Haiku-class pricing via OpenRouter)
- ~60-90 seconds per run
- Automatic degradation if latency exceeds budget
