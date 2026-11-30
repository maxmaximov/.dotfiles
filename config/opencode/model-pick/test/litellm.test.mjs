// test/litellm.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'jsonc-parser';
import { buildModelBlock, findTemplate, infoById, matchLitellmId, probeRequest } from '../lib/litellm.mjs';

const read = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const ids = JSON.parse(read('models.json')).data.map((m) => m.id);
const info = infoById(JSON.parse(read('model-info.json')));
const providers = parse(read('opencode.json'), [], { allowTrailingComma: true }).providers;
const opusTemplate = providers.jb_litellm_anthropic.models['anthropic/claude-opus-5-5'];
const solTemplate = providers.jb_litellm.models['openai/gpt-6.2-sol'];

test('matches leaderboard slugs to LiteLLM ids', () => {
  assert.equal(matchLitellmId('anthropic', 'claude-fable-5-2', ids).id, 'anthropic/claude-fable-5-2');
  assert.equal(matchLitellmId('openai', 'gpt-6-2-astra', ids).id, 'openai/gpt-6.2-astra');
  assert.equal(matchLitellmId('google', 'gemini-4-neon', ids).id, 'gemini-4-neon');
});

test('does not match vertex or cyber-permissive variants', () => {
  const r = matchLitellmId('google', 'gemini-4-neon', ['vertex_ai/gemini-4-neon', 'gemini-4-neon-cyber-permissive']);
  assert.equal(r.id, null);
  assert.match(r.error, /нет в LiteLLM/);
});

test('does not match an id from another creator', () => {
  assert.equal(matchLitellmId('openai', 'claude-opus-5-5', ids).id, null);
});

test('two ids normalizing to one slug is an error', () => {
  const r = matchLitellmId('openai', 'gpt-6-2-sol', ['openai/gpt-6.2-sol', 'openai/gpt-6-2-sol']);
  assert.equal(r.id, null);
  assert.match(r.error, /gpt-6\.2-sol/);
});

test('findTemplate takes a block of the same family', () => {
  assert.equal(findTemplate(providers.jb_litellm.models, 'openai'), solTemplate);
  assert.equal(findTemplate(providers.jb_litellm.models, 'google'), providers.jb_litellm.models['gemini-4-neon']);
  assert.equal(findTemplate({ 'openai/gpt-6.2-sol': solTemplate }, 'google'), null);
});

test('builds the Gemini 4 Neon block without a template', () => {
  const block = buildModelBlock({ name: 'Gemini 4 Neon', info: info['gemini-4-neon'], template: null, creator: 'google' });
  assert.deepEqual(block, {
    name: 'Gemini 4 Neon',
    capabilities: { input: ['text', 'image', 'pdf'], reasoning: { supported: true } },
    limit: { context: 1048576, input: 400000, output: 65536 },
    cost: { input: 3, output: 15, cache: { read: 0.15 } },
  });
});

test('builds an Opus block with the 1h cache write price and the template reasoning', () => {
  const block = buildModelBlock({ name: 'Claude Opus 5.5', info: info['anthropic/claude-opus-5-5'], template: opusTemplate, creator: 'anthropic' });
  assert.deepEqual(block.cost, { input: 4, output: 20, cache: { read: 0.2, write: 8 } });
  assert.deepEqual(block.capabilities.reasoning, opusTemplate.capabilities.reasoning);
  assert.deepEqual(block.limit, { context: 1000000, input: 400000, output: 128000 });
});

test('builds a GPT block with the template variants and no model-level effort', () => {
  const block = buildModelBlock({ name: 'GPT-6.1 Sol', info: info['openai/gpt-6.1-sol'], template: solTemplate, creator: 'openai' });
  assert.deepEqual(block.variants, solTemplate.variants);
  assert.equal(block.settings, undefined);
  assert.equal(block.cost.cache.write, info['openai/gpt-6.1-sol'].cache_creation_input_token_cost * 1e6);
});

test('missing limits throw', () => {
  assert.throws(() => buildModelBlock({ name: 'X', info: {}, template: null, creator: 'openai' }));
});

test('probe request for openai uses chat completions at the default effort', () => {
  const r = probeRequest({ creator: 'openai', modelId: 'openai/gpt-6.1-sol' });
  assert.equal(r.url, 'https://litellm.labs.jb.gg/v1/chat/completions');
  assert.equal(r.body.model, 'openai/gpt-6.1-sol');
  assert.equal('reasoning_effort' in r.body, false);
});

test('probe request for anthropic uses messages', () => {
  const r = probeRequest({ creator: 'anthropic', modelId: 'anthropic/claude-sonnet-5-5' });
  assert.equal(r.url, 'https://litellm.labs.jb.gg/v1/messages');
  assert.equal(r.headers['x-api-key'], '{key}');
  assert.equal(r.body.max_tokens, 16);
});
