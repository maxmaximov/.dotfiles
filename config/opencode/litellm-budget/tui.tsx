// tui.tsx
// LiteLLM budget block in the opencode session sidebar: the TUI part of this plugin folder. This file is the glue:
// provider settings, the request, storage, the events, the timer, the log and the rendering. The logic is in
// lib/budget.mjs.
import { Plugin } from '@opencode/plugin/tui';
import { createSignal, For } from 'solid-js';
import { attemptPlan, budgetLines, parseUserInfo, resolveApiKey, settingsMemory, strongerTrigger, userInfoUrl } from './lib/budget.mjs';

const MIN_GAP_MS = 5 * 60_000;
const TIMER_MS = 15 * 60_000;
const TIMEOUT_MS = 10_000;
// The three ways a turn ends: the model has answered, the turn has failed, the user has interrupted it.
const TURN_END = ['session.execution.succeeded', 'session.execution.failed', 'session.execution.interrupted'] as const;

// A reason in the words of this file, the only kind that is logged. What opencode, fetch or a parser throws may
// quote the answer or the provider's settings, so it is replaced by such a reason.
class Failure extends Error {}

function reworded(run, reason) {
  try {
    return run();
  } catch {
    throw new Failure(reason);
  }
}

export default Plugin.define({
  id: 'litellm-budget',
  setup(context) {
    const providerID = typeof context.options.provider === 'string' ? context.options.provider : 'jb_litellm_anthropic';
    // Durable and shared by every opencode window: the last successful answer, `{ info, fetchedAt }`.
    const [stored, updateStored] = context.storage.store('budget', { initial: { last: null } });
    // In the memory of this window, kept when the plugin is loaded again: when the last request to LiteLLM left,
    // on the clock of `performance.now()`.
    const [throttle, updateThrottle] = context.storage.memory('throttle', { initial: { lastRequest: -Infinity } });
    const [error, setError] = createSignal(false);
    const [now, setNow] = createSignal(Date.now());
    const disposed = new AbortController();
    let busy = false;
    // The trigger of the attempt that follows the current one, or null.
    let queued = null;

    // One call to opencode or to LiteLLM: it ends with the plugin or after TIMEOUT_MS, whichever comes first.
    async function limited(name, run) {
      const signal = AbortSignal.any([disposed.signal, AbortSignal.timeout(TIMEOUT_MS)]);
      try {
        return await run(signal);
      } catch (err) {
        if (err instanceof Failure) throw err;
        throw new Failure(signal.aborted ? `${name} timed out` : `${name} failed`);
      }
    }

    // Where to ask and with which key, as opencode has them. Null while opencode has not loaded the providers of
    // a directory that it has just opened: it sends `provider.updated` when it has.
    async function readSettings() {
      const location = context.location ?? context.data.location.default();
      const { data: providers } = await limited('provider lookup', (signal) =>
        context.client.provider.list({ location: { directory: location.directory } }, { signal }),
      );
      if (providers.length === 0) return null;
      const provider = providers.find((item) => item.id === providerID);
      if (!provider) throw new Failure(`provider ${providerID} not found`);
      const baseURL = provider.settings?.baseURL;
      if (!baseURL) throw new Failure(`provider ${providerID} has no baseURL`);
      const key = resolveApiKey(provider.settings.apiKey, process.env);
      if (!key) throw new Failure(`provider ${providerID} has no API key`);
      const url = reworded(() => userInfoUrl(baseURL), `provider ${providerID} has a baseURL that is not an http(s) URL`);
      return { url, key };
    }
    // The last reading, in the memory of this plugin only: the timer asks LiteLLM without asking opencode.
    const settings = settingsMemory(readSettings);

    async function fetchUserInfo({ url, key }) {
      const text = await limited('request', async (signal) => {
        // A redirect is not followed, it is an answer that is not 200: the key goes to the provider's origin only.
        const res = await fetch(url, { headers: { authorization: `Bearer ${key}` }, redirect: 'manual', signal });
        if (res.status !== 200) throw new Failure(`HTTP ${res.status}`);
        return await res.text();
      });
      const json = reworded(() => JSON.parse(text), 'the answer is not JSON');
      return reworded(() => parseUserInfo(json), 'the answer has no usable user_info');
    }

    // One attempt at a time, and at most one request to LiteLLM per MIN_GAP_MS, whatever triggers it. An attempt
    // that ends before the request does not start that gap, and a trigger that comes during an attempt is followed
    // by one more attempt, which asks if the gap allows. Both are for a directory that opencode has just opened:
    // `provider.updated` comes a moment later, maybe while the attempt that found no providers is still on its way.
    // What each trigger does is in `attemptPlan`.
    async function refresh(trigger) {
      if (disposed.signal.aborted) return;
      if (busy) {
        queued = strongerTrigger(queued, trigger);
        return;
      }
      const plan = attemptPlan(trigger, performance.now() - throttle.lastRequest >= MIN_GAP_MS);
      if (!plan) return;
      busy = true;
      queued = null;
      try {
        const current = await settings(plan.ask);
        if (!current || !plan.request || disposed.signal.aborted) return;
        updateThrottle((draft) => {
          draft.lastRequest = performance.now();
        });
        const info = await fetchUserInfo(current);
        if (disposed.signal.aborted) return;
        await updateStored((draft) => {
          draft.last = { info, fetchedAt: Date.now() };
        });
        setError(false);
      } catch (err) {
        if (disposed.signal.aborted) return;
        setError(true);
        console.warn(`litellm-budget: refresh failed: ${err instanceof Failure ? err.message : 'unexpected error'}`);
      } finally {
        busy = false;
        setNow(Date.now());
        if (queued) void refresh(queued);
      }
    }

    // The host does not drop these subscriptions when the plugin is unloaded: the cleanup below does.
    const unsubscribe = [
      ...TURN_END.map((type) => context.data.on(type, () => void refresh('turn'))),
      context.data.on('provider.updated', () => void refresh('settings')),
    ];
    const timer = setInterval(() => void refresh('timer'), TIMER_MS);
    void refresh('settings');

    const removeSlot = context.ui.slot({
      prepend: 'sidebar.content', // the first block of the sidebar, above the built-in sections
      render() {
        const tone = (name) =>
          name === 'warning' ? context.theme.text.feedback.warning.base : name === 'error' ? context.theme.text.feedback.error.base : context.theme.text.muted;
        // `stored` is a Solid store, so the block follows its loading and every update, also one made in another window.
        const lines = () => budgetLines({ last: stored.last, error: error(), now: now(), timeZone: undefined });
        return (
          <box>
            <For each={lines()}>
              {(line) =>
                line.tone === 'title' ? (
                  <text fg={context.theme.text.base}>
                    <b>{line.text}</b>
                  </text>
                ) : (
                  <text fg={tone(line.tone)}>{line.text}</text>
                )
              }
            </For>
          </box>
        );
      },
    });

    return () => {
      disposed.abort();
      clearInterval(timer);
      for (const off of unsubscribe) off();
      removeSlot();
    };
  },
});
