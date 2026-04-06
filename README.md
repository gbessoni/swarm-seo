# Swarm SEO

15 AI personas debate and vote on the winning content angle for any SEO keyword.

Feed it a keyword. Get back a ranked list of angles, the winning blueprint (hook, narrative arc, spike moments, save triggers), and YouTube-ready titles, thumbnails, and tags — all grounded in what real audience segments actually want to click, save, and share.

**$0.30–$0.35 per run. ~30 seconds.**

---

## How It Works

1. **Persona Generation** — 15 diverse audience personas are generated (demographics, expertise, biases, search intent)
2. **Proposal Rounds (1–2)** — agents propose distinct content angles for the keyword
3. **Reaction Rounds (3–8)** — agents debate: upvote, downvote, critique each angle
4. **Vote Rounds (9–10)** — all agents rank their top 3 angles
5. **Blueprint** — the winning angle gets a full content blueprint: hooks, narrative arc with spike moments, save triggers, GIST gap analysis, YouTube assets

The simulation maps directly to **topical mesh planning**: 15 agents debating angles IS the topical authority research step, automated. Use the output to plan which pages to build before you write a single word.

---

## Usage

### CLI

```bash
# Install dependencies
npm install

# Run with Anthropic API (recommended)
ANTHROPIC_API_KEY=your-key bun run.mjs "your keyword here"

# Run with OpenRouter
OPENROUTER_API_KEY=your-key bun run.mjs "your keyword here"

# Pipe to formatted output
ANTHROPIC_API_KEY=your-key bun run.mjs "emergency dentist fort worth" | bun format.mjs "emergency dentist fort worth"
```

### As an MCP Server (Claude Code / Claude Desktop)

```bash
npm run build
```

Add to your Claude config (`~/.claude/claude_desktop_config.json` or `settings.json`):

```json
{
  "mcpServers": {
    "swarm-seo": {
      "command": "node",
      "args": ["/path/to/swarm-seo/server/index.js"],
      "env": {
        "OPENROUTER_API_KEY": "your-key"
      }
    }
  }
}
```

Then in Claude: `use swarm-seo to find the best angle for "accountability buddy app"`

---

## Output

```
Swarm complete — "emergency dentist fort worth" | 15 agents, 10 rounds | $0.32 | 29s

Winning Angle (#1, score: 100)
A verified insurance directory showing exact co-pay amounts before patients
pick up the phone — eliminating the $340 surprise bill nightmare.

Blueprint: 22-min video / ~3,300-word blog — 6 segments
  Hook: "Most insurance accepted" has cost Fort Worth patients $340 avg...
  Spike @ 5:50: Same procedure — $1,240 out-of-network vs $187 in-network
  Save Trigger: Insurance Co-Pay Master Table (Delta, BCBS, Aetna, Cigna)
  GIST: No top-10 result has procedure-code-level co-pays for local practices
  H1: Fort Worth Emergency Dentist Insurance Directory: Exact Co-Pays...
  Tags: emergency dentist fort worth, fort worth dentist accepts bcbs...
```

---

## Environment Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `ANTHROPIC_API_KEY` | Yes* | — | Anthropic API key (direct) |
| `OPENROUTER_API_KEY` | Yes* | — | OpenRouter API key |
| `SWARM_AGENT_MODEL` | No | `claude-haiku-4-5` | Model for agent responses |
| `SWARM_ORCHESTRATOR_MODEL` | No | `claude-sonnet-4` | Model for persona gen + blueprint |

*One of `ANTHROPIC_API_KEY` or `OPENROUTER_API_KEY` required.

---

## Architecture

```
src/
├── index.ts                    # MCP server entry, tool registration
├── types.ts                    # Shared TypeScript interfaces
├── llm/
│   ├── anthropic-client.ts     # Anthropic API client
│   └── openrouter-client.ts    # OpenRouter API client (retry, timeout, cost tracking)
└── simulation/
    ├── orchestrator.ts         # 10-round simulation loop
    ├── persona-generator.ts    # Batch persona generation
    ├── agent-runner.ts         # Per-agent prompt construction + JSON parsing
    ├── blueprint-generator.ts  # Winning angle → full content blueprint
    └── result-aggregator.ts    # Engagement scoring + final LLM ranking
```

---

## Cost & Performance

- ~$0.30–$0.35 per simulation (Haiku for agents, Sonnet for blueprint)
- ~30 seconds per run
- Automatic timeout degradation if latency exceeds budget

---

## License

MIT — Greg Bessoni
