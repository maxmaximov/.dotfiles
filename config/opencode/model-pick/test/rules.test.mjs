// test/rules.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { collapseModels, parseRows } from '../lib/leaderboard.mjs';
import { leaderAlert, LINES, modelCode, newCodes, pickLineTops, pickMain, pickSimple } from '../lib/rules.mjs';

const fixtureModels = collapseModels(parseRows(readFileSync(new URL('./fixtures/page.html', import.meta.url), 'utf8')).rows);
const m = (slug, creator, score, cost) => ({ slug, name: slug, creator, score, cost, agent: 'A', variant: slug });

test('today main is Gemini 4 Neon', () => {
  const r = pickMain(fixtureModels);
  assert.equal(r.model.slug, 'gemini-4-neon');
  assert.equal(r.alert, null);
});

test('today simple is GPT-6.2 Sol with no alert', () => {
  const r = pickSimple(fixtureModels);
  assert.deepEqual({ slug: r.model.slug, alert: r.alert }, { slug: 'gpt-6-2-sol', alert: null });
});

test('non-base cheapest in top 3 blocks main', () => {
  const r = pickMain([m('a', 'anthropic', 0.6, 10), m('k', 'kimi', 0.59, 1), m('o', 'openai', 0.58, 5)]);
  assert.equal(r.model, null);
  assert.match(r.alert, /k/);
});

test('non-base in top 3 but not cheapest is silent', () => {
  const r = pickMain([m('k', 'kimi', 0.6, 10), m('a', 'anthropic', 0.59, 1), m('o', 'openai', 0.58, 5)]);
  assert.equal(r.model.slug, 'a');
  assert.equal(r.alert, null);
});

test('main looks only at the top 3', () => {
  const r = pickMain([m('a', 'anthropic', 0.6, 10), m('b', 'anthropic', 0.59, 9), m('c', 'openai', 0.58, 8), m('d', 'google', 0.57, 1)]);
  assert.equal(r.model.slug, 'c');
});

test('simple ignores models below 80% of the leader', () => {
  const r = pickSimple([m('a', 'anthropic', 0.5, 10), m('o', 'openai', 0.39, 0.1), m('g', 'google', 0.41, 2)]);
  assert.equal(r.model.slug, 'g');
});

test('simple alerts on a cheaper, higher non-base model and still picks', () => {
  const r = pickSimple([m('a', 'anthropic', 0.5, 10), m('k', 'kimi', 0.45, 0.5), m('o', 'openai', 0.42, 1)]);
  assert.equal(r.model.slug, 'o');
  assert.match(r.alert, /k/);
});

test('simple with no base model above the threshold returns null and an alert', () => {
  const r = pickSimple([m('k', 'kimi', 0.6, 1), m('o', 'openai', 0.4, 0.5)]);
  assert.equal(r.model, null);
  assert.notEqual(r.alert, null);
});

test('equal cost picks the higher score', () => {
  const r = pickSimple([m('a', 'anthropic', 0.6, 2), m('o', 'openai', 0.55, 1), m('g', 'google', 0.5, 1)]);
  assert.equal(r.model.slug, 'o');
});

test('today the line tops are Fable 5.2, Opus 5.5, GPT-6.2 Astra and Gemini 4 Neon', () => {
  const tops = pickLineTops(fixtureModels);
  assert.deepEqual(tops.map((t) => t.line.id), LINES.map((l) => l.id));
  assert.deepEqual(tops.map((t) => t.model.slug), ['claude-fable-5-2', 'claude-opus-5-5', 'gpt-6-2-astra', 'gemini-4-neon']);
  assert.ok(tops.every((t) => t.alert === null));
});

test('a line top is the best model of its line, not of its creator', () => {
  const tops = pickLineTops([m('claude-opus-6', 'anthropic', 0.7, 9), m('claude-fable-5-2', 'anthropic', 0.6, 15), m('gpt-6-4-astra', 'openai', 0.5, 5), m('gemini-4-neon', 'google', 0.5, 5)]);
  assert.equal(tops.find((t) => t.line.id === 'fable').model.slug, 'claude-fable-5-2');
  assert.equal(tops.find((t) => t.line.id === 'opus').model.slug, 'claude-opus-6');
});

test('a line with no model in the leaderboard alerts', () => {
  const r = pickLineTops([m('gpt-6-4-astra', 'openai', 0.5, 5)]).find((t) => t.line.id === 'google');
  assert.equal(r.model, null);
  assert.match(r.alert, /^Google:/);
});

test('image models are not in the OpenAI line', () => {
  const r = pickLineTops([m('gpt-image-3', 'openai', 0.9, 1), m('gpt-6-2-sol', 'openai', 0.5, 1)]).find((t) => t.line.id === 'openai');
  assert.equal(r.model.slug, 'gpt-6-2-sol');
});

test('a non-base leader alerts, a base one does not', () => {
  assert.match(leaderAlert([m('k', 'kimi', 0.6, 10), m('a', 'anthropic', 0.59, 1)]), /^Лидер рейтинга: k/);
  assert.equal(leaderAlert(fixtureModels), null);
});

test('modelCode drops the version numbers', () => {
  assert.equal(modelCode('claude-fable-5-2'), 'claude-fable');
  assert.equal(modelCode('gpt-6-2-astra'), 'gpt-astra');
  assert.equal(modelCode('gemini-4-neon'), 'gemini-neon');
});

test('newCodes remembers the codes silently on the first run', () => {
  const r = newCodes(fixtureModels, null);
  assert.equal(r.alert, null);
  assert.ok(r.codes.includes('claude-haiku') && r.codes.includes('gpt-luna'));
  assert.equal(r.codes.some((c) => c.startsWith('kimi')), false);
});

test('newCodes names new lines and new codes of base providers only', () => {
  const known = newCodes(fixtureModels, null).codes;
  const models = [...fixtureModels, m('claude-mythos-6', 'anthropic', 0.7, 20), m('gpt-6-3-nova', 'openai', 0.5, 3), m('kimi-k4', 'kimi', 0.6, 1)];
  const r = newCodes(models, known);
  assert.equal(r.alert, 'Новое в рейтинге: claude-mythos-6 — новая линейка; gpt-6-3-nova — новый код в линейке OpenAI.');
  assert.ok(r.codes.includes('claude-mythos') && r.codes.includes('gpt-nova'));
});

test('a known code with a new version is not news', () => {
  const known = newCodes(fixtureModels, null).codes;
  assert.equal(newCodes([...fixtureModels, m('gpt-6-4-astra', 'openai', 0.6, 5)], known).alert, null);
});
