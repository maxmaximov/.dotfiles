// test/pointer.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLinkPointerController } from '../lib/pointer.mjs';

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

test('switches to pointer on link hover and back on leave, without duplicate updates', () => {
  const surface = makeSurface({ linkAt: (x, y) => (y === 5 && x >= 10 && x <= 20 ? 'https://example.com' : null) });
  const ctrl = createLinkPointerController(surface);

  ctrl.onMouse({ type: 'move', x: 1, y: 1, modifiers: {} });
  assert.deepEqual(surface.calls, []);
  assert.equal(surface.renders, 0);

  ctrl.onMouse({ type: 'move', x: 12, y: 5, modifiers: {} });
  assert.deepEqual(surface.calls, ['pointer']);
  assert.equal(surface.renders, 1);

  // Moving along the same link does not re-emit or re-render.
  ctrl.onMouse({ type: 'move', x: 15, y: 5, modifiers: {} });
  assert.deepEqual(surface.calls, ['pointer']);
  assert.equal(surface.renders, 1);

  ctrl.onMouse({ type: 'move', x: 15, y: 6, modifiers: {} });
  assert.deepEqual(surface.calls, ['pointer', 'default']);
  assert.equal(surface.renders, 2);
});

test('does not show pointer while dragging or holding modifier keys', () => {
  const surface = makeSurface({ linkAt: () => 'https://example.com' });
  const ctrl = createLinkPointerController(surface);

  ctrl.onMouse({ type: 'move', x: 5, y: 5, modifiers: { shift: true } });
  assert.deepEqual(surface.calls, []);

  ctrl.onMouse({ type: 'move', x: 5, y: 5, modifiers: {} });
  assert.deepEqual(surface.calls, ['pointer']);

  ctrl.onMouse({ type: 'drag', x: 6, y: 5, modifiers: {}, isDragging: true });
  assert.deepEqual(surface.calls, ['pointer', 'default']);

  ctrl.onMouse({ type: 'up', x: 6, y: 5, modifiers: {} });
  assert.deepEqual(surface.calls, ['pointer', 'default', 'pointer']);
});

test('onFrame re-evaluates under a stationary cursor when content scrolls', () => {
  let linkVisible = false;
  const surface = makeSurface({ linkAt: () => (linkVisible ? 'https://example.com' : null) });
  const ctrl = createLinkPointerController(surface);

  // Before any mouse position is known, onFrame is a no-op.
  ctrl.onFrame();
  assert.deepEqual(surface.calls, []);

  ctrl.onMouse({ type: 'move', x: 8, y: 4, modifiers: {} });
  assert.deepEqual(surface.calls, []);

  linkVisible = true;
  ctrl.onFrame();
  assert.deepEqual(surface.calls, ['pointer']);

  linkVisible = false;
  ctrl.onFrame();
  assert.deepEqual(surface.calls, ['pointer', 'default']);
});

test('reset restores idle style only when needed and ignores destroyed renderers', () => {
  let destroyed = false;
  const surface = makeSurface({ linkAt: () => 'https://example.com', destroyed: () => destroyed });
  const ctrl = createLinkPointerController(surface);

  ctrl.reset();
  assert.deepEqual(surface.calls, []);

  ctrl.onMouse({ type: 'move', x: 1, y: 1, modifiers: {} });
  assert.deepEqual(surface.calls, ['pointer']);

  ctrl.reset();
  assert.deepEqual(surface.calls, ['pointer', 'default']);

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
});
