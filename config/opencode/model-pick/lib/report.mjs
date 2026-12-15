// lib/report.mjs
// What a run tells Max (the push text, in Russian) and git (the commit message), and whether this week is done.
// A role outcome is `{ role, from, fromName, to, model, alert }`: `to` is null when the role stays as it is. The `top`
// outcome is `{ role: 'top', to, model, alert }`: `to` is the ref of a block added to the config, null if none was.
export const SOURCE_URL = 'https://artificialanalysis.ai/agents/coding-agents';

export const ROLE_NAME = { main: 'Основная', simple: 'Попроще', top: 'Самая сильная' };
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

const switches = (outcomes) => outcomes.filter((o) => o.role !== 'top' && o.to);
const added = (outcomes) => outcomes.find((o) => o.role === 'top' && o.to);

const PREFIX = 'Еженедельный выбор моделей.';

// One message: the top, main and simple models, then what needs a look.
export function composeResult(outcomes) {
  const alerts = outcomes.map((o) => o.alert).filter(Boolean).map((alert) => alert.replaceAll('\n', ' '));
  const switched = switches(outcomes);
  const role = (name) => outcomes.find((o) => o.role === name);
  const slot = (name) => {
    const o = role(name);
    return o?.to ? `${o.fromName} → ${o.model.name}` : o?.fromName;
  };
  const top = role('top');
  const topSlot = !top?.model ? '—' : top.to ? `${top.model.name} (добавлена)` : top.model.name;
  const changed = switched.length > 0 || Boolean(added(outcomes));
  const head = `${PREFIX} ${changed ? 'Модели' : 'Модели те же'}: ${topSlot} / ${slot('main')} / ${slot('simple')}`;
  const tail = [...(switched.length ? ['Проверь комментарии про лимиты в opencode.json.'] : []), ...alerts];
  const message = tail.length ? `${head}. ${tail.join(' ')}` : head;
  const status = alerts.length ? 'attention' : changed ? 'changed' : 'unchanged';
  return { status, message };
}

export function brokenResult(reason) {
  return { status: 'broken', message: `${PREFIX} Сломалось: ${reason}` };
}

const numbers = (model) => `(index ${model.score.toFixed(3)}, $${model.cost.toFixed(2)} per task)`;

export function commitMessage(outcomes) {
  const switched = switches(outcomes);
  const top = added(outcomes);
  const switchPart = switched.length ? `Switch the ${switched.map((o) => `${COMMIT_ROLE[o.role]} model to ${o.model.name}`).join(' and the ')}` : '';
  const subject = !top ? switchPart : switchPart ? `${switchPart} and add ${top.model.name}` : `Add ${top.model.name} to the model list`;
  const body = [
    ...switched.map((o) => `${o.from} -> ${o.to} ${numbers(o.model)}`),
    ...(top ? [`add ${top.to} ${numbers(top.model)}`] : []),
    '',
    `Source: ${SOURCE_URL}`,
  ].join('\n');
  return { subject, body };
}
