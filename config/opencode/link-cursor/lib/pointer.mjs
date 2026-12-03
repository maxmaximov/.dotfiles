const DEFAULT_IDLE = 'default';

function hasBlockingModifiers(modifiers) {
  return Boolean(modifiers?.ctrl || modifiers?.alt || modifiers?.shift);
}

export function formatPreviewUrl(url, maxWidth) {
  if (!url || maxWidth <= 0) return '';
  const clean = url.replace(/[\r\n\t]+/g, ' ').trim();
  if (clean.length <= maxWidth) return clean;
  if (maxWidth === 1) return '…';
  return `${clean.slice(0, maxWidth - 1)}…`;
}

export function createLinkPointerController(surface, { idleStyle = DEFAULT_IDLE, linkStyle = 'pointer', onUrlChange } = {}) {
  let currentStyle = idleStyle;
  let currentUrl = null;
  let last = null;
  let dragging = false;

  function apply(nextUrl) {
    const nextStyle = nextUrl ? linkStyle : idleStyle;
    const urlChanged = nextUrl !== currentUrl;
    const styleChanged = nextStyle !== currentStyle;
    if (!urlChanged && !styleChanged) return false;
    if (surface.isDestroyed?.()) return false;

    if (urlChanged) {
      currentUrl = nextUrl;
      try {
        onUrlChange?.(nextUrl);
      } catch {}
    }

    if (styleChanged) {
      currentStyle = nextStyle;
      try {
        surface.setMousePointer(nextStyle);
        surface.requestRender();
      } catch {}
    }
    return true;
  }

  function evaluate() {
    if (!last || dragging || hasBlockingModifiers(last.modifiers) || surface.isSelecting?.()) {
      return apply(null);
    }
    let url = null;
    try {
      url = surface.getLinkAt(last.x, last.y) || null;
    } catch {
      url = null;
    }
    return apply(url);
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

      if (
        type === 'move' ||
        type === 'over' ||
        type === 'out' ||
        type === 'down' ||
        type === 'up' ||
        type === 'drag' ||
        type === 'drag-end' ||
        type === 'scroll'
      ) {
        evaluate();
      }
    },

    onFrame() {
      if (!last) return;
      evaluate();
    },

    reset() {
      last = null;
      dragging = false;
      apply(null);
    },

    get style() {
      return currentStyle;
    },

    get url() {
      return currentUrl;
    },
  };
}
