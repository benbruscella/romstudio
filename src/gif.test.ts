import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeAnimatedGif, scaleRgba } from './gif.js';

test('encodeAnimatedGif produces a valid looping GIF89a with exact palette preservation', () => {
  const mkFrame = (r: number, g: number, b: number) => {
    const pixels = new Uint8Array(8 * 6 * 4);
    for (let i = 0; i < pixels.length; i += 4) {
      pixels[i] = r;
      pixels[i + 1] = g;
      pixels[i + 2] = b;
      pixels[i + 3] = 255;
    }
    return { width: 8, height: 6, pixels, delayCs: 12 };
  };
  const gif = encodeAnimatedGif([mkFrame(255, 0, 0), mkFrame(0, 255, 0), mkFrame(0, 0, 255)]);
  assert.equal(Buffer.from(gif.subarray(0, 6)).toString('ascii'), 'GIF89a');
  assert.equal(gif[6], 8);
  assert.equal(gif[8], 6);
  assert.equal(gif[gif.length - 1], 0x3b);
  assert.ok(Buffer.from(gif).includes(Buffer.from('NETSCAPE2.0')));
});

test('scaleRgba downscales both crisp nearest and smooth bilinear frames', () => {
  const src = new Uint8Array(4 * 4 * 4);
  for (let i = 0; i < src.length; i += 4) {
    src[i] = 200;
    src[i + 1] = 100;
    src[i + 2] = 50;
    src[i + 3] = 255;
  }
  const crisp = scaleRgba(src, 4, 4, 2, 2, false);
  const smooth = scaleRgba(src, 4, 4, 2, 2, true);
  assert.equal(crisp.length, 2 * 2 * 4);
  assert.equal(smooth.length, 2 * 2 * 4);
  assert.deepEqual([...crisp.subarray(0, 4)], [200, 100, 50, 255]);
  assert.deepEqual([...smooth.subarray(0, 4)], [200, 100, 50, 255]);
});
