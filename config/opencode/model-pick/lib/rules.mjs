// lib/rules.mjs
// Which models to use: the main one is the cheapest of the top 3, the simple one is the cheapest base-provider model
// within 80% of the leader. Each model line below also keeps its best model in the config. Models come sorted by score,
// best first (lib/leaderboard.mjs `collapseModels`).
import { BASE_CREATORS } from './leaderboard.mjs';

export { BASE_CREATORS };

const SIMPLE_SHARE = 0.8;

const NOT_BASE = 'это не Anthropic, OpenAI или Google';

const isBase = (model) => BASE_CREATORS.includes(model.creator);
const byScore = (a, b) => b.score - a.score || a.cost - b.cost;
const byCost = (a, b) => a.cost - b.cost || b.score - a.score;

export function describe(model) {
  return `${model.name} (${model.creator}, ${model.score.toFixed(3)}, $${model.cost.toFixed(2)} за задачу)`;
}

export function pickMain(models) {
  const top = [...models].sort(byScore).slice(0, 3);
  const candidate = [...top].sort(byCost)[0];
  if (!candidate) return { model: null, alert: 'Основная: рейтинг пуст. Основную не меняю.' };
  if (!isBase(candidate)) {
    return {
      model: null,
      alert: `Основная: самая дешёвая в топ-3 — ${describe(candidate)}, ${NOT_BASE}. Основную не меняю.`,
    };
  }
  return { model: candidate, alert: null };
}

export function pickSimple(models) {
  const sorted = [...models].sort(byScore);
  if (sorted.length === 0) return { model: null, alert: 'Попроще: рейтинг пуст. Попроще не меняю.' };
  const threshold = SIMPLE_SHARE * sorted[0].score;
  const pick = sorted.filter((m) => isBase(m) && m.score >= threshold).sort(byCost)[0];
  if (!pick) {
    return {
      model: null,
      alert: `Попроще: нет моделей Anthropic, OpenAI и Google с индексом от ${threshold.toFixed(3)} (80% от лидера). Попроще не меняю.`,
    };
  }
  const rival = sorted.find((m) => !isBase(m) && m.score > pick.score && m.cost < pick.cost);
  return {
    model: pick,
    alert: rival ? `Попроще: выше ${pick.name} в рейтинге и дешевле — ${describe(rival)}, ${NOT_BASE}.` : null,
  };
}

// Model lines whose best model the config keeps. `match` is tested on the leaderboard slug and on the normalized config id.
export const LINES = [
  { id: 'fable', label: 'Anthropic', creator: 'anthropic', match: /^claude-fable-/ },
  { id: 'opus', label: 'Anthropic', creator: 'anthropic', match: /^claude-opus-/ },
  { id: 'openai', label: 'OpenAI', creator: 'openai', match: /^gpt-\d/ },
  { id: 'google', label: 'Google', creator: 'google', match: /^gemini-\d/ },
];

export function pickLineTops(models) {
  return LINES.map((line) => {
    const model = [...models].sort(byScore).find((m) => m.creator === line.creator && line.match.test(m.slug)) ?? null;
    return { line, model, alert: model ? null : `${line.label}: в рейтинге нет моделей ${line.match.source.replace(/^\^|\\d$/g, '')}*. Список не меняю.` };
  });
}

export function leaderAlert(models) {
  const leader = [...models].sort(byScore)[0];
  return leader && !isBase(leader) ? `Лидер рейтинга: ${describe(leader)}, ${NOT_BASE}.` : null;
}

// The model's family without versions: `gpt-6-2-astra` → `gpt-astra`, `claude-fable-5-2` → `claude-fable`.
export const modelCode = (slug) => slug.split('-').filter((part) => !/^\d+$/.test(part)).join('-');

// Codes of base-provider models not seen before. `known` null means the first run: remember everything, report nothing.
export function newCodes(models, known) {
  const base = [...models].filter(isBase).sort(byScore);
  const fresh = new Map();
  for (const model of base) {
    const code = modelCode(model.slug);
    if (known && !known.includes(code) && !fresh.has(code)) fresh.set(code, model);
  }
  const codes = [...new Set([...(known ?? []), ...base.map((m) => modelCode(m.slug))])].sort();
  const news = [...fresh.values()].map((model) => {
    const line = LINES.find((l) => l.creator === model.creator && l.match.test(model.slug));
    return `${model.name} — ${line ? `новый код в линейке ${line.label}` : 'новая линейка'}`;
  });
  return { codes, alert: news.length ? `Новое в рейтинге: ${news.join('; ')}.` : null };
}
