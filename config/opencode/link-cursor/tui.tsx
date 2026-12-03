import { Plugin } from '@opencode/plugin/tui';
import { createSignal, Show } from 'solid-js';
import { createLinkPointerController, formatPreviewUrl } from './lib/pointer.mjs';

export default Plugin.define({
  id: 'link-cursor',
  setup(context) {
    const renderer = context.renderer as any;
    if (!renderer || typeof renderer.getLinkAt !== 'function' || typeof renderer.setMousePointer !== 'function' || !renderer.root) {
      return;
    }

    const [hoveredUrl, setHoveredUrl] = createSignal<string | null>(null);
    const [cols, setCols] = createSignal<number>(renderer.width || process.stdout.columns || 80);

    const controller = createLinkPointerController(
      {
        getLinkAt: (x: number, y: number) => renderer.getLinkAt(x, y),
        setMousePointer: (style: string) => renderer.setMousePointer(style),
        requestRender: () => renderer.requestRender?.(),
        isSelecting: () => Boolean(renderer.getSelection?.()?.isDragging),
        isDestroyed: () => Boolean(renderer.isDestroyed || renderer._isDestroyed),
      },
      { onUrlChange: setHoveredUrl },
    );

    const root = renderer.root;
    const previousOnMouse = root.onMouse;
    const onMouse = (event: any) => {
      previousOnMouse?.call(root, event);
      controller.onMouse(event);
    };
    root.onMouse = onMouse;

    const onFrame = () => controller.onFrame();
    const onResize = (width: number) => {
      if (Number.isInteger(width) && width > 0) setCols(width);
    };
    renderer.on?.('frame', onFrame);
    renderer.on?.('resize', onResize);

    const removeSlot = context.ui.slot({
      append: 'app',
      render() {
        const text = () => formatPreviewUrl(hoveredUrl(), Math.max(16, cols() - 4));
        return (
          <Show when={text()}>
            {(label) => (
              <box
                position="absolute"
                bottom={0}
                left={0}
                zIndex={2000}
                backgroundColor={context.theme.background.raised.base}
                paddingLeft={1}
                paddingRight={1}
              >
                <text fg={context.theme.text.base} wrapMode="none">
                  {label()}
                </text>
              </box>
            )}
          </Show>
        );
      },
    });

    return () => {
      if (root.onMouse === onMouse) root.onMouse = previousOnMouse;
      renderer.off?.('frame', onFrame);
      renderer.off?.('resize', onResize);
      removeSlot();
      controller.reset();
    };
  },
});
