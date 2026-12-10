import {
  hasN64Capture,
  loadN64Capture,
  prepareN64Playback,
  type N64PlaybackOptions,
  type N64PlaybackRecord,
} from '../../../../build/n64-package.js';
import type { StartupOptions } from '../../../../startup.js';
import type { N64System } from '../../../../systems/n64/system.js';
import type { N64Recovery } from '../../../../transpiler/n64-recovery.js';
import { loadSm64Cartridge } from './cartridge.js';
import { sm64Hardware } from './fixture.js';
import { bootSm64Graphics } from './graphics.js';

export type PlaybackRecord = N64PlaybackRecord;
export type Sm64PlaybackOptions = N64PlaybackOptions;

const TITLE_FULL_SYNCS = 131;
const OPENING_FULL_SYNCS = 284;
const BUDGET_TICKS = 2_200_000_000;

/** This sequence drives the original EU menus; it never writes game state. */
export function sm64OpeningControls(system: N64System): void {
  let startPoll = 0,
    returnPoll = 0,
    filePoll = 0;
  const pad = system.memory.serial;
  pad.onControllerRead = () => {
    pad.buttons = pad.stickX = pad.stickY = 0;
    const sync = system.memory.display.fullSyncs;
    if (sync >= 206) {
      filePoll++;
      pad.stickX = filePoll <= 10 ? -80 : 0;
      pad.stickY = filePoll <= 12 ? 80 : 0;
      pad.buttons = filePoll === 15 ? 0x8000 : 0;
    } else if (sync >= 174) {
      returnPoll++;
      pad.stickX = returnPoll <= 10 ? 80 : 0;
      pad.stickY = returnPoll <= 12 ? -80 : 0;
      pad.buttons = returnPoll === 15 ? 0x8000 : 0;
    } else if (sync >= TITLE_FULL_SYNCS) {
      startPoll++;
      pad.buttons = startPoll <= 2 ? 0x1000 : 0;
    }
  };
}

function includeCpuEnvelope(recovery: N64Recovery, system: N64System): void {
  // Pinned EU layout: vectors, menu/Goddard load, main load and engine.
  // These ranges include data and padding. Unvisited words are a coverage
  // envelope, explicitly separate from observed assembly in Learn.
  for (const [start, end] of [
    [0x80000000, 0x80000400],
    [0x8016f000, 0x801b8d80],
    [0x80241800, 0x80307e50],
    [0x8036ff00, 0x80386a10],
  ] as const) {
    recovery.includeCpuMemory(system.memory.ram.bytes, start, end);
  }
}

export function prepareSm64Playback(options: Sm64PlaybackOptions = {}) {
  return prepareN64Playback(
    {
      gameKey: 'n64/sm64',
      codePrefix: 'SM64',
      titleFullSyncs: TITLE_FULL_SYNCS,
      openingFullSyncs: OPENING_FULL_SYNCS,
      budgetTicks: BUDGET_TICKS,
      minControllerReads: 100,
      sourceFiles: [
        'src/games/n64/sm64/recovery/playback.ts',
        'src/games/n64/sm64/recovery/build.ts',
      ],
      loadCartridge: loadSm64Cartridge,
      hardware: () => sm64Hardware,
      defaultOrigin: () => ({ kind: 'current-original-startup', consoleReset: 'unverified' }),
      async bootToStart(_media, _recovery, bootOptions) {
        bootOptions.onProgress?.(
          'Verifying startup and the first textured task before capturing the original title…',
        );
        return (await bootSm64Graphics({ ...bootOptions, stage: 'frame' })).checkpoint;
      },
      onTitleSync: (system, recovery) => includeCpuEnvelope(recovery, system),
      openingControls: sm64OpeningControls,
      openingProgress: 'Following original Start, EU settings Return and empty-file selection…',
      replayProgress: (cpu, rsp) =>
        `Replaying original menus using ${cpu} static CPU and ${rsp} RSP instruction variants…`,
      pngWidth: () => 320,
    },
    options,
  );
}

export function hasSm64Capture(): Promise<boolean> {
  return hasN64Capture('n64/sm64');
}

export async function loadSm64Capture(options: StartupOptions = {}) {
  return loadN64Capture('n64/sm64', await loadSm64Cartridge(options), 'SM64_CAPTURE');
}
