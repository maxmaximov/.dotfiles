#!/usr/bin/env node
// pick.mjs
// Weekly model pick: `node pick.mjs [--dry-run]`. Reads the Artificial Analysis coding agents leaderboard, picks the
// main and the simple model and the best model of each tracked tier, checks them in LiteLLM, switches the roles in
// opencode.json, keeps each tier's best model in its model list (replacing the tier's unused blocks) and commits that
// file. Runs every day and works once per ISO week. The last stdout line is always `{ status, message }` JSON and the exit code is 0;
// the opencode automation reads it and sends the message to the phone. The logic is in lib/.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// lib/ is loaded inside the run, so that a missing `npm install` is reported like any other failure.
let applyChanges, readRoles, referencedModels, collapseModels, parseRows, validateRows, buildModelBlock, effortCandidates, effortProbe,
  infoById, LITELLM_ORIGIN, trackedBlocks, matchLitellmId, MODELS_DEV_URL, modelIds, PROVIDER_BY_CREATOR, probeRequest, brokenResult,
  commitMessage, composeResult, isoWeek, ROLE_NAME, shouldSkip, SOURCE_URL, leaderAlert, newTiers, pickTrackedTops, pickMain, pickSimple;

async function loadLib() {
  ({ applyChanges, readRoles, referencedModels } = await import('./lib/config.mjs'));
  ({ collapseModels, parseRows, validateRows } = await import('./lib/leaderboard.mjs'));
  ({ buildModelBlock, effortCandidates, effortProbe, infoById, LITELLM_ORIGIN, trackedBlocks, matchLitellmId, MODELS_DEV_URL, modelIds, PROVIDER_BY_CREATOR, probeRequest } = await import('./lib/litellm.mjs'));
  ({ brokenResult, commitMessage, composeResult, isoWeek, ROLE_NAME, shouldSkip, SOURCE_URL } = await import('./lib/report.mjs'));
  ({ leaderAlert, newTiers, pickTrackedTops, pickMain, pickSimple } = await import('./lib/rules.mjs'));
}

const TIMEOUT_MS = 30_000;
const BRANCH = 'master';
const KEEP = { main: 'Основную не меняю.', simple: 'Попроще не меняю.' };

const dryRun = process.argv.includes('--dry-run');
const here = dirname(fileURLToPath(import.meta.url));
const configPath = resolve(here, '..', 'opencode.json');
const statePath = join(homedir(), '.local', 'state', 'model-pick', 'state.json');

const git = (...args) => execFileSync('git', ['-C', here, ...args], { encoding: 'utf8' }).trim();

async function get(url, headers = {}) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response;
}

function readState() {
  try {
    return JSON.parse(readFileSync(statePath, 'utf8'));
  } catch {
    return null;
  }
}

async function send(request, key) {
  const headers = Object.fromEntries(Object.entries(request.headers).map(([name, value]) => [name, value.replace('{key}', key)]));
  return fetch(request.url, { method: 'POST', headers, body: JSON.stringify(request.body), signal: AbortSignal.timeout(TIMEOUT_MS) });
}

async function probe(creator, modelId, key) {
  const response = await send(probeRequest({ creator, modelId }), key);
  if (!response.ok) throw new Error(`пробный запрос к ${modelId}: HTTP ${response.status}`);
}

let modelsDev;

// Effort levels models.dev lists for the model that LiteLLM also accepts, or null if models.dev lists none.
async function efforts(creator, modelId, key) {
  modelsDev ??= await (await get(MODELS_DEV_URL)).json();
  const candidates = effortCandidates(modelsDev, creator, modelId);
  if (!candidates) return null;
  const accepted = [];
  for (const effort of candidates) {
    if ((await send(effortProbe({ modelId, effort }), key)).ok) accepted.push(effort);
  }
  return accepted;
}

const blockName = (providers, ref) => {
  const slash = ref.indexOf('/');
  return providers[ref.slice(0, slash)]?.models?.[ref.slice(slash + 1)]?.name ?? ref;
};

// The model's ref in the config, plus its block if the config has none yet. Throws a reason to keep things as they are.
async function resolveModel(model, providers, litellm, key) {
  const { creator, slug, name } = model;
  const match = matchLitellmId(creator, slug, litellm.ids);
  if (!match.id) throw new Error(match.error);
  const provider = PROVIDER_BY_CREATOR[creator];
  const ref = `${provider}/${match.id}`;
  if (providers[provider]?.models?.[match.id]) return { ref };
  const block = buildModelBlock({ name, info: litellm.info[match.id], creator, efforts: await efforts(creator, match.id, key) });
  await probe(creator, match.id, key);
  return { ref, block };
}

const withReason = (picked, role, reason) => [picked.alert, `${ROLE_NAME[role]}: ${reason}. ${KEEP[role]}`].filter(Boolean).join('\n');

// The role's outcome (lib/report.mjs) plus the block to add to the config, if the model is new there.
async function resolveRole(role, picked, roles, litellm, key) {
  const refs = role === 'main' ? [roles.main] : [...new Set(Object.values(roles.simple))];
  const base = { role, from: refs.join(', '), fromName: refs.map((ref) => blockName(roles.providers, ref)).join(', '), to: null, model: picked.model, alert: picked.alert };
  if (!picked.model) return base;
  try {
    const { ref, block } = await resolveModel(picked.model, roles.providers, litellm, key);
    if (refs.length === 1 && refs[0] === ref) return base;
    return { ...base, to: ref, block };
  } catch (error) {
    return { ...base, alert: withReason(picked, role, error.message) };
  }
}

const addsOf = (lines) => lines.filter((o) => o.to).map((o) => ({ ref: o.to, block: o.block, after: o.after }));

// The tier's best model stays in the config; its other blocks go unless something refers to them. `text` is the config
// with the role changes and the earlier tiers' blocks applied.
async function resolveTracked(picked, text, litellm, key) {
  const providers = readRoles(text).providers;
  const provider = PROVIDER_BY_CREATOR[picked.tracked.creator];
  const used = referencedModels(text);
  const blocks = trackedBlocks(picked.tracked, providers[provider]?.models).map((id) => ({ ref: `${provider}/${id}`, name: blockName(providers, `${provider}/${id}`) }));
  const unused = blocks.filter((b) => !used.has(b.ref));
  const base = { role: 'tracked', tracked: picked.tracked, model: picked.model, to: null, removed: [], kept: unused.map((b) => b.name), alert: picked.alert };
  if (!picked.model) return base;
  try {
    const { ref, block } = await resolveModel(picked.model, providers, litellm, key);
    const removed = unused.filter((b) => b.ref !== ref);
    // The new block goes next to the tier's blocks that stay.
    const after = blocks.filter((b) => !removed.includes(b)).at(-1)?.ref.slice(provider.length + 1);
    return { ...base, to: block ? ref : null, block, after, removed };
  } catch (error) {
    return { ...base, model: null, alert: `${picked.tracked.label}: ${error.message}. Список не меняю.` };
  }
}

async function run() {
  const state = readState();
  if (!dryRun && shouldSkip(state, new Date())) return { status: 'skipped', message: '' };

  if (!dryRun) {
    const branch = git('branch', '--show-current');
    if (branch !== BRANCH) return brokenResult(`репозиторий dotfiles не на ${BRANCH}, а на «${branch || 'detached HEAD'}»`);
    if (git('status', '--porcelain', '--', configPath)) return brokenResult('в opencode.json незакоммиченные правки');
  }

  const key = process.env.OPENCODE_JB_LITELLM_API_KEY;
  if (!key) return brokenResult('нет OPENCODE_JB_LITELLM_API_KEY');

  const { rows, error } = parseRows(await (await get(SOURCE_URL)).text());
  const invalid = error ?? validateRows(rows);
  if (invalid) return brokenResult(`рейтинг не разобрался: ${invalid}`);
  const models = collapseModels(rows);

  const auth = { authorization: `Bearer ${key}` };
  const [modelList, modelInfo] = await Promise.all([
    get(`${LITELLM_ORIGIN}/v1/models`, auth).then((r) => r.json()),
    get(`${LITELLM_ORIGIN}/v1/model/info`, auth).then((r) => r.json()),
  ]);
  const litellm = { ids: modelIds(modelList), info: infoById(modelInfo) };

  const text = readFileSync(configPath, 'utf8');
  const roles = readRoles(text);
  const outcomes = [
    await resolveRole('main', pickMain(models), roles, litellm, key),
    await resolveRole('simple', pickSimple(models), roles, litellm, key),
  ];
  const withRoles = applyChanges(text, Object.fromEntries(outcomes.filter((o) => o.to).map((o) => [o.role, { ref: o.to, block: o.block }])));
  const lines = [];
  for (const picked of pickTrackedTops(models)) {
    lines.push(await resolveTracked(picked, applyChanges(withRoles, { adds: addsOf(lines) }), litellm, key));
  }
  const tiers = newTiers(models, state?.tiers ?? null);
  outcomes.push(...lines, { role: 'leader', alert: leaderAlert(models) }, { role: 'tiers', alert: tiers.alert });
  const result = composeResult(outcomes);

  const updated = applyChanges(withRoles, { adds: addsOf(lines), remove: lines.flatMap((o) => o.removed.map((r) => r.ref)) });
  if (updated !== text) {
    readRoles(updated);
    if (dryRun) {
      const scratch = join(mkdtempSync(join(tmpdir(), 'model-pick-')), 'opencode.json');
      writeFileSync(scratch, updated);
      try {
        execFileSync('diff', ['-u', configPath, scratch], { encoding: 'utf8' });
      } catch (diff) {
        process.stderr.write(diff.stdout);
      }
    } else {
      const { subject, body } = commitMessage(outcomes);
      writeFileSync(configPath, updated);
      try {
        git('add', '--', configPath);
        git('commit', '-q', '-m', subject, '-m', body, '--', configPath);
      } catch (error) {
        // An uncommitted switch would stop every later run at the dirty-file check: put the file back.
        writeFileSync(configPath, text);
        try {
          git('reset', '-q', '--', configPath);
        } catch {}
        const reason = String(error.stderr ?? '').trim().split('\n')[0] || 'git commit завершился с ошибкой';
        return brokenResult(`коммит не удался, opencode.json оставлен как был: ${reason}`);
      }
    }
  }

  if (!dryRun) {
    mkdirSync(dirname(statePath), { recursive: true });
    writeFileSync(statePath, `${JSON.stringify({ lastSuccess: new Date().toISOString(), week: isoWeek(new Date()), tiers: tiers.tiers })}\n`);
  }
  return result;
}

let result;
try {
  await loadLib();
} catch (error) {
  const reason = error?.code === 'ERR_MODULE_NOT_FOUND' ? `нет зависимостей, выполни npm install в ${here}` : String(error?.message ?? error);
  result = { status: 'broken', message: `Выбор моделей сломался: ${reason}` };
}
if (!result) {
  try {
    result = await run();
  } catch (error) {
    result = brokenResult(String(error?.message ?? error));
  }
}
console.log(JSON.stringify(result));
