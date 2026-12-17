// lib/litellm.mjs
// LiteLLM side of the pick: which LiteLLM id a leaderboard model has, the opencode config block for a model that is
// not in the config yet, its effort levels, and the requests that check it answers. Pure: no network.

export const LITELLM_ORIGIN = 'https://litellm.labs.jb.gg';
// The catalog opencode itself reads; it lists each model's effort levels.
export const MODELS_DEV_URL = 'https://models.dev/api.json';

export const PROVIDER_BY_CREATOR = { anthropic: 'jb_litellm_anthropic', openai: 'jb_litellm', google: 'jb_litellm' };

// Anthropic and OpenAI ids carry the creator as a prefix; the Gemini ids served by LiteLLM directly have none.
const accepts = {
  anthropic: (id) => id.startsWith('anthropic/'),
  openai: (id) => id.startsWith('openai/'),
  google: (id) => !id.includes('/'),
};

const normalize = (id) => id.slice(id.lastIndexOf('/') + 1).toLowerCase().replaceAll('.', '-');

// Config model ids of a tracked tier (lib/rules.mjs `TRACKED`) in its provider's models.
export function trackedBlocks(tracked, providerModels) {
  const accept = accepts[tracked.creator];
  return Object.keys(providerModels ?? {}).filter((id) => accept(id) && !id.includes('@') && tracked.match.test(normalize(id)));
}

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

// `GET /v1/models` answer → ids. An empty list means LiteLLM is broken, not that every model is gone.
export function modelIds(response) {
  const ids = (response?.data ?? []).map((m) => m.id).filter((id) => typeof id === 'string');
  if (ids.length === 0) throw new Error('LiteLLM вернул пустой список моделей');
  return ids;
}

// Effort levels models.dev lists for the model, or null if it lists none. The models.dev id is the LiteLLM id
// without its creator prefix.
export function effortCandidates(modelsDev, creator, modelId) {
  const id = modelId.slice(modelId.lastIndexOf('/') + 1);
  const options = modelsDev?.[creator]?.models?.[id]?.reasoning_options ?? [];
  const effort = options.find((o) => o.type === 'effort')?.values;
  return Array.isArray(effort) && effort.length ? effort : null;
}

// $ per token → $ per 1M tokens, without float noise such as 0.15000000000000002.
const perMillion = (value) => Number((value * 1e6).toPrecision(6));

// `efforts`: the levels that work for this model (models.dev ∩ accepted by LiteLLM), or null when unknown.
export function buildModelBlock({ name, info, creator, efforts }) {
  const required = ['max_input_tokens', 'max_output_tokens', 'input_cost_per_token', 'output_cost_per_token'];
  const missing = required.filter((key) => typeof info?.[key] !== 'number');
  if (missing.length) throw new Error(`${name}: в LiteLLM нет ${missing.join(', ')}`);

  const input = ['text'];
  if (info.supports_vision) input.push('image');
  if (info.supports_pdf_input) input.push('pdf');
  const capabilities = { input };
  if (efforts?.length) capabilities.reasoning = { supported: true, effort: efforts };
  else if (info.supports_reasoning) capabilities.reasoning = { supported: true };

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
    limit: { context: info.max_input_tokens, output: info.max_output_tokens },
    cost: { input: perMillion(info.input_cost_per_token), output: perMillion(info.output_cost_per_token), ...(Object.keys(cache).length ? { cache } : {}) },
  };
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

// One short request at a given effort level, through LiteLLM's common reasoning_effort parameter.
export function effortProbe({ modelId, effort }) {
  return {
    url: `${LITELLM_ORIGIN}/v1/chat/completions`,
    headers: { authorization: 'Bearer {key}', 'content-type': 'application/json' },
    body: { model: modelId, max_tokens: 16, messages: [{ role: 'user', content: 'Say ok' }], reasoning_effort: effort },
  };
}
