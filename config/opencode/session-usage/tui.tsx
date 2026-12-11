// tui.tsx
// Collapsible session usage summary in the opencode session sidebar (skills, MCP, Code Mode, subagents, tools).
import { Plugin } from '@opencode/plugin/tui';
import { createMemo, For, Show } from 'solid-js';
import { analyzeSessionUsage, formatHeaderSummary, formatSidebarSections } from './lib/usage.mjs';

export default Plugin.define({
  id: 'session-usage',
  setup(context) {
    const [state, updateState] = context.storage.store('state', {
      initial: { collapsed: true },
    });

    const toggle = () => {
      void updateState((draft) => {
        draft.collapsed = !draft.collapsed;
      });
    };

    context.keymap.layer(() => ({
      mode: 'global',
      commands: [
        {
          id: 'session-usage.toggle',
          title: 'Toggle session usage',
          palette: true,
          run: toggle,
        },
      ],
    }));

    const location = context.location ?? context.data.location.default();
    if (location && !(context.data.location.mcp.server.list(location)?.length)) {
      void context.data.location.mcp.server.sync(location).catch(() => {});
    }

    const toneColor = (tone: string) => {
      if (tone === 'error') return context.theme.text.feedback.error.base;
      if (tone === 'warning') return context.theme.text.feedback.warning.base;
      return context.theme.text.muted;
    };

    const handleHeaderClick = (event: any) => {
      if (event?.button !== undefined && event.button !== 0) return;
      if ((context.renderer as any)?.getSelection?.()?.getSelectedText?.()) return;
      event?.stopPropagation?.();
      toggle();
    };

    const removeSlot = context.ui.slot({
      append: 'sidebar.content',
      render(props: { sessionID: string }) {
        const usage = createMemo(() => {
          const loc = context.location ?? context.data.location.default();
          const messages = context.data.session.message.list(props.sessionID) ?? [];
          const mcpServers = (loc ? context.data.location.mcp.server.list(loc) : undefined) ?? [];
          return analyzeSessionUsage(messages, { mcpServers });
        });

        const header = createMemo(() => formatHeaderSummary(usage(), { collapsed: state.collapsed }));
        const sections = createMemo(() => (state.collapsed ? [] : formatSidebarSections(usage())));

        return (
          <box flexDirection="column">
            <box flexDirection="row" gap={1} onMouseUp={handleHeaderClick}>
              <text fg={context.theme.text.base} wrapMode="none" truncate>
                <b>{header().label}</b>
              </text>
              <Show when={header().missBadge}>
                {(badge) => (
                  <text fg={context.theme.text.feedback.warning.base} wrapMode="none">
                    {badge()}
                  </text>
                )}
              </Show>
            </box>
            <Show when={!state.collapsed}>
              <Show
                when={!usage().isEmpty}
                fallback={<text fg={context.theme.text.muted}>  No usage yet</text>}
              >
                <For each={sections()}>
                  {(section) => (
                    <box flexDirection="column">
                      <text fg={context.theme.text.base}>{section.title}</text>
                      <For each={section.lines}>
                        {(line) => (
                          <text fg={toneColor(line.tone)} wrapMode="none" truncate>
                            {line.text}
                          </text>
                        )}
                      </For>
                    </box>
                  )}
                </For>
              </Show>
            </Show>
          </box>
        );
      },
    });

    return () => {
      removeSlot();
    };
  },
});
