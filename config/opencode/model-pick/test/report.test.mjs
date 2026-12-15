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
const fable = { slug: 'claude-fable-5-2', name: 'Claude Fable 5.2', creator: 'anthropic', score: 0.6, cost: 15.47 };
const topKnown = { role: 'top', to: null, model: neon, alert: null };
const topAdded = { role: 'top', to: 'jb_litellm_anthropic/anthropic/claude-fable-5-2', model: fable, alert: null };
const topBlocked = { role: 'top', to: null, model: null, alert: 'Самая сильная: что-то' };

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

test('unchanged message names the current pair and the top model', () => {
  assert.deepEqual(composeResult([mainSame, simpleSame, topKnown]), {
    status: 'unchanged',
    message: 'Модели те же: Gemini 4 Neon / GPT-6.2 Sol\nСамая сильная: Gemini 4 Neon (google, 0.586, $6.86 за задачу), уже в конфиге',
  });
});

test('adding the top model is a change, without the reminder about comments', () => {
  assert.deepEqual(composeResult([mainSame, simpleSame, topAdded]), {
    status: 'changed',
    message: 'Модели те же: Gemini 4 Neon / GPT-6.2 Sol\nСамая сильная: Claude Fable 5.2 (anthropic, 0.600, $15.47 за задачу), добавлена в конфиг',
  });
});

test('a blocked top model is reported by its alert only', () => {
  const r = composeResult([mainSame, simpleSame, topBlocked]);
  assert.equal(r.status, 'attention');
  assert.equal(r.message, 'Самая сильная: что-то\nМодели те же: Gemini 4 Neon / GPT-6.2 Sol');
});

test('a change names both models, the numbers and the reminder about comments', () => {
  const r = composeResult([mainChange, simpleSame]);
  assert.equal(r.status, 'changed');
  assert.equal(r.message, 'Основная: Claude Opus 5.5 → Gemini 4 Neon (google, 0.586, $6.86 за задачу)\nПроверь комментарии про лимиты в opencode.json');
});

test('an alert wins over a change and both are in the message', () => {
  const r = composeResult([mainChange, { ...simpleSame, alert: 'Попроще: что-то' }]);
  assert.equal(r.status, 'attention');
  assert.match(r.message, /^Попроще: что-то\n/);
  assert.match(r.message, /Gemini 4 Neon/);
});

test('an alert without changes also names the current pair', () => {
  const r = composeResult([{ ...mainSame, alert: 'Основная: что-то' }, simpleSame]);
  assert.equal(r.message, 'Основная: что-то\nМодели те же: Gemini 4 Neon / GPT-6.2 Sol');
});

test('broken result', () => {
  assert.deepEqual(brokenResult('нет ключа'), { status: 'broken', message: 'Выбор моделей сломался: нет ключа' });
});

test('commit subject for one role', () => {
  assert.equal(commitMessage([mainChange, simpleSame]).subject, 'Switch the default model to Gemini 4 Neon');
  assert.equal(commitMessage([mainSame, simpleChange]).subject, 'Switch the simple model to GPT-6.1 Sol');
});

test('commit subject when only the top model is added', () => {
  const { subject, body } = commitMessage([mainSame, simpleSame, topAdded]);
  assert.equal(subject, 'Add Claude Fable 5.2 to the model list');
  assert.match(body, /^add jb_litellm_anthropic\/anthropic\/claude-fable-5-2 \(index 0\.600, \$15\.47 per task\)\n/);
});

test('commit subject for a switch and an added top model', () => {
  assert.equal(commitMessage([mainChange, simpleSame, topAdded]).subject, 'Switch the default model to Gemini 4 Neon and add Claude Fable 5.2');
});

test('commit subject and body for both roles', () => {
  const { subject, body } = commitMessage([mainChange, simpleChange]);
  assert.equal(subject, 'Switch the default model to Gemini 4 Neon and the simple model to GPT-6.1 Sol');
  assert.equal(body, [
    `${opus} -> jb_litellm/gemini-4-neon (index 0.586, $6.86 per task)`,
    `${sol} -> jb_litellm/openai/gpt-6.1-sol (index 0.522, $1.51 per task)`,
    '',
    'Source: https://artificialanalysis.ai/agents/coding-agents',
  ].join('\n'));
});
