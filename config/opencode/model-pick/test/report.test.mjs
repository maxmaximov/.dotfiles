// test/report.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brokenResult, commitMessage, composeResult, isoWeek, shouldSkip } from '../lib/report.mjs';

const neon = { slug: 'gemini-4-neon', name: 'Gemini 4 Neon', creator: 'google', score: 0.5859, cost: 6.861 };
const sol61 = { slug: 'gpt-6-1-sol', name: 'GPT-6.1 Sol', creator: 'openai', score: 0.522, cost: 1.51 };
const opus = 'jb_litellm_anthropic/anthropic/claude-opus-5-5';
const sol = 'jb_litellm/openai/gpt-6.2-sol';

const mainChange = { role: 'main', from: opus, fromName: 'Claude Opus 5.5', to: 'jb_litellm/gemini-4-neon', model: neon, alert: null };
const simpleChange = { role: 'simple', from: sol, fromName: 'GPT-6.2 Sol', to: 'jb_litellm/openai/gpt-6.1-sol', model: sol61, alert: null };
const mainSame = { role: 'main', from: 'jb_litellm/gemini-4-neon', fromName: 'Gemini 4 Neon', to: null, model: neon, alert: null };
const simpleSame = { role: 'simple', from: sol, fromName: 'GPT-6.2 Sol', to: null, model: null, alert: null };
const tracked = (id, label) => ({ id, label });
const fableTop = { role: 'tracked', tracked: tracked('fable', 'Anthropic'), model: { name: 'Claude Fable 5.2' }, to: null, removed: [], kept: [], alert: null };
const opusTop = { role: 'tracked', tracked: tracked('opus', 'Anthropic'), model: { name: 'Claude Opus 5.5' }, to: null, removed: [], kept: [], alert: null };
const astraNew = { slug: 'gpt-6-4-astra', name: 'GPT-6.4 Astra', creator: 'openai', score: 0.6, cost: 5 };
const openaiSame = { role: 'tracked', tracked: tracked('openai', 'OpenAI'), model: { name: 'GPT-6.2 Astra' }, to: null, removed: [], kept: [], alert: null };
const openaiNew = { role: 'tracked', tracked: tracked('openai', 'OpenAI'), model: astraNew, to: 'jb_litellm/openai/gpt-6.4-astra', removed: [{ ref: 'jb_litellm/openai/gpt-6.2-astra', name: 'GPT-6.2 Astra' }], kept: [], alert: null };
const googleSame = { role: 'tracked', tracked: tracked('google', 'Google'), model: { name: 'Gemini 4 Neon' }, to: null, removed: [], kept: [], alert: null };
const googleBlocked = { role: 'tracked', tracked: tracked('google', 'Google'), model: null, to: null, removed: [], kept: ['Gemini 4 Neon'], alert: 'Google: что-то.' };
const tops = [fableTop, opusTop, openaiSame, googleSame];

test('ISO week across the new year', () => {
  assert.equal(isoWeek(new Date(2026, 10, 30)), '2026-W49');
  assert.equal(isoWeek(new Date(2027, 0, 1)), '2026-W53');
  assert.equal(isoWeek(new Date(2027, 0, 4)), '2027-W01');
});

test('skips when this week already succeeded, retries otherwise', () => {
  assert.equal(shouldSkip({ week: '2026-W49' }, new Date(2026, 11, 2)), true);
  assert.equal(shouldSkip({ week: '2026-W48' }, new Date(2026, 11, 2)), false);
  assert.equal(shouldSkip(null, new Date(2026, 11, 2)), false);
});

test('unchanged: a line per provider and my models', () => {
  assert.deepEqual(composeResult([mainSame, simpleSame, ...tops]), {
    status: 'unchanged',
    message: [
      'Еженедельный выбор моделей.',
      'Anthropic: Claude Fable 5.2, Claude Opus 5.5.',
      'OpenAI: GPT-6.2 Astra.',
      'Google: Gemini 4 Neon.',
      'Мои модели: Gemini 4 Neon и GPT-6.2 Sol.',
    ].join('\n'),
  });
});

test('a replaced tracked top and a switched role show arrows', () => {
  const r = composeResult([mainChange, simpleSame, fableTop, opusTop, openaiNew, googleSame]);
  assert.equal(r.status, 'changed');
  assert.equal(r.message.split('\n')[2], 'OpenAI: GPT-6.2 Astra → GPT-6.4 Astra.');
  assert.equal(r.message.split('\n')[4], 'Мои модели: Claude Opus 5.5 → Gemini 4 Neon и GPT-6.2 Sol.');
});

test('a removed block alone is a change', () => {
  const r = composeResult([mainSame, simpleSame, fableTop, opusTop, { ...openaiSame, removed: [{ ref: 'x', name: 'GPT-6.1 Astra' }] }, googleSame]);
  assert.equal(r.status, 'changed');
  assert.equal(r.message.split('\n')[2], 'OpenAI: GPT-6.1 Astra → GPT-6.2 Astra.');
});

test('a blocked tracked tier shows what is kept, and alerts go last, one per row', () => {
  const r = composeResult([mainSame, { ...simpleSame, alert: 'Попроще: раз.\nПопроще: два.' }, fableTop, opusTop, openaiSame, googleBlocked]);
  assert.equal(r.status, 'attention');
  assert.deepEqual(r.message.split('\n').slice(3), ['Google: Gemini 4 Neon.', 'Мои модели: Gemini 4 Neon и GPT-6.2 Sol.', 'Попроще: раз.', 'Попроще: два.', 'Google: что-то.']);
});

test('broken result', () => {
  assert.deepEqual(brokenResult('нет ключа'), { status: 'broken', message: 'Еженедельный выбор моделей. Сломалось: нет ключа' });
});

test('commit subject for one role', () => {
  assert.equal(commitMessage([mainChange, simpleSame, ...tops]).subject, 'Switch the default model to Gemini 4 Neon');
  assert.equal(commitMessage([mainSame, simpleChange, ...tops]).subject, 'Switch the simple model to GPT-6.1 Sol');
});

test('commit subject and body for a replaced tracked top', () => {
  const { subject, body } = commitMessage([mainSame, simpleSame, fableTop, opusTop, openaiNew, googleSame]);
  assert.equal(subject, 'Add GPT-6.4 Astra and remove GPT-6.2 Astra');
  assert.equal(body, ['add jb_litellm/openai/gpt-6.4-astra (index 0.600, $5.00 per task)', 'remove jb_litellm/openai/gpt-6.2-astra', '', 'Source: https://artificialanalysis.ai/agents/coding-agents'].join('\n'));
});

test('commit subject for a switch and a replaced tracked top', () => {
  assert.equal(commitMessage([mainChange, simpleSame, fableTop, opusTop, openaiNew, googleSame]).subject,
    'Switch the default model to Gemini 4 Neon, add GPT-6.4 Astra and remove GPT-6.2 Astra');
});

test('commit subject and body for both roles', () => {
  const { subject, body } = commitMessage([mainChange, simpleChange, ...tops]);
  assert.equal(subject, 'Switch the default model to Gemini 4 Neon and the simple model to GPT-6.1 Sol');
  assert.equal(body, [
    `${opus} -> jb_litellm/gemini-4-neon (index 0.586, $6.86 per task)`,
    `${sol} -> jb_litellm/openai/gpt-6.1-sol (index 0.522, $1.51 per task)`,
    '',
    'Source: https://artificialanalysis.ai/agents/coding-agents',
  ].join('\n'));
});
