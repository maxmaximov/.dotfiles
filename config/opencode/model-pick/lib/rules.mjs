// lib/rules.mjs
// Which models to use: the main one is the cheapest of the top 3, the simple one is the cheapest base-provider model
// within 80% of the leader, the top one is the leader itself (only added to the config, never assigned). Models come sorted by score, best first (lib/leaderboard.mjs `collapseModels`).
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

export function pickTop(models) {
  const leader = [...models].sort(byScore)[0];
  if (!leader) return { model: null, alert: 'Самая сильная: рейтинг пуст.' };
  if (!isBase(leader)) {
    return { model: null, alert: `Самая сильная: ${describe(leader)}, ${NOT_BASE}. В конфиг не добавляю.` };
  }
  return { model: leader, alert: null };
}
