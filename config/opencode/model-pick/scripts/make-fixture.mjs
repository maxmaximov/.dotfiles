// scripts/make-fixture.mjs
// node scripts/make-fixture.mjs <page.html> <out.html>: the rows of a saved leaderboard page, trimmed to the fields
// lib/leaderboard.mjs reads and written back the way the page embeds them, as a small test fixture.
import { readFileSync, writeFileSync } from 'node:fs';
import { unescapePage } from '../lib/leaderboard.mjs';

const [input, output] = process.argv.slice(2);
const text = unescapePage(readFileSync(input, 'utf8'));
const seen = new Map();
for (const match of text.matchAll(/\{"id":"[0-9a-f]{32}","isDefault"/g)) {
  let depth = 0;
  let inString = false;
  let end = -1;
  for (let i = match.index; i < text.length && end < 0; i++) {
    const char = text[i];
    if (inString) {
      if (char === '\\') i++;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === '{') depth++;
    else if (char === '}' && --depth === 0) end = i + 1;
  }
  let raw;
  try {
    raw = JSON.parse(text.slice(match.index, end));
  } catch {
    continue;
  }
  if (seen.has(raw.id)) continue;
  seen.set(raw.id, {
    id: raw.id,
    isDefault: raw.isDefault,
    agentName: raw.agentName,
    isRouter: raw.isRouter,
    isUnavailable: raw.isUnavailable,
    model: raw.model && { release: raw.model.release, name: raw.model.name },
    agentRelease: raw.agentRelease && { key: raw.agentRelease.key },
    modelCreators: raw.modelCreators?.map((c) => ({ slug: c.slug })),
    indexScore: raw.indexScore,
    mean: raw.mean && { costUsd: raw.mean.costUsd },
  });
}
const payload = JSON.stringify({ rows: [...seen.values()] }).replace(/["\\]/g, '\\$&');
writeFileSync(output, `<html><script>self.__next_f.push([1,"${payload}"])</script></html>\n`);
console.log(`${seen.size} rows → ${output}`);
