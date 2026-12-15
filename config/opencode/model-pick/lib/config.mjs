// lib/config.mjs
// The two roles in opencode.json and the edit that switches them. The file is JSONC with comments and hand-kept
// formatting, so it is edited in place: changed values only, and a new model block written the way the existing ones
// are (a key per line, a value on one line unless it gets too long). Pure: text in, text out.
import { applyEdits, findNodeAtLocation, modify, parse, parseTree } from 'jsonc-parser';

const SIMPLE_AGENTS = ['explore', 'general', 'title'];
const MAX_LINE = 120;

export function readRoles(text) {
  const errors = [];
  const config = parse(text, errors, { allowTrailingComma: true });
  if (errors.length) throw new Error('opencode.json не разбирается');
  return {
    main: config.model,
    simple: Object.fromEntries(SIMPLE_AGENTS.map((agent) => [agent, config.agents?.[agent]?.model])),
    providers: config.providers ?? {},
  };
}

// `{ "a": 1, "b": ["x", "y"] }`, the one-line style of the config.
function inline(value) {
  if (Array.isArray(value)) return `[${value.map(inline).join(', ')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}: ${inline(item)}`);
    return entries.length ? `{ ${entries.join(', ')} }` : '{}';
  }
  return JSON.stringify(value);
}

function property(key, value, indent, last) {
  const comma = last ? '' : ',';
  const line = `${indent}${JSON.stringify(key)}: ${inline(value)}${comma}`;
  if (line.length <= MAX_LINE || !value || typeof value !== 'object' || Array.isArray(value)) return [line];
  const entries = Object.entries(value);
  return [
    `${indent}${JSON.stringify(key)}: {`,
    ...entries.map(([k, v], i) => `${indent}  ${JSON.stringify(k)}: ${inline(v)}${i === entries.length - 1 ? '' : ','}`),
    `${indent}}${comma}`,
  ];
}

function insertBlock(text, provider, id, block) {
  const models = findNodeAtLocation(parseTree(text), ['providers', provider, 'models']);
  if (!models) throw new Error(`в opencode.json нет providers.${provider}.models`);
  const last = models.children?.at(-1);
  if (!last) throw new Error(`providers.${provider}.models пуст`);
  const lineStart = text.lastIndexOf('\n', last.offset) + 1;
  const indent = text.slice(lineStart, last.offset);
  const entries = Object.entries(block);
  const lines = [
    `${indent}${JSON.stringify(id)}: {`,
    ...entries.flatMap(([key, value], i) => property(key, value, `${indent}  `, i === entries.length - 1)),
    `${indent}}`,
  ];
  const end = last.offset + last.length;
  return `${text.slice(0, end)},\n${lines.join('\n')}${text.slice(end)}`;
}

const set = (text, path, value) => applyEdits(text, modify(text, path, value, { formattingOptions: { insertSpaces: true, tabSize: 2 } }));

const splitRef = (ref) => {
  const slash = ref.indexOf('/');
  return [ref.slice(0, slash), ref.slice(slash + 1)];
};

export function applyChanges(text, changes) {
  let out = text;
  if (changes.main) out = set(out, ['model'], changes.main.ref);
  if (changes.simple) {
    for (const agent of SIMPLE_AGENTS) out = set(out, ['agents', agent, 'model'], changes.simple.ref);
  }
  for (const change of [changes.main, changes.simple, changes.add]) {
    if (!change?.block) continue;
    const [provider, id] = splitRef(change.ref);
    if (readRoles(out).providers[provider]?.models?.[id]) continue;
    out = insertBlock(out, provider, id, change.block);
  }
  return out;
}
