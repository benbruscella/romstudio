/** Browser names differ for the Mac key labelled Delete, forward Delete, and
 * numeric keypad keys. Normalize host keys here; machine matrix wiring stays
 * in each system adapter. */
export function browserKey(event: { code: string; key: string }): string {
  if (event.code === 'Backspace' || event.key === 'Backspace') {
    return 'Delete';
  }
  if (/^Numpad[0-9]$/.test(event.code)) {
    return 'Digit' + event.code.slice(6);
  }
  if (event.code === 'NumpadEnter') {
    return 'Enter';
  }
  if (event.code) {
    return event.code;
  }
  if (/^[0-9]$/.test(event.key)) {
    return 'Digit' + event.key;
  }
  if (event.key === ' ') {
    return 'Space';
  }
  return event.key;
}

/** True when a browser/OS modifier shortcut (Cmd, Ctrl, Alt) is held so game
 * key handlers do not swallow reload, copy, tab-switch, or address-bar keys. */
export function isShortcutEvent(event: {
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
}): boolean {
  return Boolean(event.metaKey || event.ctrlKey || event.altKey);
}
