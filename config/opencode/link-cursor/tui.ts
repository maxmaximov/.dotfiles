// tui.ts
// Changes the terminal mouse pointer (OSC 22) to `pointer` while hovering clickable OSC 8 links in OpenCode TUI.
import { Plugin } from '@opencode/plugin/tui';
import { createLinkPointerController } from './lib/pointer.mjs';

export default Plugin.define({
  id: 'link-cursor',
  setup(context) {
    const renderer = context.renderer as any;
    if (!renderer || typeof renderer.getLinkAt !== 'function' || typeof renderer.setMousePointer !== 'function' || !renderer.root) {
      return;
    }

    const controller = createLinkPointerController({
      getLinkAt: (x: number, y: number) => renderer.getLinkAt(x, y),
      setMousePointer: (style: string) => renderer.setMousePointer(style),
      requestRender: () => renderer.requestRender?.(),
      isSelecting: () => Boolean(renderer.getSelection?.()?.isDragging),
      isDestroyed: () => Boolean(renderer.isDestroyed || renderer._isDestroyed),
    });

    const root = renderer.root;
    const previousOnMouse = root.onMouse;
    const onMouse = (event: any) => {
      previousOnMouse?.call(root, event);
      controller.onMouse(event);
    };
    root.onMouse = onMouse;

    const onFrame = () => controller.onFrame();
    renderer.on?.('frame', onFrame);

    return () => {
      if (root.onMouse === onMouse) root.onMouse = previousOnMouse;
      renderer.off?.('frame', onFrame);
      controller.reset();
    };
  },
});
