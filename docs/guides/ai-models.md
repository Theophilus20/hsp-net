# AI models

HSP-Net works without any AI model: the Signal and Risk agents have deterministic quant models. Adding an LLM gives the Signal agent judgement over candidates and gives the Risk agent a qualitative reviewer, always with strictly limited authority.

## Configure

Models are called through **OpenRouter**, so you can use any model it lists.

```bash
# .env
OPENROUTER_API_KEY=sk-or-...
OPENROUTER_MODEL=<model id>             # used by both agents

# or one model per agent (overrides OPENROUTER_MODEL)
OPENROUTER_SIGNAL_MODEL=<model id>
OPENROUTER_RISK_MODEL=<model id>
```

Restart the agents. With a key but no model, agents stay on the quant models.

## What each model is allowed to do

| Agent | Model input | Model output | Limits |
|---|---|---|---|
| Signal | market snapshot, quant candidates | pick a candidate (or none), size multiplier, thesis | can only choose existing candidates; size multiplier is clamped to 0.25-1 |
| Risk | trade description, metrics, policy, quant score, **untrusted** thesis | approve, score, reasons, injection flag | final score = `min(quant, model)`; detected injection subtracts 5,000 and forces rejection |

The model can make the system more conservative, never less.

## Output handling

Different models support different features, so the client degrades gracefully:

1. request strict `json_schema` output;
2. fall back to `json_object`, then plain text;
3. extract the first JSON object from the reply and validate it with zod;
4. on any failure, use the quant result.

The model's reasoning is part of the Risk agent's sealed reasons, readable only by the auditor and the Settlement agent.
