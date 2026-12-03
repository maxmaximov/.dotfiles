import os from 'node:os';
import { Plugin } from '@opencode/plugin/tui';
import { BoxRenderable, CodeRenderable, ImageRenderable, TextRenderable } from '@opentui/core';
import { computeFittedBox, computeMaxBox, parseImageBlock } from './lib/image.mjs';

export default Plugin.define({
  id: 'inline-image',
  setup(context) {
    const renderer = context.renderer as any;

    function openModal(source: string, label: string) {
      const termHeight = renderer?.height || process.stdout.rows || 40;
      const modalHeight = Math.max(6, termHeight - 8);
      context.ui.dialog.show(() => (
        <box flexDirection="column" gap={1} paddingLeft={1} paddingRight={1}>
          <box width="100%" height={modalHeight} alignItems="center" justifyContent="center">
            <image source={source} fit="fit" protocol="auto" width="100%" height="100%" />
          </box>
          <text fg={context.theme.text.muted} wrapMode="none" truncate>
            {label}
          </text>
        </box>
      ));
      context.ui.dialog.set({ size: 'xlarge', centered: true });
    }

    const renderImageBlock = (token: any, render: any) => {
      const fallback = render.defaultRender();
      if (fallback instanceof CodeRenderable && fallback.streaming && !token?.closed) {
        return fallback;
      }

      const location = context.location ?? context.data.location.default();
      const parsed = parseImageBlock(token?.text, {
        homeDir: os.homedir(),
        cwd: location?.directory ?? '',
      });
      if (!parsed) return fallback;

      const maxBox = computeMaxBox({
        terminalWidth: renderer?.width || process.stdout.columns || 80,
        terminalHeight: renderer?.height || process.stdout.rows || 40,
      });

      const captionRows = parsed.caption ? 1 : 0;
      const container = new BoxRenderable(renderer, {
        width: '100%',
        height: maxBox.height + captionRows,
        flexDirection: 'column',
        flexShrink: 0,
      });

      const image = new ImageRenderable(renderer, {
        source: parsed.source,
        fit: 'fit',
        protocol: 'auto',
        width: maxBox.width,
        height: maxBox.height,
        flexShrink: 0,
        onLoad(loaded: any) {
          if (image.isDestroyed || container.isDestroyed) return;
          const fitted = computeFittedBox({
            imageWidth: loaded?.width,
            imageHeight: loaded?.height,
            cellAspectRatio: image.cellAspectRatio,
            maxWidth: maxBox.width,
            maxHeight: maxBox.height,
          });
          if (!fitted) return;
          image.width = fitted.width;
          image.height = fitted.height;
          container.height = fitted.height + captionRows;
          container.invalidateIntrinsicSize?.();
          renderer.requestRender?.();
        },
        onError() {
          if (container.isDestroyed) return;
          if (!image.isDestroyed) container.remove(image.id);
          container.add(
            new TextRenderable(renderer, {
              content: `Image unavailable: ${context.ui.format.path(parsed.source)}`,
              fg: context.theme.text.muted,
              wrapMode: 'none',
              height: 1,
              flexShrink: 0,
            }),
          );
          container.height = 1 + captionRows;
          container.invalidateIntrinsicSize?.();
          renderer.requestRender?.();
        },
      });

      image.onMouseUp = (event: any) => {
        if (event?.button !== 0) return;
        if (renderer.getSelection?.()?.getSelectedText?.()) return;
        event.stopPropagation?.();
        const label = parsed.caption
          ? `${parsed.caption} · ${context.ui.format.path(parsed.source)}`
          : context.ui.format.path(parsed.source);
        openModal(parsed.source, label);
      };

      container.add(image);

      if (parsed.caption) {
        container.add(
          new TextRenderable(renderer, {
            content: parsed.caption,
            fg: context.theme.text.muted,
            wrapMode: 'none',
            height: 1,
            flexShrink: 0,
          }),
        );
      }

      return container;
    };

    const unregister = context.markdown.registerCodeBlockRenderer('image', renderImageBlock);
    return () => {
      unregister();
    };
  },
});
