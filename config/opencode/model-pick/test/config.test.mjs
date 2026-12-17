// test/config.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyEdits, modify } from 'jsonc-parser';
import { applyChanges, readRoles, referencedModels } from '../lib/config.mjs';

const fixture = readFileSync(new URL('./fixtures/opencode.json', import.meta.url), 'utf8');
const sol = 'jb_litellm/openai/gpt-6.2-sol';

function changedLines(before, after) {
  const a = before.split('\n');
  const b = after.split('\n');
  assert.equal(a.length, b.length);
  return b.filter((line, i) => line !== a[i]);
}

const commentCount = (text) => text.split('\n').filter((line) => line.trim().startsWith('//')).length;

const sampleBlock = {
  name: 'GPT-6.1 Sol',
  capabilities: { input: ['text', 'image', 'pdf'] },
  limit: { context: 922000, output: 128000 },
  cost: { input: 2, output: 10, cache: { read: 0.1, write: 2.5 } },
  variants: [{ id: 'xhigh', settings: { reasoningEffort: 'xhigh' } }],
};

test('reads the current roles', () => {
  const r = readRoles(fixture);
  assert.equal(r.main, 'jb_litellm_anthropic/anthropic/claude-opus-5-5');
  assert.deepEqual(r.simple, { explore: sol, general: sol, title: sol });
  assert.ok(r.providers.jb_litellm.models['gemini-4-neon']);
});

test('switching main changes exactly one line and keeps comments', () => {
  const out = applyChanges(fixture, { main: { ref: 'jb_litellm/gemini-4-neon' } });
  assert.deepEqual(changedLines(fixture, out), ['  "model": "jb_litellm/gemini-4-neon",']);
});

test('switching simple changes the three agent lines only', () => {
  const out = applyChanges(fixture, { simple: { ref: 'jb_litellm/openai/gpt-6.1-sol' } });
  const line = '      "model": "jb_litellm/openai/gpt-6.1-sol"';
  assert.deepEqual(changedLines(fixture, out), [`${line},`, line, `${line},`]);
});

test('switching simple sets all three agents, even when they disagreed', () => {
  const title = /("title": \{\n\s+"model": )"[^"]+"/;
  const mixed = fixture.replace(title, '$1"jb_litellm/openai/gpt-6.2-astra"');
  const out = applyChanges(mixed, { simple: { ref: 'jb_litellm/openai/gpt-6.1-sol' } });
  assert.deepEqual(Object.values(readRoles(out).simple), Array(3).fill('jb_litellm/openai/gpt-6.1-sol'));
});

test('inserting a block keeps every comment and parses back', () => {
  const out = applyChanges(fixture, { simple: { ref: 'jb_litellm/openai/gpt-6.1-sol', block: sampleBlock } });
  assert.equal(commentCount(out), commentCount(fixture));
  assert.deepEqual(readRoles(out).providers.jb_litellm.models['openai/gpt-6.1-sol'], sampleBlock);
});

test('an inserted block is written the way the hand-written ones are', () => {
  const gemini = readRoles(fixture).providers.jb_litellm.models['gemini-4-neon'];
  const without = applyEdits(fixture, modify(fixture, ['providers', 'jb_litellm', 'models', 'gemini-4-neon'], undefined, {}));
  const out = applyChanges(without, { main: { ref: 'jb_litellm/gemini-4-neon', block: gemini } });
  assert.equal(out, applyChanges(fixture, { main: { ref: 'jb_litellm/gemini-4-neon' } }));
});

test('adding a model inserts its block and touches no role', () => {
  const out = applyChanges(fixture, { adds: [{ ref: 'jb_litellm/openai/gpt-6.1-sol', block: sampleBlock }] });
  const roles = readRoles(out);
  assert.deepEqual(roles.providers.jb_litellm.models['openai/gpt-6.1-sol'], sampleBlock);
  assert.equal(roles.main, readRoles(fixture).main);
  assert.deepEqual(roles.simple, readRoles(fixture).simple);
});

test('the same block asked for twice is inserted once', () => {
  const ref = 'jb_litellm/openai/gpt-6.1-sol';
  const out = applyChanges(fixture, { simple: { ref, block: sampleBlock }, adds: [{ ref, block: sampleBlock }] });
  assert.equal(out.split('"openai/gpt-6.1-sol": {').length, 2);
});

test('removing a block deletes only it and keeps every comment', () => {
  const out = applyChanges(fixture, { remove: ['jb_litellm_anthropic/anthropic/claude-fable-5-2'] });
  const models = readRoles(out).providers.jb_litellm_anthropic.models;
  assert.deepEqual(Object.keys(models), ['anthropic/claude-opus-5-5']);
  assert.equal(commentCount(out), commentCount(fixture));
});

test('removing and adding in one edit', () => {
  const out = applyChanges(fixture, { adds: [{ ref: 'jb_litellm/openai/gpt-6.1-sol', block: sampleBlock }], remove: ['jb_litellm/openai/gpt-6.2-astra'] });
  const models = readRoles(out).providers.jb_litellm.models;
  assert.equal('openai/gpt-6.2-astra' in models, false);
  assert.deepEqual(models['openai/gpt-6.1-sol'], sampleBlock);
});

test('referencedModels lists every model ref outside providers', () => {
  const refs = referencedModels(fixture);
  assert.ok(refs.has('jb_litellm_anthropic/anthropic/claude-opus-5-5'));
  assert.ok(refs.has(sol));
  assert.equal(refs.has('jb_litellm_anthropic/anthropic/claude-fable-5-2'), false);
});

test('an added block goes after the block it is given', () => {
  const out = applyChanges(fixture, { adds: [{ ref: 'jb_litellm/openai/gpt-6.1-sol', block: sampleBlock, after: 'openai/gpt-6.2-astra' }] });
  const ids = Object.keys(readRoles(out).providers.jb_litellm.models);
  assert.equal(ids[ids.indexOf('openai/gpt-6.2-astra') + 1], 'openai/gpt-6.1-sol');
});
