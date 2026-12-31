import { BrowserAudio } from '../../../web/audio.js';
import { sampleN64Gamepad } from '../../../web/gamepad.js';
import { browserKey, isShortcutEvent } from '../../../web/keyboard.js';
import { deleteSave, loadSave, writeSave } from '../../../web/saves.js';
import { deskView } from '../../../web/desk/view.js';
import type { DeskRun, DeskState, DeskStepKind, DeskTarget } from '../../../web/desk/types.js';
import { n64AcceptedKeys, n64AudioHeadroomSeconds, n64StandardLegend } from './protocol.js';
import {
  defaultGpuSettings,
  type GpuDisplaySettings,
  type GpuTextureFilter,
} from '../gpu-rdp-state.js';
import { N64GpuRenderer } from './gpu-rdp.js';
import type {
  N64DeskRequest,
  N64ExecutionTier,
  N64InputMark,
  N64WorkerRequest,
  N64WorkerReply,
  N64WebTitle,
} from './protocol.js';

const get = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) {
    throw new Error(`Missing ${id}.`);
  }
  return element as T;
};
const canvas = get<HTMLCanvasElement>('screen'),
  gpuCanvas = document.getElementById('screen-gpu') as HTMLCanvasElement | null,
  context = canvas.getContext('2d');
if (!context) {
  throw new Error('Canvas is unavailable.');
}
const play = get<HTMLButtonElement>('play'),
  pause = get<HTMLButtonElement>('pause');
const status = get('status'),
  audio = new BrowserAudio(n64AudioHeadroomSeconds),
  held = new Set<string>();
let worker: Worker | undefined,
  title: N64WebTitle,
  gpuRenderer: N64GpuRenderer | undefined,
  ready = false,
  started = false,
  running = false,
  sound = true,
  smoothDisplay = true,
  restart = false,
  saveKey = '';
const gpuSettings: GpuDisplaySettings = { ...defaultGpuSettings };

function activeCanvas(): HTMLCanvasElement {
  return gpuCanvas && !gpuCanvas.hidden ? gpuCanvas : canvas;
}

function isGpuActive(): boolean {
  return Boolean(gpuRenderer && gpuCanvas && gpuSettings.renderer === 'gpu' && !deskActive);
}

function saveGpuSettings(): void {
  try {
    localStorage.setItem('romstudio-n64-gpu', JSON.stringify(gpuSettings));
  } catch {
    // Storage may be unavailable in sandboxed contexts.
  }
}

function syncGpuUi(): void {
  const gpuControls = document.getElementById('gpu-controls');
  const displayFilter = document.getElementById('display-filter');
  const gpuToggle = document.getElementById('gpu-toggle') as HTMLButtonElement | null;
  const gpuAspect = document.getElementById('gpu-aspect') as HTMLButtonElement | null;
  const gpuScale = document.getElementById('gpu-scale') as HTMLButtonElement | null;
  const gpuFilter = document.getElementById('gpu-filter') as HTMLButtonElement | null;
  const gpuMode = isGpuActive();

  if (gpuCanvas) {
    gpuCanvas.hidden = !gpuMode;
    gpuCanvas.classList.toggle('widescreen', gpuSettings.widescreen);
    gpuCanvas.classList.add('smooth');
    gpuCanvas.dataset.renderer = gpuMode ? 'webgl2' : 'software';
    gpuCanvas.dataset.scale = String(gpuSettings.scale);
    gpuCanvas.dataset.widescreen = String(gpuSettings.widescreen);
  }
  canvas.hidden = gpuMode;

  if (gpuControls) {
    gpuControls.hidden = !gpuRenderer || deskActive;
  }
  if (displayFilter) {
    displayFilter.hidden = gpuMode;
  }
  if (gpuToggle) {
    gpuToggle.textContent = gpuSettings.renderer === 'gpu' ? 'GPU' : 'SW';
    gpuToggle.setAttribute('aria-pressed', String(gpuSettings.renderer === 'gpu'));
  }
  if (gpuAspect) {
    gpuAspect.textContent = gpuSettings.widescreen ? '16:9' : '4:3';
    gpuAspect.setAttribute('aria-pressed', String(gpuSettings.widescreen));
    gpuAspect.disabled = gpuSettings.renderer !== 'gpu';
  }
  if (gpuScale) {
    gpuScale.textContent = `${gpuSettings.scale}× HD`;
    gpuScale.setAttribute('aria-pressed', String(gpuSettings.scale > 1));
    gpuScale.disabled = gpuSettings.renderer !== 'gpu';
  }
  if (gpuFilter) {
    gpuFilter.textContent =
      gpuSettings.filter === 'n64-3pt'
        ? 'N64 3-Pt'
        : gpuSettings.filter === 'smooth'
          ? 'Smooth'
          : 'Crisp';
    gpuFilter.disabled = gpuSettings.renderer !== 'gpu';
  }
}

function applyGpuSettings(persist = true): void {
  gpuRenderer?.updateSettings(gpuSettings);
  syncGpuUi();
  if (persist) {
    saveGpuSettings();
  }
  post({
    type: 'gpu-config',
    renderer: gpuRenderer ? gpuSettings.renderer : 'software',
    widescreen: gpuSettings.widescreen,
  });
}

function applyDisplayFilter(smooth: boolean, persist = true): void {
  smoothDisplay = smooth;
  canvas.classList.toggle('smooth', smooth);
  const button = document.getElementById('display-filter');
  if (button) {
    button.textContent = smooth ? 'Smooth' : 'Sharp';
    button.setAttribute('aria-pressed', String(smooth));
    button.title = smooth ? 'Switch to sharp pixel scaling' : 'Switch to smooth display scaling';
  }
  if (persist) {
    try {
      localStorage.setItem('romstudio-display-n64', smooth ? 'smooth' : 'sharp');
    } catch {
      // Storage may be unavailable in sandboxed contexts.
    }
  }
}

function post(message: N64WorkerRequest): void {
  worker?.postMessage(message);
}

// ROM Desk: every call is answered by the machine worker (docs/DESK.md).
let deskActive = false,
  deskId = 0;
const deskPending = new Map<
  number,
  { resolve(value: unknown): void; reject(error: Error): void }
>();
function deskCall<T>(request: N64DeskRequest): Promise<T> {
  const id = ++deskId;
  return new Promise<T>((resolve, reject) => {
    deskPending.set(id, { resolve: resolve as (value: unknown) => void, reject });
    post({ type: 'desk', id, request });
  });
}
const rdramRegion = { id: 'rdram', label: 'RDRAM (KSEG0 addresses)', start: 0x80000000, size: 0 };
const deskTarget: DeskTarget = {
  system: 'n64',
  steps: [
    {
      kind: 'cpu',
      label: 'Step CPU',
      title: 'Run machine ticks until the VR4300 retires one instruction',
    },
    {
      kind: 'rsp',
      label: 'Step RSP',
      title: 'Run machine ticks until the RSP retires one instruction',
    },
    { kind: 'frame', label: 'Frame', title: 'Run to the next VI FullSync' },
  ],
  memory: [
    // Sized from the cartridge's declared RDRAM when the machine is ready.
    rdramRegion,
    { id: 'dmem', label: 'RSP DMEM', start: 0, size: 0x1000 },
    { id: 'imem', label: 'RSP IMEM', start: 0, size: 0x1000 },
  ],
  open() {
    deskActive = true;
    running = false;
    held.clear();
    audio.stop();
    syncGpuUi();
    pause.textContent = 'Resume';
    pause.disabled = true;
    status.textContent = 'ROM Desk';
    status.dataset.state = 'desk';
    return deskCall<DeskState>({ op: 'open' });
  },
  async close() {
    await deskCall({ op: 'close' });
    deskActive = false;
    syncGpuUi();
    started = running = true;
    pause.textContent = 'Pause';
    pause.disabled = false;
    status.textContent = 'Playing';
    status.dataset.state = 'playing';
    startSound();
  },
  state: () => deskCall({ op: 'state' }),
  step: (kind: DeskStepKind) => deskCall({ op: 'step', kind }),
  run: (request: DeskRun) => deskCall({ op: 'run', ...request }),
  interrupt: () => post({ type: 'desk', id: 0, request: { op: 'interrupt' } }),
  read: (space: string, address: number, length: number) =>
    deskCall({ op: 'read', space, address, length }),
  restart: () => deskCall({ op: 'restart' }),
  checkpoints: () => deskCall({ op: 'checkpoints' }),
  rewind: (id: number) => deskCall({ op: 'rewind', id }),
  inspectPixel: (x: number, y: number) => deskCall({ op: 'inspectPixel', x, y }),
};
const desk = deskView({
  button: get<HTMLButtonElement>('desk-toggle'),
  section: get('desk'),
  symbolsUrl: new URL('../../../desk/symbols.json', import.meta.url).href,
  target: () => deskTarget,
  canvas,
});
function startSound(): void {
  if (!sound || !running) {
    return;
  }
  void audio
    .resume()
    .then(() => {
      post({ type: 'audio', sampleRate: audio.sampleRate });
      get('sound').textContent = 'Sound on';
      get('sound').setAttribute('aria-pressed', 'true');
      get('sound-note').textContent = 'Original stereo PCM; output is approximate.';
    })
    .catch(() => {
      get('sound-note').textContent = 'Press Enable sound to retry audio.';
    });
}
// Presentation (issue #11): by default a finished picture waits for the next
// animation frame, so the canvas changes in step with the display.
// `?present=immediate` draws on arrival instead, for comparison runs.
const search = new URLSearchParams(location.search);
const presentImmediately = search.get('present') === 'immediate',
  presentNewest = search.get('present') === 'raf';
let pendingPixels: { pixels: Uint8Array; width?: number; height?: number } | undefined;
/** Paced presentation (the default): a picture with guest time t is shown on
 * the first animation frame at or after t + offset. The offset follows the
 * latest-arriving picture of the last two seconds, so pictures produced or
 * drawn unevenly are shown evenly, but it never exceeds the earliest by more
 * than one game frame: the added latency is bounded by one period. */
const paced = {
  queue: [] as {
    pixels: Uint8Array;
    width?: number;
    height?: number;
    due: number;
    marks: N64InputMark[];
  }[],
  window: [] as number[],
  // The game's own frame period: the median guest time between pictures
  // (40 ms for a 25 Hz PAL game, 33 ms for 30 Hz NTSC), not a fixed value.
  deltas: [] as number[],
  lastGuest: undefined as number | undefined,
};
function framePeriod(): number {
  const sorted = [...paced.deltas].sort((a, b) => a - b);
  return sorted.length ? Math.min(100, Math.max(10, sorted[sorted.length >> 1]!)) : 40;
}
function arrive(
  pixels: Uint8Array,
  frameTicks: number,
  marks: N64InputMark[],
  width?: number,
  height?: number,
): void {
  const guest = frameTicks / 93750,
    needed = performance.now() - guest,
    w = paced.window;
  if (paced.lastGuest !== undefined && guest > paced.lastGuest) {
    paced.deltas.push(guest - paced.lastGuest);
    if (paced.deltas.length > 25) {
      paced.deltas.shift();
    }
  }
  paced.lastGuest = guest;
  // A load, pause or reset moves the guest clock against the wall clock:
  // start again from this picture rather than waiting or rushing.
  if (w.length && Math.abs(needed - Math.min(...w)) > 500) {
    w.length = 0;
    for (const frame of paced.queue.splice(0)) {
      pendingMarks.push(...frame.marks);
    }
  }
  const period = framePeriod();
  if (w.length && needed < Math.min(...w) - period) {
    // Earlier than any recent picture: the machine banked time during a
    // level load. Keep the schedule rather than re-anchoring to it.
    const floor = Math.min(...w);
    paced.queue.push({
      pixels,
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      due: guest + Math.min(Math.max(...w), floor + period),
      marks,
    });
    return;
  }
  w.push(needed);
  if (w.length > 50) {
    w.shift();
  }
  const floor = Math.min(...w),
    offset = Math.min(Math.max(...w), floor + period);
  paced.queue.push({
    pixels,
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    due: guest + offset,
    marks,
  });
}
function presentDue(): void {
  const now = performance.now();
  let chosen: (typeof paced.queue)[number] | undefined;
  while (paced.queue.length && paced.queue[0]!.due <= now + 4) {
    // Pictures overtaken before their turn are skipped; their marks go on.
    if (chosen) {
      pendingMarks.push(...chosen.marks);
    }
    chosen = paced.queue.shift()!;
  }
  if (chosen) {
    pendingMarks.push(...chosen.marks);
    present(chosen.pixels, chosen.width, chosen.height);
  }
}
// Measured key presses travelling with the next picture to be presented.
let pendingMarks: N64InputMark[] = [];
// Epoch time of the key event being forwarded, while measuring.
let keyMark: number | undefined;
// Measurement (`?measure`): timestamps in epoch milliseconds, read by
// `roms measure` through window.romStudioMeasure.
const measure = search.has('measure')
  ? {
      produced: [] as { at: number; ticks: number; polls: number }[],
      drawn: [] as number[],
      arrived: [] as number[],
      presented: [] as number[],
      inputs: [] as N64InputMark[],
      busy: 0,
      rdpBusy: 0,
      stalled: 0,
      started: 0,
      last: { polls: 0, ticks: 0, fullSyncs: 0, highLevelTasks: 0 },
      gap: undefined as string | undefined,
    }
  : undefined;
const epoch = () => performance.timeOrigin + performance.now();
if (measure) {
  (window as unknown as { romStudioMeasure: unknown }).romStudioMeasure = {
    snapshot: () => ({ ...measure, audio: { ...audio.stats, active: audio.active } }),
  };
}
function present(pixels: Uint8Array, width?: number, height?: number): void {
  draw(pixels, width, height);
  if (measure) {
    const at = epoch();
    measure.presented.push(at);
    measure.inputs.push(...pendingMarks.map((mark) => ({ ...mark, presented: at })));
    pendingMarks = [];
  }
}
function draw(pixels: Uint8Array, width?: number, height?: number): void {
  if (width && height && (canvas.width !== width || canvas.height !== height)) {
    canvas.width = width;
    canvas.height = height;
  }
  context!.putImageData(
    new ImageData(
      new Uint8ClampedArray(pixels.buffer as ArrayBuffer, pixels.byteOffset, pixels.byteLength),
      canvas.width,
      canvas.height,
    ),
    0,
    0,
  );
}
function failure(detail: string): void {
  running = false;
  audio.stop();
  pause.disabled = true;
  status.textContent = 'Stopped';
  status.dataset.state = 'gap';
  get('result-title').textContent = 'This path needs more recovery';
  get('result-detail').textContent = detail;
  get('outcome').hidden = false;
  console.error('ROM Studio N64 recovery stop:', detail);
}
function begin(automatic = false): void {
  if (!ready) {
    return;
  }
  started = running = true;
  held.clear();
  get('outcome').hidden = true;
  play.textContent = 'Restart';
  pause.textContent = 'Pause';
  pause.disabled = false;
  status.textContent = 'Playing';
  status.dataset.state = 'playing';
  if (!automatic || audio.active || measure) {
    startSound();
  }
  post({ type: 'play' });
  if (!automatic) {
    activeCanvas().focus();
  }
}
let acceptedKeys = new Set<string>(n64AcceptedKeys);
function setKeyHighlight(code: string, active: boolean): void {
  for (const el of Array.from(document.querySelectorAll<HTMLElement>(`[data-code="${code}"]`))) {
    el.classList.toggle('active', active);
  }
  for (const btn of Array.from(
    document.querySelectorAll<HTMLElement>(`#title-actions [data-keycode="${code}"]`),
  )) {
    btn.classList.toggle('active', active);
  }
}
function clearKeyHighlights(): void {
  for (const el of Array.from(
    document.querySelectorAll<HTMLElement>('.active[data-code], .active[data-keycode]'),
  )) {
    el.classList.remove('active');
  }
}
function key(code: string, down: boolean, repeat = false): boolean {
  if (!running || !acceptedKeys.has(code)) {
    return false;
  }
  setKeyHighlight(code, down);
  if (!repeat) {
    if (down && !audio.active) {
      startSound();
    }
    if (down) {
      held.add(code);
    } else {
      held.delete(code);
    }
    input();
  }
  return true;
}
function input(): void {
  const keys = new Set(held),
    pad = navigator.getGamepads?.().find((p) => p?.connected);
  let stickX = 0,
    stickY = 0;
  if (pad) {
    const sampled = sampleN64Gamepad(pad);
    stickX = sampled.stickX;
    stickY = sampled.stickY;
    for (const code of sampled.pressed) {
      keys.add(code);
    }
  }
  post({
    type: 'input',
    input: { pressed: [...keys], stickX, stickY },
    ...(keyMark !== undefined ? { mark: keyMark } : {}),
  });
  keyMark = undefined;
}
play.addEventListener('click', () => {
  audio.stop();
  if (!started) {
    begin();
  } else {
    ready = false;
    running = false;
    restart = true;
    status.textContent = 'Restarting…';
    post({ type: 'reset' });
  }
});
function suspend(): void {
  running = false;
  held.clear();
  audio.stop();
  post({ type: 'pause' });
  pause.textContent = 'Resume';
  status.textContent = 'Paused';
}
pause.addEventListener('click', () => {
  if (deskActive) {
    return;
  }
  if (running) {
    suspend();
  } else {
    begin();
  }
});
get('sound').addEventListener('click', () => {
  sound = !audio.active || !sound;
  audio.stop();
  get('sound').textContent = sound ? 'Sound on' : 'Sound off';
  get('sound').setAttribute('aria-pressed', String(sound));
  if (sound && running) {
    startSound();
  }
});
document.addEventListener('pointerdown', (event) => {
  if (!audio.active && !(event.target instanceof Element && event.target.closest('#sound'))) {
    startSound();
  }
});
document.getElementById('display-filter')?.addEventListener('click', () => {
  applyDisplayFilter(!smoothDisplay);
  activeCanvas().focus();
});
document.getElementById('gpu-toggle')?.addEventListener('click', () => {
  if (!gpuRenderer) {
    return;
  }
  gpuSettings.renderer = gpuSettings.renderer === 'gpu' ? 'software' : 'gpu';
  applyGpuSettings();
  activeCanvas().focus();
});
document.getElementById('gpu-aspect')?.addEventListener('click', () => {
  if (!gpuRenderer) {
    return;
  }
  gpuSettings.widescreen = !gpuSettings.widescreen;
  applyGpuSettings();
  activeCanvas().focus();
});
document.getElementById('gpu-scale')?.addEventListener('click', () => {
  if (!gpuRenderer) {
    return;
  }
  const order: (1 | 2 | 3 | 4)[] = [1, 2, 3, 4];
  const next = order[(order.indexOf(gpuSettings.scale) + 1) % order.length]!;
  gpuSettings.scale = next;
  applyGpuSettings();
  activeCanvas().focus();
});
document.getElementById('gpu-filter')?.addEventListener('click', () => {
  if (!gpuRenderer) {
    return;
  }
  const order: GpuTextureFilter[] = ['n64-3pt', 'smooth', 'crisp'];
  gpuSettings.filter = order[(order.indexOf(gpuSettings.filter) + 1) % order.length]!;
  applyGpuSettings();
  activeCanvas().focus();
});
document.getElementById('clear-save')?.addEventListener('click', () => {
  if (!saveKey || !ready) {
    return;
  }
  void deleteSave(saveKey);
  const button = document.getElementById('clear-save');
  if (button) {
    button.hidden = true;
  }
  audio.stop();
  ready = false;
  running = false;
  restart = true;
  status.textContent = 'Clearing save…';
  post({ type: 'clear-save' });
});
get('fullscreen').addEventListener('click', () => void get('game').requestFullscreen());
for (const type of ['keydown', 'keyup'] as const) {
  document.addEventListener(type, (event) => {
    if (
      (type === 'keydown' && isShortcutEvent(event)) ||
      (event.target instanceof Element && event.target.closest('input,textarea,select'))
    ) {
      return;
    }
    if (measure && type === 'keydown' && !event.repeat) {
      keyMark = performance.timeOrigin + event.timeStamp;
    }
    if (key(browserKey(event), type === 'keydown', event.repeat)) {
      event.preventDefault();
    }
  });
}
window.addEventListener('message', (event) => {
  const data = event.data as {
    type?: string;
    code?: string;
    key?: string;
    down?: boolean;
    repeat?: boolean;
  };
  if (
    event.source === window.parent &&
    event.origin === location.origin &&
    data?.type === 'rom-studio-key' &&
    typeof data.code === 'string' &&
    typeof data.key === 'string' &&
    typeof data.down === 'boolean'
  ) {
    key(browserKey({ code: data.code, key: data.key }), data.down, data.repeat);
  }
});
window.addEventListener('blur', () => {
  held.clear();
  clearKeyHighlights();
  if (running) {
    input();
  }
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden && running) {
    suspend();
  }
});
window.addEventListener('pagehide', () => {
  audio.stop();
  gpuRenderer?.dispose();
  worker?.terminate();
});
function animate(): void {
  if (running) {
    input();
  }
  if (pendingPixels) {
    present(pendingPixels.pixels, pendingPixels.width, pendingPixels.height);
    pendingPixels = undefined;
  }
  presentDue();
  requestAnimationFrame(animate);
}

async function start(): Promise<void> {
  const base = new URL('../../../', import.meta.url);
  const response = await fetch(new URL('manifest.json', base));
  if (!response.ok) {
    throw new Error('Could not load the game manifest.');
  }
  const manifest = (await response.json()) as { titleId: string; shell: { titleModule: string } };
  if (!/^\.\.\/games\/n64\/[a-z0-9-]+\/web\/title\.js$/.test(manifest.shell.titleModule)) {
    throw new Error('Invalid N64 title module.');
  }
  const path = new URL(manifest.shell.titleModule, new URL('web/', base)).href;
  title = ((await import(path)) as { title: N64WebTitle }).title;
  if (title.id !== manifest.titleId) {
    throw new Error('N64 title does not match the package.');
  }
  acceptedKeys = new Set([...n64AcceptedKeys, ...title.actions.map((a) => a.code)]);
  document.body.dataset.gameKeys = [...acceptedKeys].join(',');
  canvas.width = 320;
  canvas.height = 240;
  try {
    const saved = localStorage.getItem('romstudio-display-n64');
    applyDisplayFilter(saved !== 'sharp', false);
  } catch {
    applyDisplayFilter(true, false);
  }
  canvas.setAttribute('aria-label', title.title + ' game screen');
  get('game').setAttribute('aria-label', title.title + ' game');
  const touchA = document.querySelector<HTMLElement>('[data-key="KeyZ"]');
  if (touchA) {
    touchA.textContent = 'A';
    touchA.setAttribute('aria-label', 'A button');
  }
  document.title = title.title + ' · ROM Studio';
  for (const [id, text] of [
    ['game-title', title.title],
    ['eyebrow', title.eyebrow],
    ['system-name', 'NINTENDO 64'],
    ['edition', 'ORIGINAL ROM STUDY'],
    ['goal', 'EXPLORE THE ORIGINAL'],
    ['heading', title.title],
    ['description', title.description],
    ['sound-note', 'Press a game key or Enable sound for audio.'],
    ['hardware-note', 'N64 rendering and timing remain approximate.'],
  ]) {
    get(id!).textContent = text!;
  }
  get('scoreboard').hidden = true;
  get('example').hidden = true;
  get('speed').parentElement!.hidden = true;
  get('example-about').textContent =
    'Original title-to-opening execution passes static replay. Broader play remains under validation.';
  for (const action of title.actions) {
    const button = document.createElement('button');
    button.dataset.keycode = action.code;
    if (action.hint) {
      const kbd = document.createElement('kbd');
      kbd.textContent = action.hint;
      button.append(kbd);
    }
    button.append(document.createTextNode(action.label));
    button.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      button.setPointerCapture(event.pointerId);
      key(action.code, true);
    });
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      button.addEventListener(event, () => key(action.code, false));
    }
    get('title-actions').append(button);
  }
  const keyLegend = document.getElementById('key-legend');
  if (keyLegend) {
    keyLegend.replaceChildren();
    for (const row of title.keyLegend ?? n64StandardLegend) {
      const line = document.createElement('div');
      line.className = 'key-row';
      const caps = document.createElement('span');
      caps.className = 'key-caps';
      row.keys.forEach((label, index) => {
        const kbd = document.createElement('kbd');
        kbd.textContent = label;
        const code = row.codes[index] ?? row.codes[0];
        if (code) {
          kbd.dataset.code = code;
        }
        caps.append(kbd);
      });
      const text = document.createElement('span');
      text.className = 'key-label';
      text.textContent = row.label;
      line.append(caps, text);
      keyLegend.append(line);
    }
  }
  for (const help of title.help) {
    const p = document.createElement('p');
    p.textContent = help;
    get('help-lines').append(p);
  }
  for (const button of Array.from(document.querySelectorAll<HTMLElement>('[data-key]'))) {
    button.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      button.setPointerCapture(event.pointerId);
      key(button.dataset.key!, true);
    });
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      button.addEventListener(event, () => key(button.dataset.key!, false));
    }
  }
  const link = document.createElement('a');
  link.href = new URL('learn/README.md', base).href;
  link.textContent = 'About this recovery';
  get('learn-links').append(link);
  status.textContent = 'Loading translated N64 code…';
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.onerror = (event) => failure(event.message);
  worker.onmessage = (event: MessageEvent<N64WorkerReply>) => {
    const message = event.data;
    if (message.type === 'error') {
      failure(message.detail);
      return;
    }
    if (message.type === 'desk') {
      if (message.pixels) {
        draw(message.pixels);
      }
      const pending = deskPending.get(message.id);
      deskPending.delete(message.id);
      if (message.error) {
        pending?.reject(new Error(message.error));
      } else {
        pending?.resolve(message.value);
      }
      return;
    }
    if (message.type === 'save') {
      if (saveKey) {
        void writeSave(saveKey, message.bytes);
        const button = document.getElementById('clear-save');
        if (button) {
          button.hidden = false;
        }
      }
      return;
    }
    if (message.type === 'ready') {
      const first = !ready && !started;
      ready = true;
      rdramRegion.size = message.ramBytes;
      draw(message.pixels, message.width, message.height);
      gpuRenderer?.init(message.ramBytes, message.width, message.height);
      syncGpuUi();
      play.disabled = false;
      const automatic = !restart;
      restart = false;
      // A direct Desk link stays paused at the launch checkpoint; a Desk
      // restart stays paused too.
      if (!deskActive && !(first && desk.wanted)) {
        begin(automatic);
      }
      if (first) {
        desk.ready();
      }
    } else {
      const marks = message.timing?.marks ?? [];
      if (message.gpuFrame && gpuRenderer && isGpuActive()) {
        const presented = gpuRenderer.render(message.gpuFrame);
        if (presented) {
          measure?.arrived.push(epoch());
          if (measure) {
            const at = epoch();
            measure.presented.push(at);
            measure.inputs.push(...marks.map((mark) => ({ ...mark, presented: at })));
          }
        }
      } else if (message.pixels) {
        measure?.arrived.push(epoch());
        if (presentImmediately) {
          pendingMarks.push(...marks);
          present(message.pixels, message.width, message.height);
        } else if (presentNewest || message.frameTicks === undefined) {
          pendingMarks.push(...marks);
          pendingPixels = {
            pixels: message.pixels,
            ...(message.width !== undefined ? { width: message.width } : {}),
            ...(message.height !== undefined ? { height: message.height } : {}),
          };
        } else {
          arrive(message.pixels, message.frameTicks, marks, message.width, message.height);
        }
      } else {
        pendingMarks.push(...marks);
      }
      if (measure && message.timing) {
        measure.produced.push(...message.timing.produced);
        measure.drawn.push(...message.timing.drawn);
        measure.busy += message.timing.busy;
        measure.rdpBusy += message.timing.rdpBusy;
        measure.stalled += message.timing.stalled;
        measure.started ||= epoch();
        measure.last = {
          polls: message.polls,
          ticks: message.ticks,
          fullSyncs: message.fullSyncs,
          highLevelTasks: message.highLevelTasks,
        };
        if (message.gap) {
          measure.gap = message.gap.detail;
        }
      }
      if (sound && running) {
        audio.queue(message.audio, 2);
      }
      if (message.gap) {
        failure(
          `${message.gap.detail} (${message.gap.kind}, CPU $${message.gap.pc.toString(16).toUpperCase()})`,
        );
      } else if (running) {
        const modeTag = isGpuActive()
          ? ` · GPU ${gpuSettings.scale}× ${gpuSettings.widescreen ? '16:9' : '4:3'}`
          : '';
        status.textContent = message.fps
          ? `Playing · ${message.fps.toFixed(1)} fps${modeTag}`
          : 'Playing…';
      }
      canvas.dataset.inputPolls = String(message.polls);
      canvas.dataset.fullSyncs = String(message.fullSyncs);
      canvas.dataset.ticks = String(message.ticks);
      canvas.dataset.rspSpanInstructions = String(message.rspSpanInstructions);
      canvas.dataset.highLevelTasks = String(message.highLevelTasks);
    }
  };
  const tier: N64ExecutionTier =
    new URLSearchParams(location.search).get('tier') === 'reference' ? 'reference' : 'play';
  canvas.dataset.tier = tier;
  // Load persisted GPU settings with URL query overrides (?renderer, ?widescreen, ?scale, ?filter).
  try {
    const raw = localStorage.getItem('romstudio-n64-gpu');
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<GpuDisplaySettings>;
      if (parsed.renderer === 'gpu' || parsed.renderer === 'software') {
        gpuSettings.renderer = parsed.renderer;
      }
      if (parsed.scale === 1 || parsed.scale === 2 || parsed.scale === 3 || parsed.scale === 4) {
        gpuSettings.scale = parsed.scale;
      }
      if (typeof parsed.widescreen === 'boolean') {
        gpuSettings.widescreen = parsed.widescreen;
      }
      if (parsed.filter === 'n64-3pt' || parsed.filter === 'smooth' || parsed.filter === 'crisp') {
        gpuSettings.filter = parsed.filter;
      }
    }
  } catch {
    // Ignore storage errors.
  }
  const rendererParam = search.get('renderer');
  if (rendererParam === 'software' || rendererParam === 'gpu') {
    gpuSettings.renderer = rendererParam;
  }
  const widescreenParam = search.get('widescreen');
  if (widescreenParam === '0' || widescreenParam === 'false') {
    gpuSettings.widescreen = false;
  } else if (widescreenParam === '1' || widescreenParam === 'true') {
    gpuSettings.widescreen = true;
  }
  const scaleParam = Number(search.get('scale'));
  if (scaleParam === 1 || scaleParam === 2 || scaleParam === 3 || scaleParam === 4) {
    gpuSettings.scale = scaleParam;
  }
  const filterParam = search.get('filter');
  if (filterParam === 'n64-3pt' || filterParam === 'smooth' || filterParam === 'crisp') {
    gpuSettings.filter = filterParam;
  }
  // ?rdp=N explicitly requests CPU band-workers for software measurement runs.
  const rdpWorkers = Number(search.get('rdp'));
  if (tier === 'reference' || (rdpWorkers >= 1 && rdpWorkers <= 8)) {
    gpuSettings.renderer = 'software';
  }
  if (tier === 'play' && gpuCanvas) {
    try {
      gpuRenderer = new N64GpuRenderer(gpuCanvas, gpuSettings);
      gpuCanvas.setAttribute('aria-label', title.title + ' game screen (HD GPU)');
    } catch {
      gpuRenderer = undefined;
      gpuSettings.renderer = 'software';
    }
  }
  syncGpuUi();
  saveKey = `n64/${manifest.titleId}/eeprom`;
  const persistedSave = !measure && tier === 'play' ? await loadSave(saveKey) : undefined;
  const clearSaveButton = document.getElementById('clear-save');
  if (clearSaveButton) {
    clearSaveButton.hidden = !persistedSave;
  }
  post({
    type: 'load',
    base: base.href,
    tier,
    gpu: Boolean(gpuRenderer && gpuSettings.renderer === 'gpu'),
    widescreen: gpuSettings.widescreen,
    ...(persistedSave ? { save: persistedSave } : {}),
    ...(rdpWorkers >= 1 && rdpWorkers <= 8 ? { rdpWorkers: Math.floor(rdpWorkers) } : {}),
  });
  if (measure) {
    const route = (window as unknown as { romStudioRoute?: unknown }).romStudioRoute;
    post({ type: 'measure', ...(Array.isArray(route) ? { route } : {}) });
  }
}
requestAnimationFrame(animate);
void start().catch((error) => failure((error as Error).message));
