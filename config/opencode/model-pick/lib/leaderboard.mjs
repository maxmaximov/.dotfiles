// lib/leaderboard.mjs
// The Artificial Analysis coding agents leaderboard, read from the page itself: it has no free API. The page carries
// its data as JSON inside a JS string, one object per row (agent, model and reasoning effort). Pure: no network.

export const BASE_CREATORS = ['anthropic', 'openai', 'google'];

const ROW_START = /\{"id":"[0-9a-f]{32}","isDefault"/g;
const MIN_SCORED_ROWS = 20;

// The JSON object that starts at `start`, found by matching braces outside strings.
function objectAt(text, start) {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (inString) {
      if (char === '\\') i++;
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
    } else if (char === '{') {
      depth++;
    } else if (char === '}' && --depth === 0) {
      return text.slice(start, i + 1);
    }
  }
  return null;
}

function toRow(raw) {
  const base = { id: raw.id, isRouter: raw.isRouter === true, isUnavailable: raw.isUnavailable === true };
  // Routers and some agent-only rows (e.g. Devin CLI) name no model.
  if (base.isRouter || raw.model === null) {
    return { ...base, slug: null, name: null, creator: null, score: raw.indexScore ?? null, cost: null, agent: raw.agentName ?? null, variant: null };
  }
  const fields = {
    slug: raw.agentRelease?.key?.split(':').slice(1).join(':'),
    name: raw.model?.release?.shortName,
    creator: raw.modelCreators?.[0]?.slug,
    cost: raw.mean?.costUsd,
    agent: raw.agentName,
    variant: raw.model?.name,
  };
  const expected = { slug: 'agentRelease.key', name: 'model.release.shortName', creator: 'modelCreators[0].slug', cost: 'mean.costUsd', agent: 'agentName', variant: 'model.name' };
  for (const [key, path] of Object.entries(expected)) {
    // Models without a public API have no price.
    const ok = key === 'cost'
      ? typeof fields.cost === 'number' || (base.isUnavailable && fields.cost === null)
      : typeof fields[key] === 'string' && fields[key] !== '';
    if (!ok) throw new Error(`строка ${raw.id}: нет поля ${path}`);
  }
  const score = raw.indexScore;
  if (score !== null && score !== undefined && typeof score !== 'number') throw new Error(`строка ${raw.id}: indexScore не число`);
  return { ...base, ...fields, score: score ?? null };
}

export function parseRows(html) {
  const text = html.replaceAll('\\"', '"');
  const rows = new Map();
  try {
    for (const match of text.matchAll(ROW_START)) {
      const json = objectAt(text, match.index);
      if (!json) continue;
      let raw;
      try {
        raw = JSON.parse(json);
      } catch {
        continue;
      }
      if (!rows.has(raw.id)) rows.set(raw.id, toRow(raw));
    }
  } catch (error) {
    return { rows: [], error: error.message };
  }
  if (rows.size === 0) return { rows: [], error: 'на странице нет строк рейтинга' };
  return { rows: [...rows.values()], error: null };
}

const usable = (rows) => rows.filter((r) => !r.isRouter && !r.isUnavailable && r.score !== null && r.slug !== null);

export function validateRows(rows) {
  const scored = rows.filter((r) => r.score !== null).length;
  if (scored < MIN_SCORED_ROWS) return `строк с индексом ${scored}, ожидалось не меньше ${MIN_SCORED_ROWS}`;
  const kept = usable(rows);
  for (const r of kept) {
    if (!(r.score > 0 && r.score <= 1)) return `${r.variant}: индекс ${r.score} вне (0, 1]`;
    if (!(r.cost > 0)) return `${r.variant}: цена ${r.cost}`;
  }
  for (const creator of BASE_CREATORS) {
    if (!kept.some((r) => r.creator === creator)) return `нет моделей ${creator}`;
  }
  return null;
}

export function collapseModels(rows) {
  const best = new Map();
  for (const r of usable(rows)) {
    const current = best.get(r.slug);
    if (!current || r.score > current.score || (r.score === current.score && r.cost < current.cost)) best.set(r.slug, r);
  }
  return [...best.values()]
    .map(({ slug, name, creator, score, cost, agent, variant }) => ({ slug, name, creator, score, cost, agent, variant }))
    .sort((a, b) => b.score - a.score || a.cost - b.cost);
}
