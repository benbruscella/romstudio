import { N64Player } from '../player.js';
import type { Vr4300Block } from '../system.js';
import type { N64Launch } from '../checkpoint.js';
import type { Vr4300Machine, Vr4300Program } from '../../../runtime/vr4300.js';
import type { RspMachine, RspProgram } from '../../../runtime/rsp.js';
import { clearN64Trace, compactN64Checkpoint, type N64Checkpoint } from '../checkpoint.js';
import { describeTick, n64DeskInspectPixel, n64DeskRead, n64DeskState } from './desk.js';
import type { DeskCheckpoint } from '../../../web/desk/types.js';
import type { N64RouteEvent } from '../input.js';
import type { GpuFrame } from '../gpu-stream.js';
import type { Fast3dGpuOptions } from '../fast3d.js';
import { n64Pacing } from './protocol.js';
import type {
  N64DeskRequest,
  N64ExecutionTier,
  N64FrameTiming,
  N64InputMark,
  N64RdpReply,
  N64RdpRequest,
  N64WorkerRequest,
  N64WorkerReply,
} from './protocol.js';

const port = globalThis as unknown as {
  onmessage: (event: MessageEvent<N64WorkerRequest>) => void;
  postMessage(message: N64WorkerReply, transfer?: Transferable[]): void;
};
let player: N64Player | undefined,
  running = false,
  scheduled = false;
let assets:
  | {
      launch: N64Launch;
      rom: Uint8Array;
      ram: Uint8Array;
      signal: Uint8Array;
      cpu: (s: Vr4300Machine) => void;
      rsp: (s: RspMachine) => void;
      linear: RspProgram['prepareLinear'];
      local: RspProgram['runLocal'];
      idleAddresses: Vr4300Program['idleAddresses'];
      tier: N64ExecutionTier;
      blocks: ReadonlyMap<number, Vr4300Block> | undefined;
    }
  | undefined;
let previousFrame = 0,
  fps = 0;
let savedEeprom: Uint8Array | undefined, saveTimer: ReturnType<typeof setTimeout> | undefined;
// Measurement (issue #11): timing events since the last update, and the route
// to replay from the launch checkpoint (applied again on reset).
let measuring = false,
  route: N64RouteEvent[] | undefined;
let timing: N64FrameTiming = {
  produced: [],
  drawn: [],
  busy: 0,
  rdpBusy: 0,
  stalled: 0,
  marks: [],
};
// Measured key presses not yet sampled by a controller poll, with the poll
// count when they arrived.
let waiting: { mark: N64InputMark; polls: number }[] = [];
let stalledSince = 0;
const stamp = () => performance.timeOrigin + performance.now();
// ROM Desk: the active tier, and whether Desk holds the machine.
let tier: N64ExecutionTier = 'reference',
  desk = false,
  deskInterrupted = false;
const maxDeskCheckpoints = 8;
let nextDeskCheckpointId = 1;
const deskHistory: (DeskCheckpoint & {
  state: N64Checkpoint;
  ram: Uint8Array;
  signal: Uint8Array;
})[] = [];
function recordDeskCheckpoint(label: string): void {
  if (!player) {
    return;
  }
  const s = player.system;
  const frame = s.memory.display.fullSyncs;
  const pc = s.cpu.pc >>> 0;
  const last = deskHistory[deskHistory.length - 1];
  if (last && last.frame === frame && last.pc === pc) {
    return;
  }
  deskHistory.push({
    id: nextDeskCheckpointId++,
    frame,
    pc,
    label,
    state: compactN64Checkpoint(s),
    ram: s.memory.ram.bytes.slice(),
    signal: s.memory.signal.memory.slice(),
  });
  if (deskHistory.length > maxDeskCheckpoints) {
    deskHistory.shift();
  }
}
// Play tier: either WebGL2 GPU geometry streaming to the page thread (`useGpu`),
// or parallel software RDP band workers.
let useGpu = false;
const gpuOptions: Fast3dGpuOptions = { widescreen: false };
let rdp: Worker[] = [],
  rdpWorkers = 0,
  generation = 0,
  inFlight = 0;
const maxInFlight = 2;
interface PendingDraw {
  remaining: number;
  /** Guest ticks when the task was produced: the picture's place in time. */
  ticks: number;
  busy: number;
  pixels?: Uint8Array;
  width?: number;
  marks?: N64InputMark[];
}
// Tasks sent and not yet finished, oldest first; replies counted per worker
// since the generation began, and tasks finished since then.
let pending: PendingDraw[] = [],
  replies: number[] = [],
  finishedTasks = 0;
/** Forget tasks queued for the previous generation. */
function clearDrawing(): void {
  inFlight = 0;
  pending = [];
  replies = rdp.map(() => 0);
  finishedTasks = 0;
}
/** Band workers: leave the machine worker and the page a core each. */
function defaultRdpWorkers(): number {
  const cores = navigator.hardwareConcurrency || 4;
  return Math.max(1, Math.min(4, cores - 3));
}
// Yield between bounded chunks without the accumulating delay of nested
// timers. Input and pause remain worker messages; guest clocks are unchanged.
const work = new MessageChannel();
work.port1.onmessage = () => pump();

function send(message: N64WorkerReply): void {
  const transfer: Transferable[] = [];
  if ('pixels' in message && message.pixels) {
    transfer.push(message.pixels.buffer as ArrayBuffer);
  }
  if ('gpuFrame' in message && message.gpuFrame) {
    transfer.push(
      message.gpuFrame.commands.buffer as ArrayBuffer,
      message.gpuFrame.vertices.buffer as ArrayBuffer,
      message.gpuFrame.bytes.buffer as ArrayBuffer,
    );
  }
  if ('audio' in message) {
    transfer.push(message.audio.buffer as ArrayBuffer);
  }
  if (message.type === 'save') {
    transfer.push(message.bytes.buffer as ArrayBuffer);
  }
  port.postMessage(message, transfer);
}
function scheduleSave(eeprom: Uint8Array): void {
  if (measuring || desk) {
    return;
  }
  savedEeprom = eeprom.slice();
  if (saveTimer !== undefined) {
    clearTimeout(saveTimer);
  }
  saveTimer = setTimeout(() => {
    saveTimer = undefined;
    if (savedEeprom) {
      send({ type: 'save', bytes: savedEeprom.slice() });
    }
  }, 400);
}
function reset(): void {
  if (!assets) {
    throw new Error('N64 assets have not loaded.');
  }
  running = false;
  previousFrame = 0;
  fps = 0;
  player = new N64Player(
    assets.launch,
    assets.rom,
    assets.ram,
    assets.signal,
    assets.cpu,
    assets.rsp,
    assets.linear,
    assets.idleAddresses,
    assets.local,
  );
  if (route) {
    player.controls.setRoute(route);
  }
  const serial = player.system.memory.serial;
  if (!measuring && !desk && savedEeprom && savedEeprom.length === serial.eeprom.length) {
    serial.eeprom.set(savedEeprom);
  }
  if (serial.eeprom.length > 0) {
    serial.onEepromWrite = (bytes) => scheduleSave(bytes);
  }
  generation++;
  clearDrawing();
  deskHistory.length = 0;
  tier = 'reference';
  if (assets.tier === 'play' && !desk) {
    enterPlayTier();
  }
  send({
    type: 'ready',
    pixels: player.pixels(),
    ramBytes: player.system.memory.ram.bytes.length,
    eepromBytes: serial.eeprom.length,
    width: player.system.memory.display.colorImage.width,
    height: assets.launch.height,
  });
}
/** Start (or return to) the play tier from the machine's current state. In GPU
 * mode, geometry streams directly to WebGL2; in software mode, RDP band workers
 * receive a fresh copy of RDRAM and the display state. */
function enterPlayTier(): void {
  if (!player || !assets) {
    return;
  }
  generation++;
  clearDrawing();
  if (assets.blocks) {
    player.enableBlocks(assets.blocks);
  }
  if (useGpu) {
    player.enablePlayTierGpu((gpuFrame) => {
      let marks: N64InputMark[] | undefined;
      if (gpuFrame.fullSync && waiting.length && player) {
        const polls = player.controls.polls,
          at = stamp();
        marks = waiting
          .filter((w) => polls > w.polls)
          .map((w) => ({ ...w.mark, produced: at, drawn: at }));
        waiting = waiting.filter((w) => polls <= w.polls);
      }
      if (marks?.length && measuring) {
        timing.marks.push(...marks);
      }
      if (gpuFrame.fullSync) {
        frameDrawn();
      }
      update(
        undefined,
        gpuFrame.fullSync ? player!.system.ticks : undefined,
        player!.system.memory.display.colorImage.width,
        assets?.launch.height,
        gpuFrame,
      );
    }, gpuOptions);
    tier = 'play';
    return;
  }
  {
    const height = assets.launch.height,
      display = player.system.memory.display.snapshot(),
      bytes = player.system.memory.ram.bytes;
    if (!rdp.length) {
      rdp = Array.from({ length: rdpWorkers || defaultRdpWorkers() }, (_, index) =>
        startRdp(index),
      );
    }
    clearDrawing();
    const rows = Math.ceil(height / rdp.length);
    rdp.forEach((worker, index) => {
      const ram = bytes.slice();
      const request: N64RdpRequest = {
        type: 'init',
        generation,
        ram,
        display,
        height,
        // The last band also owns rows past the picture (taller images).
        band: { top: index * rows, bottom: index === rdp.length - 1 ? 4096 : (index + 1) * rows },
      };
      worker.postMessage(request, [ram.buffer]);
    });
    player.enablePlayTier((frame) => {
      inFlight++;
      // The first finished frame after a poll sampled a measured key press.
      let marks: N64InputMark[] | undefined;
      if (frame.fullSync && waiting.length && player) {
        const polls = player.controls.polls,
          at = stamp();
        marks = waiting.filter((w) => polls > w.polls).map((w) => ({ ...w.mark, produced: at }));
        waiting = waiting.filter((w) => polls <= w.polls);
      }
      pending.push({
        remaining: rdp.length,
        ticks: player!.system.ticks,
        busy: 0,
        ...(marks?.length ? { marks } : {}),
      });
      // Every band but the last gets a copy; the last takes the buffers.
      rdp.forEach((worker, index) => {
        const last = index === rdp.length - 1,
          request: N64RdpRequest = {
            type: 'frame',
            generation,
            frame: last
              ? frame
              : {
                  numbers: frame.numbers.slice(),
                  bytes: frame.bytes.slice(),
                  fullSync: frame.fullSync,
                },
          };
        worker.postMessage(request, last ? [frame.numbers.buffer, frame.bytes.buffer] : []);
      });
    });
  }
  tier = 'play';
}
async function load(base: string, tier: N64ExecutionTier): Promise<void> {
  const url = new URL(base),
    own = new URL(import.meta.url);
  if (url.origin !== own.origin) {
    throw new Error('N64 assets must come from this site.');
  }
  const json = async (path: string) => {
    const r = await fetch(new URL(path, url));
    if (!r.ok) {
      throw new Error(`Could not load ${path}.`);
    }
    return r.json();
  };
  const launch = (await json('checkpoint.json')) as N64Launch;
  const binary = async (path: string) => {
    const r = await fetch(new URL(path, url));
    if (!r.ok) {
      throw new Error(`Could not load ${path}.`);
    }
    return new Uint8Array(await r.arrayBuffer());
  };
  const cpuPath = new URL('game-code/program.js', url).href,
    rspPath = new URL('game-code/rsp-play/program.js', url).href;
  const [rom, ram, signal, cpu, rsp] = await Promise.all([
    binary(launch.assets.cartridge),
    binary(launch.assets.rdram),
    binary(launch.assets.signal),
    import(cpuPath) as Promise<Vr4300Program>,
    import(rspPath) as Promise<RspProgram>,
  ]);
  // Play tier: compiled CPU blocks are optional; older packages omit them.
  const blocks =
    tier === 'play'
      ? await (
          import(new URL('game-code/play-blocks.js', url).href) as Promise<{
            blocks: ReadonlyMap<number, Vr4300Block>;
          }>
        )
          .then((module) => module.blocks)
          .catch(() => undefined)
      : undefined;
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', rom)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  if (digest !== launch.cartridgeSha256) {
    throw new Error('N64 cartridge hash does not match its launch.');
  }
  assets = {
    launch,
    rom,
    ram,
    signal,
    cpu: cpu.step,
    rsp: rsp.step,
    linear: rsp.prepareLinear,
    local: rsp.runLocal,
    idleAddresses: cpu.idleAddresses,
    tier,
    blocks,
  };
  reset();
}
function startRdp(index: number): Worker {
  const worker = new Worker(new URL('./rdp-worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data }: MessageEvent<N64RdpReply>) => {
    if (data.generation !== generation || !player) {
      return;
    }
    if (data.type === 'error') {
      running = false;
      send({ type: 'error', detail: data.detail });
      return;
    }
    // A worker answers its tasks in order: this reply is for its next one.
    const task = pending[replies[index]!++ - finishedTasks];
    if (!task) {
      return;
    }
    task.remaining--;
    // Bands draw at once, so the slowest band is the task's drawing time.
    task.busy = Math.max(task.busy, data.busy);
    if (data.pixels && data.width) {
      task.width = data.width;
      task.pixels ??= new Uint8Array(data.width * (assets?.launch.height ?? 0) * 4);
      task.pixels.set(data.pixels, (data.top ?? 0) * data.width * 4);
    }
    finishDrawn();
  };
  worker.onerror = (event) => {
    running = false;
    send({ type: 'error', detail: event.message });
  };
  return worker;
}
/** Finish, in order, every task whose bands have all replied. */
function finishDrawn(): void {
  while (pending.length && pending[0]!.remaining === 0) {
    const task = pending.shift()!;
    finishedTasks++;
    inFlight--;
    if (measuring) {
      timing.rdpBusy += task.busy;
      if (stalledSince) {
        timing.stalled += performance.now() - stalledSince;
        stalledSince = 0;
      }
    }
    if (task.marks) {
      // Marks ride with the first finished picture at or after their task.
      if (task.pixels) {
        if (measuring) {
          const at = stamp();
          timing.marks.push(...task.marks.map((mark) => ({ ...mark, drawn: at })));
        }
      } else if (pending[0]) {
        (pending[0].marks ??= []).push(...task.marks);
      }
    }
    if (task.pixels) {
      frameDrawn();
      update(task.pixels, task.ticks, task.width, assets?.launch.height);
    }
  }
  schedule();
}
function frameDrawn(): void {
  const now = performance.now();
  if (measuring) {
    timing.drawn.push(performance.timeOrigin + now);
  }
  if (previousFrame) {
    fps = 1000 / (now - previousFrame);
  }
  previousFrame = now;
}
function update(
  pixels?: Uint8Array,
  frameTicks?: number,
  width?: number,
  height?: number,
  gpuFrame?: GpuFrame,
): void {
  if (!player) {
    return;
  }
  send({
    type: 'update',
    ...(pixels ? { pixels } : {}),
    ...(gpuFrame ? { gpuFrame } : {}),
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(frameTicks !== undefined ? { frameTicks } : {}),
    audio: player.takeAudio(),
    polls: player.controls.polls,
    ticks: player.system.ticks,
    fullSyncs: player.system.memory.display.fullSyncs,
    fps,
    rspSpanInstructions:
      player.system.executionStats.rspSpanInstructions +
      player.system.executionStats.rspRunInstructions,
    highLevelTasks: player.system.executionStats.highLevelTasks,
    ...(player.gap ? { gap: player.gap } : {}),
    ...(measuring ? { timing } : {}),
  });
  if (measuring) {
    timing = { produced: [], drawn: [], busy: 0, rdpBusy: 0, stalled: 0, marks: [] };
  }
}
// Real-time pacing: the functional machine clock is 93.75 MHz (one CPU
// instruction per tick, as in video.ts and audio.ts). Once the host can run
// faster than the console, the guest must not run ahead of wall time. After a
// stall (hidden tab, pause, slow host) pacing restarts rather than sprinting.
// Level loads bank up to `loadLeadMilliseconds` ahead (see n64Pacing); the
// audio queue holds what is produced early, and the page shows the next
// picture on its guest schedule.
const clockTicksPerMillisecond = 93750,
  {
    leadMilliseconds: maximumLeadMilliseconds,
    loadAfterMilliseconds,
    loadLeadMilliseconds,
    maximumLagMilliseconds,
  } = n64Pacing;
let lastFrameTicks = 0;
let paceStart = 0,
  paceTicks = 0,
  paceTimer: ReturnType<typeof setTimeout> | undefined;
function restartPacing(): void {
  paceStart = performance.now();
  paceTicks = player?.system.ticks ?? 0;
  lastFrameTicks = paceTicks;
}
/** Milliseconds to wait before running more guest time; 0 to run now. */
function paceDelay(): number {
  if (!player) {
    return 0;
  }
  const now = performance.now(),
    lead = (player.system.ticks - paceTicks) / clockTicksPerMillisecond - (now - paceStart);
  if (lead < -maximumLagMilliseconds) {
    restartPacing();
    return 0;
  }
  const loading =
      (player.system.ticks - lastFrameTicks) / clockTicksPerMillisecond > loadAfterMilliseconds,
    allowed = loading ? loadLeadMilliseconds : maximumLeadMilliseconds;
  return lead > allowed ? lead - allowed : 0;
}
function schedule(): void {
  if (scheduled || !running) {
    return;
  }
  scheduled = true;
  work.port2.postMessage(null);
}
function pump(): void {
  scheduled = false;
  if (!running || !player) {
    return;
  }
  const streaming = tier === 'play';
  if (streaming && !useGpu && inFlight >= maxInFlight) {
    stalledSince ||= performance.now();
    // The RDP worker's next reply schedules more machine time.
    return;
  }
  const delay = paceDelay();
  if (delay > 0) {
    if (paceTimer === undefined) {
      paceTimer = setTimeout(() => {
        paceTimer = undefined;
        schedule();
      }, delay);
    }
    return;
  }
  try {
    const began = measuring ? performance.now() : 0;
    const result = player.advance();
    if (result.frame) {
      lastFrameTicks = player.system.ticks;
    }
    if (measuring) {
      timing.busy += performance.now() - began;
      if (result.frame) {
        timing.produced.push({
          at: stamp(),
          ticks: player.system.ticks,
          polls: player.controls.polls,
        });
      }
    }
    let pixels: Uint8Array | undefined, width: number | undefined, height: number | undefined;
    if (result.frame && !streaming) {
      pixels = player.pixels();
      width = player.system.memory.display.colorImage.width;
      height = assets?.launch.height;
      frameDrawn();
    }
    update(pixels, undefined, width, height);
    if (player.gap) {
      running = false;
    }
    schedule();
  } catch (error) {
    running = false;
    send({ type: 'error', detail: (error as Error).message });
  }
}
port.onmessage = (event) => {
  const message = event.data;
  try {
    if (message.type === 'load') {
      rdpWorkers = message.rdpWorkers ?? 0;
      useGpu = Boolean(message.gpu);
      gpuOptions.widescreen = Boolean(message.widescreen);
      savedEeprom = message.save ? message.save.slice() : undefined;
      void load(message.base, message.tier).catch((error) =>
        send({ type: 'error', detail: (error as Error).message }),
      );
    } else if (message.type === 'gpu-config') {
      const nextGpu = message.renderer === 'gpu';
      gpuOptions.widescreen = message.widescreen;
      if (nextGpu !== useGpu) {
        useGpu = nextGpu;
        if (tier === 'play' && player && assets && !desk) {
          enterPlayTier();
        }
      }
    } else if (message.type === 'reset') {
      reset();
    } else if (message.type === 'clear-save') {
      if (saveTimer !== undefined) {
        clearTimeout(saveTimer);
        saveTimer = undefined;
      }
      savedEeprom = undefined;
      reset();
    } else if (message.type === 'input') {
      if (measuring && message.mark !== undefined && player) {
        waiting.push({
          mark: { pressed: message.mark, received: stamp() },
          polls: player.controls.polls,
        });
      }
      player?.controls.update(message.input);
    } else if (message.type === 'measure') {
      measuring = true;
      route = message.route;
      if (route) {
        player?.controls.setRoute(route);
      }
    } else if (message.type === 'audio') {
      player?.enableAudio(message.sampleRate);
    } else if (message.type === 'pause') {
      running = false;
      player?.controls.clear();
    } else if (message.type === 'desk') {
      void deskRequest(message.request).then(
        (value) => send({ type: 'desk', id: message.id, ...value }),
        (error: unknown) =>
          send({
            type: 'desk',
            id: message.id,
            error: error instanceof Error ? error.message : String(error),
          }),
      );
    } else if (message.type === 'play' && player && !desk) {
      running = true;
      previousFrame = 0;
      restartPacing();
      schedule();
    }
  } catch (error) {
    send({ type: 'error', detail: (error as Error).message });
  }
};

const tierLabel = () =>
  tier === 'play' ? 'play' : 'reference (original CPU and RSP instructions, tick by tick)';
const hex8 = (value: number) => (value >>> 0).toString(16).toUpperCase().padStart(8, '0');

/** Run reference-tier ticks until `done()` is true after a tick, a
 * breakpoint is reached before a tick (never before the first), a gap, or
 * the tick limit. */
function runTicks(
  done: (retired: ReturnType<N64Player['tick']>, before: { cpu: number; rsp: number }) => boolean,
  breakpoints?: ReadonlySet<number>,
  limit = 40000000,
): { result: 'done' | 'breakpoint' | 'gap' | 'limit'; ticks: number } {
  const s = player!.system;
  let ticks = 0,
    result: 'done' | 'breakpoint' | 'gap' | 'limit' = 'limit';
  while (ticks < limit) {
    if (player!.gap) {
      result = 'gap';
      break;
    }
    if (ticks && breakpoints?.has(s.cpu.pc >>> 0)) {
      result = 'breakpoint';
      break;
    }
    const pcs = { cpu: s.cpu.pc >>> 0, rsp: s.memory.signal.pc & 0xffc };
    const retired = player!.tick();
    ticks++;
    if ((ticks & 0xffff) === 0) {
      clearN64Trace(s);
    }
    if (done(retired, pcs)) {
      result = player!.gap ? 'gap' : 'done';
      break;
    }
  }
  clearN64Trace(s);
  return { result, ticks };
}

async function deskRequest(
  request: N64DeskRequest,
): Promise<{ value?: unknown; pixels?: Uint8Array }> {
  if (!player || !assets) {
    throw new Error('The game has not loaded.');
  }
  const p = player,
    s = p.system;
  const state = (last?: string) => n64DeskState(p, tierLabel(), last);
  switch (request.op) {
    case 'interrupt':
      deskInterrupted = true;
      return {};
    case 'open': {
      running = false;
      desk = true;
      p.controls.clear();
      let last = 'Paused at the reference tier.';
      if (tier === 'play' && s.ticks === assets.launch.state.ticks) {
        // Nothing has run since the launch checkpoint, itself a boundary.
        generation++;
        clearDrawing();
        p.enterReferenceTier();
        tier = 'reference';
        last = 'Paused at the launch checkpoint on the reference tier.';
      } else if (tier === 'play') {
        // Finish this frame on the play tier, then hand over at its FullSync.
        // Drawings still queued for the RDP worker are discarded.
        const sync = s.memory.display.fullSyncs;
        for (let chunk = 0; chunk < 400 && s.memory.display.fullSyncs === sync && !p.gap; chunk++) {
          p.advance(50);
        }
        generation++;
        clearDrawing();
        p.enterReferenceTier();
        tier = 'reference';
        last =
          'Switched from the play tier to the reference tier at a frame boundary; the next frame redraws the picture.';
      }
      recordDeskCheckpoint('Opened Desk');
      return { value: state(last), pixels: p.pixels() };
    }
    case 'close':
      desk = false;
      deskInterrupted = true;
      if (assets.tier === 'play' && tier !== 'play') {
        enterPlayTier();
      }
      running = !p.gap;
      previousFrame = 0;
      restartPacing();
      schedule();
      return {};
    case 'state':
      return { value: state() };
    case 'read':
      return { value: n64DeskRead(p, request.space, request.address, request.length) };
    case 'restart':
      reset();
      recordDeskCheckpoint('Restarted');
      return {
        value: n64DeskState(player, tierLabel(), 'Restarted from the launch checkpoint, paused.'),
        pixels: player.pixels(),
      };
    case 'checkpoints':
      return {
        value: deskHistory.map(({ id, frame, pc, label }) => ({ id, frame, pc, label })),
      };
    case 'rewind': {
      const index = deskHistory.findIndex((item) => item.id === request.id);
      if (index < 0) {
        throw new Error('Checkpoint not found.');
      }
      const chosen = deskHistory[index]!;
      s.memory.ram.bytes.set(chosen.ram);
      s.memory.signal.memory.set(chosen.signal);
      s.restore(chosen.state);
      p.gap = undefined;
      deskHistory.splice(index + 1);
      return {
        value: state(`Rewound to FullSync ${chosen.frame} ($${hex8(chosen.pc)}).`),
        pixels: p.pixels(),
      };
    }
    case 'inspectPixel':
      return { value: n64DeskInspectPixel(p, request.x, request.y) };
    case 'step': {
      const before = { cpu: s.cpu.pc >>> 0, rsp: s.memory.signal.pc & 0xffc };
      if (request.kind === 'frame') {
        recordDeskCheckpoint(`FullSync ${s.memory.display.fullSyncs}`);
        const sync = s.memory.display.fullSyncs;
        const { result, ticks } = runTicks(() => s.memory.display.fullSyncs !== sync);
        recordDeskCheckpoint(`FullSync ${s.memory.display.fullSyncs}`);
        return {
          value: state(
            result === 'gap'
              ? 'Stopped at a recovery gap.'
              : `Ran ${ticks.toLocaleString()} ticks to FullSync ${s.memory.display.fullSyncs}.`,
          ),
          pixels: p.pixels(),
        };
      }
      // Step CPU: usually one tick (a pending RSP-only tick may come first).
      // Step RSP: ticks until the RSP retires an instruction, running the
      // CPU until it starts the next task when the RSP is halted.
      const want = request.kind === 'rsp' ? 'rsp' : 'cpu';
      const halted = (s.memory.signal.status & 1) !== 0;
      let final = before,
        flags = { cpu: false, rsp: false, interrupt: false, exception: false };
      const { result, ticks } = runTicks(
        (retired, pcs) => {
          final = pcs;
          flags = retired;
          return retired[want];
        },
        undefined,
        100000000,
      );
      const prefix =
        ticks > 1
          ? `Ran ${ticks.toLocaleString()} ticks${want === 'rsp' && halted ? ' until the CPU started an RSP task' : ''}; on the last, `
          : '';
      return {
        value: state(
          result === 'gap'
            ? 'Stopped at a recovery gap.'
            : result === 'limit'
              ? `Ran ${ticks.toLocaleString()} ticks without the ${want.toUpperCase()} retiring an instruction.`
              : prefix + describeTick(final, flags),
        ),
        pixels: p.pixels(),
      };
    }
    case 'run': {
      const breakpoints = new Set(request.breakpoints.map((address) => address >>> 0));
      recordDeskCheckpoint(`Before run (F${s.memory.display.fullSyncs})`);
      deskInterrupted = false;
      let reason: 'breakpoint' | 'frames' | 'gap' = 'frames';
      for (let frame = 0; frame < request.frames; frame++) {
        const sync = s.memory.display.fullSyncs;
        const { result } = runTicks(() => s.memory.display.fullSyncs !== sync, breakpoints);
        send({
          type: 'update',
          pixels: p.pixels(),
          audio: new Float32Array(),
          polls: p.controls.polls,
          ticks: s.ticks,
          fullSyncs: s.memory.display.fullSyncs,
          fps: 0,
          rspSpanInstructions: 0,
          highLevelTasks: s.executionStats.highLevelTasks,
          ...(p.gap ? { gap: p.gap } : {}),
        });
        if (frame > 0 && frame % 5 === 0) {
          recordDeskCheckpoint(`FullSync ${s.memory.display.fullSyncs}`);
        }
        if (result === 'breakpoint' || result === 'gap') {
          reason = result;
          break;
        }
        // Let Pause and other messages arrive between frames.
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (deskInterrupted) {
          break;
        }
      }
      recordDeskCheckpoint(
        reason === 'breakpoint'
          ? `Break F${s.memory.display.fullSyncs}`
          : `Paused F${s.memory.display.fullSyncs}`,
      );
      const last =
        reason === 'breakpoint'
          ? `Breakpoint at $${hex8(s.cpu.pc)}.`
          : reason === 'gap'
            ? 'Stopped at a recovery gap.'
            : 'Paused after running.';
      return { value: { ...state(last), stopped: reason }, pixels: p.pixels() };
    }
  }
}
