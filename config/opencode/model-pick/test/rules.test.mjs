// test/rules.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { collapseModels, parseRows } from '../lib/leaderboard.mjs';
import { pickMain, pickSimple, pickTop } from '../lib/rules.mjs';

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

test('today top is Gemini 4 Neon', () => {
  assert.deepEqual(pickTop(fixtureModels), { model: fixtureModels[0], alert: null });
  assert.equal(fixtureModels[0].slug, 'gemini-4-neon');
});

test('top from a non-base creator is not added and alerts', () => {
  const r = pickTop([m('k', 'kimi', 0.6, 10), m('a', 'anthropic', 0.59, 1)]);
  assert.equal(r.model, null);
  assert.match(r.alert, /^Самая сильная: k/);
});

test('top on an empty leaderboard alerts', () => {
  assert.notEqual(pickTop([]).alert, null);
});
