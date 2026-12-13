/**
 * Which AI tailors your resumes (Settings → Resume AI, else RESUME_AI in .env). Shared by the
 * website and the worker; the model clients live in apps/worker/src/templates/llm.ts.
 *
 *  - claude: Claude API (ANTHROPIC_API_KEY), costs a little per resume. Writes the whole body.
 *  - chat:   $0. You paste a prompt into claude.ai and paste the answer back.
 *  - ollama: $0. A model running on your own computer (https://ollama.com), e.g. qwen3:8b.
 *  - groq:   $0 on Groq's free tier (GROQ_API_KEY from console.groq.com).
 *  - gemini: $0 on Google AI Studio's free tier (GEMINI_API_KEY from aistudio.google.com).
 *  - off:    local reorder and trim only.
 */

export const PROVIDERS = ['claude', 'chat', 'ollama', 'groq', 'gemini', 'off'] as const;
export type Provider = (typeof PROVIDERS)[number];
export const FREE_PROVIDERS: Provider[] = ['ollama', 'groq', 'gemini'];

export const PROVIDER_LABELS: Record<Provider, string> = {
  claude: 'Claude API (paid, best)',
  chat: 'Claude chat (free, you copy and paste)',
  ollama: 'Ollama on this computer (free, private)',
  groq: 'Groq free tier (free, fast)',
  gemini: 'Google Gemini free tier (free)',
  off: 'Off (reorder and trim only)',
};

/** Default model per provider. Any model the provider serves can be typed in Settings. */
export const DEFAULT_MODELS: Record<Provider, string> = {
  claude: 'claude-opus-5-5',
  chat: '',
  ollama: 'qwen3:8b',
  groq: 'openai/gpt-oss-120b',
  gemini: 'gemini-3.8-flash',
  off: '',
};

export const DEFAULT_OLLAMA_URL = 'http://localhost:11434';

export interface AiConfig { provider: Provider; model: string; ollamaUrl: string }

/** What Settings stores in settings.resume_ai. */
export interface StoredAi { provider?: string; model?: string; ollama_url?: string }

const envProvider = (): Provider => {
  const m = (process.env.RESUME_AI ?? '').trim().toLowerCase();
  if (m === 'api') return 'claude';
  if ((PROVIDERS as readonly string[]).includes(m)) return m as Provider;
  return process.env.ANTHROPIC_API_KEY ? 'claude' : 'chat';
};

/**
 * The resume AI to use: what you picked in Settings, else RESUME_AI from .env, else Claude API
 * when ANTHROPIC_API_KEY is set and Claude chat otherwise. Claude API without a key becomes chat.
 */
export function aiConfig(stored?: StoredAi | null): AiConfig {
  const s = stored ?? {};
  let provider: Provider = (PROVIDERS as readonly string[]).includes(String(s.provider)) ? s.provider as Provider : envProvider();
  if (provider === 'claude' && !process.env.ANTHROPIC_API_KEY) provider = 'chat';
  const envModel = provider === 'claude' ? process.env.RESUME_MODEL
    : provider === 'ollama' ? process.env.OLLAMA_MODEL : provider === 'groq' ? process.env.GROQ_MODEL
    : provider === 'gemini' ? process.env.GEMINI_MODEL : '';
  // A model typed for another provider (e.g. qwen3:8b while switching to Groq) doesn't carry over.
  const typed = s.model?.trim() && !Object.entries(DEFAULT_MODELS).some(([p, m]) => p !== provider && m === s.model?.trim()) ? s.model.trim() : '';
  const model = typed || envModel?.trim() || DEFAULT_MODELS[provider];
  const ollamaUrl = (s.ollama_url?.trim() || process.env.OLLAMA_URL?.trim() || DEFAULT_OLLAMA_URL).replace(/\/+$/, '');
  return { provider, model, ollamaUrl };
}

/** Missing setup for a provider (an API key), or null when it can run. */
export function providerProblem(c: AiConfig): string | null {
  if (c.provider === 'groq' && !process.env.GROQ_API_KEY) return 'Groq needs GROQ_API_KEY in .env (free key at console.groq.com/keys)';
  if (c.provider === 'gemini' && !process.env.GEMINI_API_KEY) return 'Gemini needs GEMINI_API_KEY in .env (free key at aistudio.google.com/apikey)';
  return null;
}

/** Display name for notes: "Ollama (qwen3:8b)". */
export const providerName = (c: AiConfig) => ({
  claude: 'Claude', chat: 'Claude chat', ollama: 'Ollama', groq: 'Groq', gemini: 'Gemini', off: 'Local',
} as const)[c.provider] + (c.model && FREE_PROVIDERS.includes(c.provider) ? ` (${c.model})` : '');
