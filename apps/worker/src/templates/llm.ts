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
 * fetch() over node:http(s) with no headers or body timeout. Node's built-in fetch gives up after
 * 5 minutes without response headers (UND_ERR_HEADERS_TIMEOUT), which a local model on a CPU or a
 * small GPU easily needs just to load and read a long prompt. `signal` still caps the whole call.
 */
export const patientFetch: Fetch = (async (input: string | URL, init: RequestInit = {}) => {
  const url = new URL(String(input));
  const mod = url.protocol === 'https:' ? await import('node:https') : await import('node:http');
  const { Readable } = await import('node:stream');
  return await new Promise<Response>((resolve, reject) => {
    const req = mod.request(url, { method: init.method ?? 'GET', headers: init.headers as Record<string, string> }, (res) => {
      const headers = new Headers();
      for (const [k, v] of Object.entries(res.headers)) if (v != null) headers.set(k, Array.isArray(v) ? v.join(', ') : String(v));
      resolve(new Response(Readable.toWeb(res) as ReadableStream, { status: res.statusCode ?? 0, headers }));
    });
    req.on('error', reject);
    init.signal?.addEventListener('abort', () => req.destroy(Object.assign(new Error('timed out'), { code: 'ABORT_ERR' })), { once: true });
    if (init.body != null) req.write(init.body as string);
    req.end();
  });
}) as Fetch;

/**
 * Ollama on your computer: POST /api/chat with `format` set to the JSON schema (Ollama turns it
 * into a grammar, so even small models answer in the right shape). Low temperature and a large
 * enough context window for the evidence. The answer is streamed, so a slow model never looks like
 * a dead connection, and thinking is turned off (qwen3 would otherwise think for minutes first).
 */
export function ollamaJson(c: { model: string; ollamaUrl: string }, f: Fetch = patientFetch): JsonModel {
  return async ({ system, user, schema }) => {
    const call = async (think: boolean) => {
      let res: Response;
      try {
        res = await f(`${c.ollamaUrl}/api/chat`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          signal: AbortSignal.timeout(20 * 60_000),
          body: JSON.stringify({
            model: c.model, stream: true, format: schema, ...(think ? {} : { think: false }),
            options: { temperature: 0.2, num_ctx: 16384 },
            messages: [{ role: 'system', content: system }, { role: 'user', content: withSchema(user, schema) }],
          }),
        });
      } catch (e: any) {
        if (e?.code === 'ABORT_ERR' || e?.name === 'TimeoutError') throw new Error(`Ollama (${c.model}) took over 20 minutes; try a smaller model or Groq/Gemini`);
        throw new Error(`Ollama is not reachable at ${c.ollamaUrl} (${e?.cause?.code ?? e?.code ?? e?.message ?? e}). Start the Ollama app, then try again.`);
      }
      return res;
    };
    let res = await call(false);
    if (res.status === 400) {
      const t = await res.text();
      // Older Ollama, or a model that rejects the think flag: ask again without it.
      if (/think/i.test(t)) res = await call(true);
      else throw new Error(`Ollama: HTTP 400 ${t.slice(0, 200)}`);
    }
    if (!res.ok) {
      const text = await res.text();
      if (res.status === 404 && /not found/i.test(text)) throw new Error(`Ollama has no model "${c.model}". Run: ollama pull ${c.model}`);
      throw new Error(`Ollama: HTTP ${res.status} ${text.slice(0, 200)}`);
    }
    return parseJsonReply(await readOllamaStream(res));
  };
}

/** Joins the message text of Ollama's streamed answer (one JSON object per line). Also reads a non-streamed answer. */
export async function readOllamaStream(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const dec = new TextDecoder();
  let buf = '', out = '';
  const line = (l: string) => {
    if (!l.trim()) return;
    const j = JSON.parse(l);
    if (j?.error) throw new Error(`Ollama: ${String(j.error).slice(0, 200)}`);
    out += String(j?.message?.content ?? '');
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) { line(buf.slice(0, nl)); buf = buf.slice(nl + 1); }
    }
  } catch (e: any) {
    if (e?.code === 'ABORT_ERR' || e?.name === 'TimeoutError' || /aborted|timed out/i.test(String(e?.message))) throw new Error('Ollama took over 20 minutes; try a smaller model or Groq/Gemini');
    throw e;
  }
  line(buf + dec.decode());
  return out;
}

/**
 * OpenAI-compatible chat completions (Groq, Gemini's /v1beta/openai endpoint) with a JSON-schema
 * response_format. If the provider refuses the schema for this model, retries once in JSON mode.
 */
export function openAiCompatJson(c: { baseUrl: string; apiKey: string; model: string; label: string; strict?: boolean;
  /** "low" keeps thinking models (Gemini 3, gpt-oss) quick; the task is rewriting, not reasoning. */
  reasoningEffort?: string }, f: Fetch = fetch): JsonModel {
  return async ({ system, user, schema, name }) => {
    let effort = c.reasoningEffort;
    const call = async (format: object) => {
      const res = await f(`${c.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST', signal: AbortSignal.timeout(5 * 60_000),
        headers: { 'content-type': 'application/json', authorization: `Bearer ${c.apiKey}` },
        body: JSON.stringify({
          model: c.model, temperature: 0.2, response_format: format, ...(effort ? { reasoning_effort: effort } : {}),
          messages: [{ role: 'system', content: system }, { role: 'user', content: withSchema(user, schema) }],
        }),
      });
      const text = await res.text();
      return { ok: res.ok, status: res.status, text };
    };
    const jsonSchema = { type: 'json_schema', json_schema: { name, schema, ...(c.strict ? { strict: true } : {}) } };
    let r = await call(jsonSchema);
    // A model that has no reasoning setting: ask again without it.
    if (!r.ok && r.status === 400 && effort && /reasoning/i.test(r.text)) { effort = undefined; r = await call(jsonSchema); }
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
      strict: /gpt-oss|qwen3/.test(c.model), reasoningEffort: /gpt-oss/.test(c.model) ? 'low' : undefined }, f);
  }
  if (c.provider === 'gemini' && process.env.GEMINI_API_KEY) {
    return openAiCompatJson({ baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', apiKey: process.env.GEMINI_API_KEY, model: c.model, label: 'Gemini',
      reasoningEffort: /gemini-(2\.5|[3-9])/.test(c.model) ? 'low' : undefined }, f);
  }
  return null;
}
