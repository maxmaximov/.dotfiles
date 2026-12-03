import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeFittedBox, computeMaxBox, parseImageBlock, resolveImageSource } from '../lib/image.mjs';

test('parseImageBlock parses absolute path with optional caption', () => {
  assert.deepEqual(parseImageBlock('/tmp/cat.png\n'), {
    source: '/tmp/cat.png',
    displayPath: '/tmp/cat.png',
    caption: null,
  });

  assert.deepEqual(parseImageBlock('  /tmp/cat.png \n  Observatory cat  \n'), {
    source: '/tmp/cat.png',
    displayPath: '/tmp/cat.png',
    caption: 'Observatory cat',
  });
});

test('parseImageBlock expands home and relative paths', () => {
  assert.deepEqual(parseImageBlock('~/Pictures/shot.png', { homeDir: '/Users/max' }), {
    source: '/Users/max/Pictures/shot.png',
    displayPath: '~/Pictures/shot.png',
    caption: null,
  });

  assert.deepEqual(parseImageBlock('assets/icon.png', { cwd: '/repo/app' }), {
    source: '/repo/app/assets/icon.png',
    displayPath: 'assets/icon.png',
    caption: null,
  });
});

test('parseImageBlock accepts markdown image syntax and URLs', () => {
  assert.deepEqual(parseImageBlock('![Alt text](/tmp/a.png)'), {
    source: '/tmp/a.png',
    displayPath: '/tmp/a.png',
    caption: 'Alt text',
  });

  assert.deepEqual(parseImageBlock('https://example.com/pic.png'), {
    source: 'https://example.com/pic.png',
    displayPath: 'https://example.com/pic.png',
    caption: null,
  });

  assert.deepEqual(parseImageBlock('data:image/png;base64,AAAA'), {
    source: 'data:image/png;base64,AAAA',
    displayPath: 'data:image/png;base64,AAAA',
    caption: null,
  });
});

test('parseImageBlock rejects empty blocks and non-image data URIs', () => {
  assert.equal(parseImageBlock('   \n\t '), null);
  assert.equal(parseImageBlock('data:text/plain;base64,AAAA'), null);
  assert.equal(resolveImageSource('""'), null);
});

test('computeFittedBox preserves aspect ratio within max cell bounds', () => {
  // 1536x1024 (3:2 landscape) with 2:1 terminal cell aspect -> 3:1 in cells
  assert.deepEqual(
    computeFittedBox({ imageWidth: 1536, imageHeight: 1024, cellAspectRatio: 2, maxWidth: 72, maxHeight: 24 }),
    { width: 72, height: 24 },
  );

  // 1024x1536 (2:3 portrait) with 2:1 cell aspect -> 4:3 in cells
  assert.deepEqual(
    computeFittedBox({ imageWidth: 1024, imageHeight: 1536, cellAspectRatio: 2, maxWidth: 72, maxHeight: 24 }),
    { width: 32, height: 24 },
  );

  assert.equal(computeFittedBox({ imageWidth: 0, imageHeight: 100, maxWidth: 72, maxHeight: 24 }), null);
});

test('computeMaxBox clamps to sensible bounds', () => {
  assert.deepEqual(computeMaxBox({ terminalWidth: 160, terminalHeight: 50 }), { width: 80, height: 22 });
  assert.deepEqual(computeMaxBox({ terminalWidth: 40, terminalHeight: 16 }), { width: 32, height: 8 });
});
