// lib/pointer.mjs
// Pure state machine for switching the terminal mouse pointer to `pointer` while hovering an OSC 8 link.
// Kept free of OpenTUI / Solid imports so it can be unit-tested with `node --test`.

const DEFAULT_IDLE = 'default';

function hasBlockingModifiers(modifiers) {
  return Boolean(modifiers?.ctrl || modifiers?.alt || modifiers?.shift);
}

/**
 * Create a hover-pointer controller bound to a renderer-like surface.
 *
 * `surface`:
 * - `getLinkAt(x, y): string | null`
 * - `setMousePointer(style: string): void`
 * - `requestRender(): void`
 * - `isSelecting?(): boolean`
 * - `isDestroyed?(): boolean`
 */
export function createLinkPointerController(surface, { idleStyle = DEFAULT_IDLE, linkStyle = 'pointer' } = {}) {
  let current = idleStyle;
  let last = null;
  let dragging = false;

  function apply(next) {
    if (next === current) return false;
    if (surface.isDestroyed?.()) return false;
    current = next;
    try {
      surface.setMousePointer(next);
      surface.requestRender();
    } catch {
      // Never crash the TUI if the renderer refuses a cursor update.
    }
    return true;
  }

  function evaluate() {
    if (!last || dragging || hasBlockingModifiers(last.modifiers) || surface.isSelecting?.()) {
      return apply(idleStyle);
    }
    let hasLink = false;
    try {
      hasLink = Boolean(surface.getLinkAt(last.x, last.y));
    } catch {
      hasLink = false;
    }
    return apply(hasLink ? linkStyle : idleStyle);
  }

  return {
    onMouse(event) {
      if (!event) return;
      const { type, x, y, modifiers, isDragging } = event;
      if (type === 'drag') dragging = true;
      else if (type === 'up' || type === 'drag-end') dragging = false;
      else if (type === 'move' && !isDragging) dragging = false;

      if (Number.isInteger(x) && Number.isInteger(y)) {
        last = { x, y, modifiers };
      } else if (modifiers !== undefined && last) {
        last = { ...last, modifiers };
      }

      if (type === 'move' || type === 'over' || type === 'out' || type === 'down' || type === 'up' || type === 'drag' || type === 'drag-end' || type === 'scroll') {
        evaluate();
      }
    },

    // Re-evaluate after a rendered frame (e.g. chat scrolled or streamed under a stationary cursor).
    onFrame() {
      if (!last) return;
      evaluate();
    },

    reset() {
      last = null;
      dragging = false;
      apply(idleStyle);
    },

    get style() {
      return current;
    },
  };
}
