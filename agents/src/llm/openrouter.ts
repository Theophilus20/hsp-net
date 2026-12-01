/**
 * OpenRouter client (OpenAI-compatible Chat Completions) — any model the operator chooses.
 *
 * Robustness for heterogeneous models:
 *  1. ask for `response_format: json_schema` (strict) — supported by many OpenRouter models;
 *  2. if the provider rejects it, retry with `json_object`; then plain text;
 *  3. extract the first JSON object from the reply and validate it with zod;
 *  4. on any failure return null — callers ALWAYS have a deterministic quant fallback, and
 *     LLM output can only make the system MORE conservative, never less.
 */
import { z, type ZodType } from "zod";

const ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";

export interface LlmCallStats {
  /** last provider error (e.g. "401 key rejected") — shown in stats so a silent fallback is visible */
  lastError?: string;
  calls: number;
  failures: number;
  totalMs: number;
  promptTokens: number;
  completionTokens: number;
}

export class OpenRouterLLM {
  readonly stats: LlmCallStats = { calls: 0, failures: 0, totalMs: 0, promptTokens: 0, completionTokens: 0 };
  private formatMode = new Map<string, "json_schema" | "json_object" | "none">();

  constructor(private apiKey: string, private timeoutMs = 30_000) {}

  get enabled() {
    return Boolean(this.apiKey);
  }

  async structured<T>(opts: {
    model: string;
    system: string;
    user: string;
    schemaName: string;
    jsonSchema: Record<string, unknown>;
    validator: ZodType<T>;
    temperature?: number;
    maxTokens?: number;
  }): Promise<{ value: T; model: string; ms: number } | null> {
    if (!this.enabled || !opts.model) return null;
    const t0 = performance.now();
    this.stats.calls++;
    const modes: Array<"json_schema" | "json_object" | "none"> = (() => {
      const known = this.formatMode.get(opts.model);
      if (known === "json_object") return ["json_object", "none"];
      if (known === "none") return ["none"];
      return ["json_schema", "json_object", "none"];
    })();

    for (const mode of modes) {
      try {
        const body: Record<string, unknown> = {
          model: opts.model,
          temperature: opts.temperature ?? 0.2,
          max_tokens: opts.maxTokens ?? 1200,
          messages: [
            { role: "system", content: `${opts.system}\n\nRespond with a single JSON object that matches this JSON Schema, and nothing else:\n${JSON.stringify(opts.jsonSchema)}` },
            { role: "user", content: opts.user },
          ],
        };
        if (mode === "json_schema") body.response_format = { type: "json_schema", json_schema: { name: opts.schemaName, strict: true, schema: opts.jsonSchema } };
        if (mode === "json_object") body.response_format = { type: "json_object" };

        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
        const res = await fetch(ENDPOINT, {
          method: "POST",
          signal: ctrl.signal,
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            "Content-Type": "application/json",
            "X-Title": "HSP-Net Agent Economy",
          },
          body: JSON.stringify(body),
        }).finally(() => clearTimeout(timer));

        if (res.status === 400 || res.status === 422) {
          // most likely: response_format unsupported by this model/provider → degrade
          continue;
        }
        if (res.status === 401 || res.status === 402 || res.status === 403) {
          // auth / credit problems won't fix themselves by changing response_format — stop and say so once
          const why = res.status === 402 ? "out of credits (402)" : `API key rejected (${res.status}: ${(await res.text()).slice(0, 80)})`;
          if (this.stats.lastError !== why) console.warn(`⚠ OpenRouter ${why} — agents fall back to the quant model until this is fixed`);
          this.stats.lastError = why;
          break;
        }
        if (!res.ok) throw new Error(`OpenRouter HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
        const json = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number };
          model?: string;
        };
        this.stats.promptTokens += json.usage?.prompt_tokens ?? 0;
        this.stats.completionTokens += json.usage?.completion_tokens ?? 0;
        const content = json.choices?.[0]?.message?.content ?? "";
        const parsed = opts.validator.safeParse(extractJson(content));
        if (!parsed.success) continue;
        this.formatMode.set(opts.model, mode);
        this.stats.lastError = undefined;
        const ms = performance.now() - t0;
        this.stats.totalMs += ms;
        return { value: parsed.data, model: json.model ?? opts.model, ms };
      } catch (e) {
        this.stats.lastError = String((e as Error).message).slice(0, 120);
        if ((e as Error).name === "AbortError") break;
        // network/provider error: try next mode once, then give up
      }
    }
    this.stats.failures++;
    this.stats.totalMs += performance.now() - t0;
    return null;
  }
}

export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const src = fenced ? fenced[1] : text;
  const start = src.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < src.length; i++) {
    const ch = src[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) {
      try {
        return JSON.parse(src.slice(start, i + 1));
      } catch {
        return null;
      }
    }
  }
  return null;
}

export { z };
