// lib/report.mjs
// What a run tells Max (the push text, in Russian) and git (the commit message), and whether this week is done.
// A role outcome is `{ role, from, fromName, to, model, alert }`: `to` is null when the role stays as it is.
import { describe } from './rules.mjs';

export const SOURCE_URL = 'https://artificialanalysis.ai/agents/coding-agents';

const ROLE_NAME = { main: 'Основная', simple: 'Попроще' };
const COMMIT_ROLE = { main: 'default', simple: 'simple' };

// ISO 8601 week of the local date, such as `2026-W49`: weeks start on Monday, week 1 holds the first Thursday.
export function isoWeek(date) {
  const thursday = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  thursday.setDate(thursday.getDate() - ((thursday.getDay() + 6) % 7) + 3);
  const year = thursday.getFullYear();
  const firstThursday = new Date(year, 0, 4);
  firstThursday.setDate(firstThursday.getDate() - ((firstThursday.getDay() + 6) % 7) + 3);
  const week = 1 + Math.round((thursday - firstThursday) / (7 * 86400000));
  return `${year}-W${String(week).padStart(2, '0')}`;
}

export function shouldSkip(state, now) {
  return state?.week === isoWeek(now);
}

export function composeResult(outcomes) {
  const alerts = outcomes.map((o) => o.alert).filter(Boolean);
  const changes = outcomes.filter((o) => o.to);
  const lines = [...alerts];
  if (changes.length) {
    lines.push(...changes.map((o) => `${ROLE_NAME[o.role]}: ${o.fromName} → ${describe(o.model)}`));
    lines.push('Проверь комментарии про лимиты в opencode.json');
  } else {
    const name = (role) => outcomes.find((o) => o.role === role)?.fromName;
    lines.push(`Модели те же: ${name('main')} / ${name('simple')}`);
  }
  const status = alerts.length ? 'attention' : changes.length ? 'changed' : 'unchanged';
  return { status, message: lines.join('\n') };
}

export function brokenResult(reason) {
  return { status: 'broken', message: `Выбор моделей сломался: ${reason}` };
}

export function commitMessage(outcomes) {
  const changes = outcomes.filter((o) => o.to);
  const subject = `Switch the ${changes.map((o) => `${COMMIT_ROLE[o.role]} model to ${o.model.name}`).join(' and the ')}`;
  const body = [
    ...changes.map((o) => `${o.from} -> ${o.to} (index ${o.model.score.toFixed(3)}, $${o.model.cost.toFixed(2)} per task)`),
    '',
    `Source: ${SOURCE_URL}`,
  ].join('\n');
  return { subject, body };
}
