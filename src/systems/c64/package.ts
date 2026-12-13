import { C64_DISPLAY_HEIGHT, C64_DISPLAY_WIDTH } from './hardware.js';

/** Browser dependencies of this machine, supplied explicitly to the packager. */
export const c64BrowserPackage = {
  id: 'c64',
  runtime: 'shared-c64-player',
  inputFormat: 'joystick-and-keyboard-matrix',
  width: C64_DISPLAY_WIDTH,
  height: C64_DISPLAY_HEIGHT,
  modules: [
    'systems/c64.js',
    ...[
      'hardware',
      'cia',
      'vic',
      'kernal',
      'system',
      'render',
      'snapshot',
      'raster',
      'input',
      'sid-audio',
      'player',
      'title',
    ].map((name) => `systems/c64/${name}.js`),
  ],
};
