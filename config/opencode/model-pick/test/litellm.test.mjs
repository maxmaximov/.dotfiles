// test/litellm.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { trackedBlocks, buildModelBlock, effortCandidates, effortProbe, infoById, matchLitellmId, modelIds, probeRequest } from '../lib/litellm.mjs';

const read = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const ids = JSON.parse(read('models.json')).data.map((m) => m.id);
const info = infoById(JSON.parse(read('model-info.json')));
const modelsDev = JSON.parse(read('models-dev.json'));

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

test('modelIds reads the list and refuses an empty one', () => {
  assert.deepEqual(modelIds({ data: [{ id: 'a' }, { id: 'b' }] }), ['a', 'b']);
  assert.throws(() => modelIds({ data: [] }), /пуст/);
  assert.throws(() => modelIds({}), /пуст/);
});

test('effort candidates come from models.dev', () => {
  assert.deepEqual(effortCandidates(modelsDev, 'google', 'gemini-4-neon'), ['low', 'medium', 'high', 'xhigh']);
  assert.deepEqual(effortCandidates(modelsDev, 'openai', 'openai/gpt-6.1-sol'), ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(effortCandidates(modelsDev, 'anthropic', 'anthropic/claude-opus-5-5'), ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(effortCandidates(modelsDev, 'openai', 'openai/gpt-9'), null);
});

test('effort probe asks for one level through chat completions', () => {
  const r = effortProbe({ modelId: 'anthropic/claude-opus-5-5', effort: 'max' });
  assert.equal(r.url, 'https://litellm.labs.jb.gg/v1/chat/completions');
  assert.equal(r.body.reasoning_effort, 'max');
});

test('builds the Gemini 4 Neon block with the available effort levels', () => {
  const block = buildModelBlock({ name: 'Gemini 4 Neon', info: info['gemini-4-neon'], creator: 'google', efforts: ['low', 'medium', 'high', 'xhigh'] });
  assert.deepEqual(block, {
    name: 'Gemini 4 Neon',
    capabilities: { input: ['text', 'image', 'pdf'], reasoning: { supported: true, effort: ['low', 'medium', 'high', 'xhigh'] } },
    limit: { context: 1048576, output: 65536 },
    cost: { input: 3, output: 15, cache: { read: 0.15 } },
  });
});

test('a reasoning model without known levels gets no effort list', () => {
  const block = buildModelBlock({ name: 'Gemini 4 Neon', info: info['gemini-4-neon'], creator: 'google', efforts: null });
  assert.deepEqual(block.capabilities.reasoning, { supported: true });
});

test('builds an Opus block with the 1h cache write price', () => {
  const block = buildModelBlock({ name: 'Claude Opus 5.5', info: info['anthropic/claude-opus-5-5'], creator: 'anthropic', efforts: ['low'] });
  assert.deepEqual(block.cost, { input: 4, output: 20, cache: { read: 0.2, write: 8 } });
  assert.deepEqual(block.limit, { context: 1000000, output: 128000 });
});

test('a GPT block lists effort levels and never copies variants or sets a model-level effort', () => {
  const block = buildModelBlock({ name: 'GPT-6.1 Sol', info: info['openai/gpt-6.1-sol'], creator: 'openai', efforts: ['low', 'medium', 'high', 'xhigh'] });
  assert.equal(block.variants, undefined);
  assert.equal(block.settings, undefined);
  assert.deepEqual(block.capabilities.reasoning.effort, ['low', 'medium', 'high', 'xhigh']);
  assert.equal(block.cost.cache.write, info['openai/gpt-6.1-sol'].cache_creation_input_token_cost * 1e6);
});

test('missing limits throw', () => {
  assert.throws(() => buildModelBlock({ name: 'X', info: {}, creator: 'openai', efforts: null }));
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

test('trackedBlocks lists the config blocks of a tracked tier', () => {
  const models = { 'openai/gpt-6.2-astra': {}, 'openai/gpt-6.2-sol': {}, 'openai/gpt-image-2.6-flare': {}, 'gemini-4-neon': {}, 'vertex_ai/gemini-nano-banana-2.1': {} };
  assert.deepEqual(trackedBlocks({ creator: 'openai', match: /^gpt-\d/ }, models), ['openai/gpt-6.2-astra', 'openai/gpt-6.2-sol']);
  assert.deepEqual(trackedBlocks({ creator: 'google', match: /^gemini-\d/ }, models), ['gemini-4-neon']);
});
