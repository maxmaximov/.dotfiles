// lib/report.mjs
// What a run tells Max (the push text, in Russian) and git (the commit message), and whether this week is done.
// A role outcome is `{ role, from, fromName, to, model, alert }`: `to` is null when the role stays as it is. A tracked
// outcome is `{ role: 'tracked', tracked, model, to, removed, kept, alert }`: `to` is the ref of the added block of the
// tier's best model, `removed` the `{ ref, name }` blocks of the tier taken out, `kept` its block names when nothing was
// picked.
export const SOURCE_URL = 'https://artificialanalysis.ai/agents/coding-agents';

export const ROLE_NAME = { main: 'Основная', simple: 'Попроще' };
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

const ROLES = ['main', 'simple'];
const switches = (outcomes) => outcomes.filter((o) => ROLES.includes(o.role) && o.to);
const trackedOutcomes = (outcomes) => outcomes.filter((o) => o.role === 'tracked');

const TITLE = 'Еженедельный выбор моделей';

function trackedText(o) {
  if (!o.model) return o.kept.join(', ') || '—';
  return o.removed.length ? `${o.removed.map((r) => r.name).join(', ')} → ${o.model.name}` : o.model.name;
}

// A line per provider with the best model of each tracked tier, then the two roles, then what needs a look.
export function composeResult(outcomes) {
  const alerts = outcomes.flatMap((o) => (o.alert ? o.alert.split('\n') : []));
  const lines = trackedOutcomes(outcomes);
  const labels = [...new Set(lines.map((o) => o.tracked.label))];
  const role = (name) => {
    const o = outcomes.find((x) => x.role === name);
    return o?.to ? `${o.fromName} → ${o.model.name}` : o?.fromName;
  };
  const message = [
    `${TITLE}.`,
    ...labels.map((label) => `${label}: ${lines.filter((o) => o.tracked.label === label).map(trackedText).join(', ')}.`),
    `Мои модели: ${role('main')} и ${role('simple')}.`,
    ...alerts,
  ].join('\n');
  const changed = switches(outcomes).length > 0 || lines.some((o) => o.to || o.removed.length);
  const status = alerts.length ? 'attention' : changed ? 'changed' : 'unchanged';
  return { status, message };
}

export function brokenResult(reason) {
  return { status: 'broken', message: `${TITLE}. Сломалось: ${reason}` };
}

const numbers = (model) => `(index ${model.score.toFixed(3)}, $${model.cost.toFixed(2)} per task)`;

const listed = (parts) => (parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0] ?? '');

export function commitMessage(outcomes) {
  const switched = switches(outcomes);
  const lines = trackedOutcomes(outcomes);
  const adds = lines.filter((o) => o.to);
  const removed = lines.flatMap((o) => o.removed);
  const parts = [];
  if (switched.length) parts.push(`switch the ${switched.map((o) => `${COMMIT_ROLE[o.role]} model to ${o.model.name}`).join(' and the ')}`);
  if (adds.length) parts.push(`add ${listed(adds.map((o) => o.model.name))}`);
  if (removed.length) parts.push(`remove ${listed(removed.map((r) => r.name))}`);
  const subject = listed(parts).replace(/^./, (c) => c.toUpperCase());
  const body = [
    ...switched.map((o) => `${o.from} -> ${o.to} ${numbers(o.model)}`),
    ...adds.map((o) => `add ${o.to} ${numbers(o.model)}`),
    ...removed.map((r) => `remove ${r.ref}`),
    '',
    `Source: ${SOURCE_URL}`,
  ].join('\n');
  return { subject, body };
}
