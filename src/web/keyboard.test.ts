import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browserKey, isShortcutEvent } from './keyboard.js';

test('Mac Delete, forward Delete, numeric keypad and ordinary keys normalize consistently', () => {
  assert.equal(browserKey({ code: 'Backspace', key: 'Backspace' }), 'Delete');
  assert.equal(browserKey({ code: 'Delete', key: 'Delete' }), 'Delete');
  assert.equal(browserKey({ code: 'Numpad0', key: '0' }), 'Digit0');
  assert.equal(browserKey({ code: 'Numpad3', key: '3' }), 'Digit3');
  assert.equal(browserKey({ code: 'Numpad8', key: '8' }), 'Digit8');
  assert.equal(browserKey({ code: 'NumpadEnter', key: 'Enter' }), 'Enter');
  assert.equal(browserKey({ code: '', key: ' ' }), 'Space');
  assert.equal(browserKey({ code: 'ArrowLeft', key: 'ArrowLeft' }), 'ArrowLeft');
});

test('browser modifier shortcuts are detected so game handlers never swallow them', () => {
  assert.equal(isShortcutEvent({}), false);
  assert.equal(isShortcutEvent({ metaKey: true }), true);
  assert.equal(isShortcutEvent({ ctrlKey: true }), true);
  assert.equal(isShortcutEvent({ altKey: true }), true);
});
