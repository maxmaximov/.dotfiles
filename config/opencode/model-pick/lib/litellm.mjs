// lib/litellm.mjs
// LiteLLM side of the pick: which LiteLLM id a leaderboard model has, the opencode config block for a model that is
// not in the config yet, and the request that checks it answers. Pure: no network.

export const LITELLM_ORIGIN = 'https://litellm.labs.jb.gg';

export const PROVIDER_BY_CREATOR = { anthropic: 'jb_litellm_anthropic', openai: 'jb_litellm', google: 'jb_litellm' };

const MAX_INPUT = 400000;

// Anthropic and OpenAI ids carry the creator as a prefix; the Gemini ids served by LiteLLM directly have none.
const accepts = {
  anthropic: (id) => id.startsWith('anthropic/'),
  openai: (id) => id.startsWith('openai/'),
  google: (id) => !id.includes('/'),
};

const TEMPLATE_PREFIX = { anthropic: 'anthropic/', openai: 'openai/', google: 'gemini-' };

const normalize = (id) => id.slice(id.lastIndexOf('/') + 1).toLowerCase().replaceAll('.', '-');

export function matchLitellmId(creator, slug, ids) {
  const accept = accepts[creator];
  if (!accept) return { id: null, error: `${slug}: провайдер ${creator} не поддерживается` };
  const found = ids.filter((id) => accept(id) && !id.includes('@') && normalize(id) === slug);
  if (found.length === 1) return { id: found[0], error: null };
  if (found.length === 0) return { id: null, error: `${slug}: нет в LiteLLM` };
  return { id: null, error: `${slug}: в LiteLLM несколько подходящих моделей: ${found.join(', ')}` };
}

// `GET /v1/model/info` answer → model id → model_info. A model served by several deployments is listed once per
// deployment; the first one is used.
export function infoById(response) {
  const result = {};
  for (const entry of response.data ?? []) {
    if (!(entry.model_name in result)) result[entry.model_name] = entry.model_info ?? {};
  }
  return result;
}

export function findTemplate(providerModels, creator) {
  const prefix = TEMPLATE_PREFIX[creator];
  const ids = Object.keys(providerModels ?? {}).filter((id) => prefix && id.startsWith(prefix));
  return ids.length ? providerModels[ids.at(-1)] : null;
}

// $ per token → $ per 1M tokens, without float noise such as 0.15000000000000002.
const perMillion = (value) => Number((value * 1e6).toPrecision(6));

export function buildModelBlock({ name, info, template, creator }) {
  const required = ['max_input_tokens', 'max_output_tokens', 'input_cost_per_token', 'output_cost_per_token'];
  const missing = required.filter((key) => typeof info?.[key] !== 'number');
  if (missing.length) throw new Error(`${name}: в LiteLLM нет ${missing.join(', ')}`);

  const input = ['text'];
  if (info.supports_vision) input.push('image');
  if (info.supports_pdf_input) input.push('pdf');
  const capabilities = { ...(template?.capabilities ?? {}), input };
  if (template?.capabilities?.reasoning) capabilities.reasoning = template.capabilities.reasoning;
  else if (!template && info.supports_reasoning) capabilities.reasoning = { supported: true };

  const cache = {};
  if (typeof info.cache_read_input_token_cost === 'number') cache.read = perMillion(info.cache_read_input_token_cost);
  // The Anthropic provider asks for a one-hour cache, which is written at its own price.
  const write = creator === 'anthropic'
    ? info.cache_creation_input_token_cost_above_1hr ?? info.cache_creation_input_token_cost
    : info.cache_creation_input_token_cost;
  if (typeof write === 'number') cache.write = perMillion(write);

  const block = {
    name,
    capabilities,
    limit: { context: info.max_input_tokens, input: Math.min(info.max_input_tokens, MAX_INPUT), output: info.max_output_tokens },
    cost: { input: perMillion(info.input_cost_per_token), output: perMillion(info.output_cost_per_token), ...(Object.keys(cache).length ? { cache } : {}) },
  };
  if (template?.variants) block.variants = template.variants;
  return block;
}

// One short request at the provider's default reasoning effort. `{key}` in headers stands for the API key.
export function probeRequest({ creator, modelId }) {
  const messages = [{ role: 'user', content: 'Say ok' }];
  if (creator === 'anthropic') {
    return {
      url: `${LITELLM_ORIGIN}/v1/messages`,
      headers: { 'x-api-key': '{key}', 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: { model: modelId, max_tokens: 16, messages },
    };
  }
  return {
    url: `${LITELLM_ORIGIN}/v1/chat/completions`,
    headers: { authorization: 'Bearer {key}', 'content-type': 'application/json' },
    body: { model: modelId, max_tokens: 16, messages },
  };
}
