/**
 * Which AI writes your tailored resumes, and the free model clients.
 * Which provider to use is decided in @autopilot/core/resume-ai (Settings → Resume AI, or .env):
 *  - claude: Claude API (ANTHROPIC_API_KEY), costs a little per resume. Writes the whole body.
 *  - chat:   $0. You paste a prompt into claude.ai and paste the answer back.
 *  - ollama: $0. A model running on your own computer (https://ollama.com), e.g. qwen3:8b.
 *  - groq:   $0 on Groq's free tier (GROQ_API_KEY from console.groq.com).
 *  - gemini: $0 on Google AI Studio's free tier (GEMINI_API_KEY from aistudio.google.com).
 *  - off:    local reorder and trim only.
 *
 * The free providers run the structured pipeline in free-tailor.ts: they answer in JSON that
 * follows a schema, and every bullet is checked against your own evidence in code.
 */

import type { AiConfig } from '@autopilot/core/resume-ai';

export { aiConfig, FREE_PROVIDERS, providerName, providerProblem, type AiConfig } from '@autopilot/core/resume-ai';

/** A model call that must answer with JSON matching `schema`. Returns the parsed JSON. */
export type JsonModel = (req: { system: string; user: string; schema: object; name: string }) => Promise<unknown>;

/** JSON from a reply, also when a model wraps it in ``` fences or adds a sentence around it. */
export function parseJsonReply(text: string): unknown {
  const t = text.trim();
  try { return JSON.parse(t); } catch { /* try harder */ }
  const fence = /```(?:json)?\s*\n([\s\S]*?)\n?```/.exec(t);
  if (fence) { try { return JSON.parse(fence[1]); } catch { /* next */ } }
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1));
  throw new Error('The model did not answer with JSON');
}

const withSchema = (user: string, schema: object) =>
  `${user}\n\nAnswer with one JSON object that matches this JSON schema, and nothing else:\n${JSON.stringify(schema)}`;

type Fetch = typeof fetch;

/**
 * Ollama on your computer: POST /api/chat with `format` set to the JSON schema (Ollama turns it
 * into a grammar, so even small models answer in the right shape). Low temperature and a large
 * enough context window for the evidence.
 */
export function ollamaJson(c: { model: string; ollamaUrl: string }, f: Fetch = fetch): JsonModel {
  return async ({ system, user, schema }) => {
    let res: Response;
    try {
      res = await f(`${c.ollamaUrl}/api/chat`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        signal: AbortSignal.timeout(15 * 60_000),
        body: JSON.stringify({
          model: c.model, stream: false, format: schema,
          options: { temperature: 0.2, num_ctx: 16384 },
          messages: [{ role: 'system', content: system }, { role: 'user', content: withSchema(user, schema) }],
        }),
      });
    } catch (e: any) {
      throw new Error(`Ollama is not reachable at ${c.ollamaUrl} (${e?.cause?.code ?? e?.message ?? e}). Start the Ollama app, then try again.`);
    }
    const text = await res.text();
    if (!res.ok) {
      if (res.status === 404 && /not found/i.test(text)) throw new Error(`Ollama has no model "${c.model}". Run: ollama pull ${c.model}`);
      throw new Error(`Ollama: HTTP ${res.status} ${text.slice(0, 200)}`);
    }
    const j = JSON.parse(text);
    return parseJsonReply(String(j?.message?.content ?? ''));
  };
}

/**
 * OpenAI-compatible chat completions (Groq, Gemini's /v1beta/openai endpoint) with a JSON-schema
 * response_format. If the provider refuses the schema for this model, retries once in JSON mode.
 */
export function openAiCompatJson(c: { baseUrl: string; apiKey: string; model: string; label: string; strict?: boolean }, f: Fetch = fetch): JsonModel {
  return async ({ system, user, schema, name }) => {
    const call = async (format: object) => {
      const res = await f(`${c.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST', signal: AbortSignal.timeout(5 * 60_000),
        headers: { 'content-type': 'application/json', authorization: `Bearer ${c.apiKey}` },
        body: JSON.stringify({
          model: c.model, temperature: 0.2, response_format: format,
          messages: [{ role: 'system', content: system }, { role: 'user', content: withSchema(user, schema) }],
        }),
      });
      const text = await res.text();
      return { ok: res.ok, status: res.status, text };
    };
    let r = await call({ type: 'json_schema', json_schema: { name, schema, ...(c.strict ? { strict: true } : {}) } });
    if (!r.ok && r.status === 400 && /schema|response_format|json/i.test(r.text)) r = await call({ type: 'json_object' });
    if (!r.ok) {
      if (r.status === 429) throw new Error(`${c.label} free-tier limit reached; wait a minute or switch provider in Settings`);
      if (r.status === 401 || r.status === 403) throw new Error(`${c.label} rejected the API key (HTTP ${r.status})`);
      throw new Error(`${c.label}: HTTP ${r.status} ${r.text.slice(0, 200)}`);
    }
    const j = JSON.parse(r.text);
    return parseJsonReply(String(j?.choices?.[0]?.message?.content ?? ''));
  };
}

/** The JSON model for a free provider, or null for claude / chat / off. */
export function jsonModelFor(c: AiConfig, f: Fetch = fetch): JsonModel | null {
  if (c.provider === 'ollama') return ollamaJson(c, f);
  if (c.provider === 'groq' && process.env.GROQ_API_KEY) {
    return openAiCompatJson({ baseUrl: 'https://api.groq.com/openai/v1', apiKey: process.env.GROQ_API_KEY, model: c.model, label: 'Groq',
      strict: /gpt-oss|qwen3/.test(c.model) }, f);
  }
  if (c.provider === 'gemini' && process.env.GEMINI_API_KEY) {
    return openAiCompatJson({ baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', apiKey: process.env.GEMINI_API_KEY, model: c.model, label: 'Gemini' }, f);
  }
  return null;
}
