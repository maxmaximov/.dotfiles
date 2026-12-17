// lib/rules.mjs
// Which models to use: the main one is the cheapest of the top 3, the simple one is the cheapest base-provider model
// within 80% of the leader. The best model of each tracked tier is also kept in the config. Models come sorted by score,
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

// Terms: family (Claude, GPT, Gemini), tier (Fable, Opus, Astra, Sol, Neon), generation (5.5, 6.2).
const FAMILIES = [
  { prefix: 'claude-', name: 'Claude' },
  { prefix: 'gpt-', name: 'GPT' },
  { prefix: 'gemini-', name: 'Gemini' },
];
const PROVIDER = { anthropic: 'Anthropic', openai: 'OpenAI', google: 'Google' };

// Tracked tiers: the config keeps the best model of each. `match` is tested on the leaderboard slug and on the normalized
// config id. Claude is tracked per tier, GPT and Gemini as whole families.
export const TRACKED = [
  { id: 'fable', name: 'Claude Fable', label: 'Anthropic', creator: 'anthropic', match: /^claude-fable-/ },
  { id: 'opus', name: 'Claude Opus', label: 'Anthropic', creator: 'anthropic', match: /^claude-opus-/ },
  { id: 'openai', name: 'GPT', label: 'OpenAI', creator: 'openai', match: /^gpt-\d/ },
  { id: 'google', name: 'Gemini', label: 'Google', creator: 'google', match: /^gemini-\d/ },
];

const trackedOf = (model) => TRACKED.find((t) => t.creator === model.creator && t.match.test(model.slug));

export function pickTrackedTops(models) {
  return TRACKED.map((tracked) => {
    const model = [...models].sort(byScore).find((m) => trackedOf(m) === tracked) ?? null;
    return { tracked, model, alert: model ? null : `${tracked.label}: в рейтинге нет моделей ${tracked.name}. Список не меняю.` };
  });
}

export function leaderAlert(models) {
  const leader = [...models].sort(byScore)[0];
  return leader && !isBase(leader) ? `Лидер рейтинга: ${describe(leader)}, ${NOT_BASE}.` : null;
}

// The model's tier without its generation: `gpt-6-2-astra` → `gpt-astra`, `claude-fable-5-2` → `claude-fable`.
export const modelTier = (slug) => slug.split('-').filter((part) => !/^\d+$/.test(part)).join('-');

function newsOf(model) {
  const family = FAMILIES.find((f) => model.slug.startsWith(f.prefix));
  if (!family) return `${model.name} — новое семейство ${PROVIDER[model.creator]}`;
  return `${model.name} — новый уровень ${family.name}${trackedOf(model) ? '' : ', не отслеживается'}`;
}

// Tiers of base-provider models not seen before. `known` null means the first run: remember everything, report nothing.
export function newTiers(models, known) {
  const base = [...models].filter(isBase).sort(byScore);
  const fresh = new Map();
  for (const model of base) {
    const tier = modelTier(model.slug);
    if (known && !known.includes(tier) && !fresh.has(tier)) fresh.set(tier, model);
  }
  const tiers = [...new Set([...(known ?? []), ...base.map((m) => modelTier(m.slug))])].sort();
  const news = [...fresh.values()].map(newsOf);
  return { tiers, alert: news.length ? `Новое в рейтинге: ${news.join('; ')}.` : null };
}
