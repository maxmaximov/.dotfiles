import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLinkPointerController, formatPreviewUrl } from '../lib/pointer.mjs';

function makeSurface({ linkAt = () => null, selecting = () => false, destroyed = () => false } = {}) {
  const calls = [];
  let renders = 0;
  return {
    calls,
    get renders() {
      return renders;
    },
    getLinkAt: (x, y) => linkAt(x, y),
    setMousePointer: (style) => calls.push(style),
    requestRender: () => {
      renders += 1;
    },
    isSelecting: selecting,
    isDestroyed: destroyed,
  };
}

test('switches pointer and preview URL on hover, link switch, and leave without duplicate updates', () => {
  const urls = [];
  const surface = makeSurface({
    linkAt: (x, y) => {
      if (y === 5 && x >= 10 && x <= 15) return 'https://a.example';
      if (y === 5 && x >= 16 && x <= 20) return 'https://b.example';
      return null;
    },
  });
  const ctrl = createLinkPointerController(surface, { onUrlChange: (u) => urls.push(u) });

  ctrl.onMouse({ type: 'move', x: 1, y: 1, modifiers: {} });
  assert.deepEqual(surface.calls, []);
  assert.deepEqual(urls, []);

  ctrl.onMouse({ type: 'move', x: 12, y: 5, modifiers: {} });
  assert.deepEqual(surface.calls, ['pointer']);
  assert.deepEqual(urls, ['https://a.example']);
  assert.equal(surface.renders, 1);

  ctrl.onMouse({ type: 'move', x: 14, y: 5, modifiers: {} });
  assert.deepEqual(surface.calls, ['pointer']);
  assert.deepEqual(urls, ['https://a.example']);
  assert.equal(surface.renders, 1);

  ctrl.onMouse({ type: 'move', x: 18, y: 5, modifiers: {} });
  assert.deepEqual(surface.calls, ['pointer']);
  assert.deepEqual(urls, ['https://a.example', 'https://b.example']);
  assert.equal(surface.renders, 1);

  ctrl.onMouse({ type: 'move', x: 18, y: 6, modifiers: {} });
  assert.deepEqual(surface.calls, ['pointer', 'default']);
  assert.deepEqual(urls, ['https://a.example', 'https://b.example', null]);
  assert.equal(surface.renders, 2);
});

test('does not show pointer or URL while dragging or holding modifier keys', () => {
  const urls = [];
  const surface = makeSurface({ linkAt: () => 'https://example.com' });
  const ctrl = createLinkPointerController(surface, { onUrlChange: (u) => urls.push(u) });

  ctrl.onMouse({ type: 'move', x: 5, y: 5, modifiers: { shift: true } });
  assert.deepEqual(surface.calls, []);
  assert.deepEqual(urls, []);

  ctrl.onMouse({ type: 'move', x: 5, y: 5, modifiers: {} });
  assert.deepEqual(surface.calls, ['pointer']);
  assert.deepEqual(urls, ['https://example.com']);

  ctrl.onMouse({ type: 'drag', x: 6, y: 5, modifiers: {}, isDragging: true });
  assert.deepEqual(surface.calls, ['pointer', 'default']);
  assert.deepEqual(urls, ['https://example.com', null]);

  ctrl.onMouse({ type: 'up', x: 6, y: 5, modifiers: {} });
  assert.deepEqual(surface.calls, ['pointer', 'default', 'pointer']);
  assert.deepEqual(urls, ['https://example.com', null, 'https://example.com']);
});

test('onFrame re-evaluates under a stationary cursor when content scrolls', () => {
  let linkVisible = false;
  const urls = [];
  const surface = makeSurface({ linkAt: () => (linkVisible ? 'https://example.com' : null) });
  const ctrl = createLinkPointerController(surface, { onUrlChange: (u) => urls.push(u) });

  ctrl.onFrame();
  assert.deepEqual(surface.calls, []);

  ctrl.onMouse({ type: 'move', x: 8, y: 4, modifiers: {} });
  assert.deepEqual(surface.calls, []);

  linkVisible = true;
  ctrl.onFrame();
  assert.deepEqual(surface.calls, ['pointer']);
  assert.deepEqual(urls, ['https://example.com']);

  linkVisible = false;
  ctrl.onFrame();
  assert.deepEqual(surface.calls, ['pointer', 'default']);
  assert.deepEqual(urls, ['https://example.com', null]);
});

test('reset restores idle style and clears URL, ignoring destroyed renderers', () => {
  let destroyed = false;
  const urls = [];
  const surface = makeSurface({ linkAt: () => 'https://example.com', destroyed: () => destroyed });
  const ctrl = createLinkPointerController(surface, { onUrlChange: (u) => urls.push(u) });

  ctrl.reset();
  assert.deepEqual(surface.calls, []);
  assert.deepEqual(urls, []);

  ctrl.onMouse({ type: 'move', x: 1, y: 1, modifiers: {} });
  ctrl.reset();
  assert.deepEqual(surface.calls, ['pointer', 'default']);
  assert.deepEqual(urls, ['https://example.com', null]);

  ctrl.onMouse({ type: 'move', x: 1, y: 1, modifiers: {} });
  destroyed = true;
  ctrl.reset();
  assert.deepEqual(surface.calls, ['pointer', 'default', 'pointer']);
});

test('handles getLinkAt errors safely', () => {
  const surface = makeSurface({
    linkAt: () => {
      throw new Error('native error');
    },
  });
  const ctrl = createLinkPointerController(surface);

  assert.doesNotThrow(() => ctrl.onMouse({ type: 'move', x: 1, y: 1, modifiers: {} }));
  assert.equal(ctrl.style, 'default');
  assert.equal(ctrl.url, null);
});

test('formatPreviewUrl truncates long URLs to one line with ellipsis', () => {
  assert.equal(formatPreviewUrl('https://a.test', 20), 'https://a.test');
  assert.equal(formatPreviewUrl('https://example.com/very/long/path', 12), 'https://exa…');
  assert.equal(formatPreviewUrl('https://a.test\nfoo', 20), 'https://a.test foo');
  assert.equal(formatPreviewUrl('', 10), '');
});
