// test/leaderboard.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { collapseModels, parseRows, validateRows } from '../lib/leaderboard.mjs';

const fixture = readFileSync(new URL('./fixtures/page.html', import.meta.url), 'utf8');
const round = (value, digits) => Number(value.toFixed(digits));

function row(overrides = {}) {
  return {
    id: 'a'.repeat(32),
    isDefault: true,
    agentName: 'Codex',
    isRouter: false,
    isUnavailable: false,
    model: { release: { shortName: 'GPT-6.2 Sol' }, name: 'GPT-6.2 Sol (Xhigh)' },
    agentRelease: { key: 'Codex:gpt-6-2-sol' },
    modelCreators: [{ slug: 'openai' }],
    indexScore: 0.5,
    mean: { costUsd: 0.9 },
    ...overrides,
  };
}

// The page embeds its data as JSON inside a JS string, so every quote and backslash is escaped.
function page(objects) {
  const payload = JSON.stringify({ rows: objects }).replace(/["\\]/g, '\\$&');
  return `<html><script>self.__next_f.push([1,"${payload}"])</script></html>`;
}

test('parseRows reads an escaped row and its fields', () => {
  const { rows, error } = parseRows(page([row()]));
  assert.equal(error, null);
  assert.deepEqual(rows, [{
    id: 'a'.repeat(32), slug: 'gpt-6-2-sol', name: 'GPT-6.2 Sol', creator: 'openai', score: 0.5, cost: 0.9,
    agent: 'Codex', variant: 'GPT-6.2 Sol (Xhigh)', isRouter: false, isUnavailable: false,
  }]);
});

test('parseRows dedupes rows by id', () => {
  assert.equal(parseRows(page([row(), row()])).rows.length, 1);
});

test('parseRows keeps a router row without model as a flagged row', () => {
  const { rows, error } = parseRows(page([row({ id: 'b'.repeat(32), isRouter: true, model: null, agentRelease: null })]));
  assert.equal(error, null);
  assert.equal(rows[0].isRouter, true);
});

test('a row that names no model is kept but never becomes a model', () => {
  const { rows, error } = parseRows(page([row({ id: 'c'.repeat(32), model: null, agentRelease: null })]));
  assert.equal(error, null);
  assert.deepEqual(collapseModels(rows), []);
});

test('parseRows reads a row whose text has a quote in it', () => {
  const { rows, error } = parseRows(page([row({ note: 'the "default" effort' })]));
  assert.equal(error, null);
  assert.equal(rows[0].slug, 'gpt-6-2-sol');
});

test('parseRows reports a row that does not parse instead of dropping it', () => {
  const html = page([row()]).replace('\\"indexScore\\":0.5', '\\"indexScore\\":0.5,,');
  assert.match(parseRows(html).error, /a{32}/);
});

test('an unscored row may have no price', () => {
  const { error } = parseRows(page([row({ indexScore: null, mean: { costUsd: null } })]));
  assert.equal(error, null);
});

test('parseRows reports a non-router row without mean', () => {
  const { error } = parseRows(page([row({ mean: undefined })]));
  assert.match(error, /mean/);
});

test('parseRows on an empty page returns an error, not an exception', () => {
  assert.notEqual(parseRows('<html></html>').error, null);
});

test('parseRows reads the 68 unique rows of the fixture page', () => {
  const { rows, error } = parseRows(fixture);
  assert.equal(error, null);
  assert.equal(rows.length, 68);
});

test('collapseModels gives 27 models, Gemini 4 Neon first', () => {
  const models = collapseModels(parseRows(fixture).rows);
  assert.equal(models.length, 27);
  const { slug, name, creator, score, cost } = models[0];
  assert.deepEqual({ slug, name, creator, score: round(score, 3), cost: round(cost, 2) },
    { slug: 'gemini-4-neon', name: 'Gemini 4 Neon', creator: 'google', score: 0.586, cost: 6.86 });
});

test('collapseModels takes the cost of the best-scoring row', () => {
  const fable = collapseModels(parseRows(fixture).rows).find((m) => m.slug === 'claude-fable-5-2');
  assert.equal(round(fable.score, 3), 0.585);
  assert.equal(round(fable.cost, 2), 15.47);
});

test('validateRows accepts the fixture', () => {
  assert.equal(validateRows(parseRows(fixture).rows), null);
});

test('validateRows rejects fewer than 20 rows', () => {
  assert.notEqual(validateRows(parseRows(fixture).rows.slice(0, 19)), null);
});

test('validateRows rejects a page without Google models', () => {
  const rows = parseRows(fixture).rows.filter((r) => r.creator !== 'google');
  assert.match(validateRows(rows), /google/);
});

test('validateRows rejects a usable row with a zero cost', () => {
  const rows = parseRows(fixture).rows.map((r, i) => (i === 0 ? { ...r, cost: 0, isUnavailable: false, isRouter: false } : r));
  assert.notEqual(validateRows(rows), null);
});
