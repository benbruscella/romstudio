import {
  hasN64Capture,
  loadN64Capture,
  prepareN64Playback,
  type N64PlaybackOptions,
  type N64PlaybackRecord,
} from '../../../../build/n64-package.js';
import type { StartupOptions } from '../../../../startup.js';
import { runN64Ipl3 } from '../../../../systems/n64/startup.js';
import type { N64System } from '../../../../systems/n64/system.js';
import type { N64Recovery } from '../../../../transpiler/n64-recovery.js';
import { loadQuake64Cartridge } from './cartridge.js';

export type PlaybackRecord = N64PlaybackRecord;
export type Quake64PlaybackOptions = N64PlaybackOptions;

const TITLE_FULL_SYNCS = 145;
const OPENING_FULL_SYNCS = 228;

/** Skip the Controller Pak warning once it settles so boot lands cleanly on the
 * Main menu after the legal screen fades out. */
function quake64BootToTitleControls(system: N64System): void {
  const pad = system.memory.serial;
  pad.onControllerRead = () => {
    pad.buttons = pad.stickX = pad.stickY = 0;
    const sync = system.memory.display.fullSyncs;
    if (sync >= 15 && sync <= 17) {
      pad.buttons = 0x1000;
    }
  };
}

/** From the Main menu, select New Game → Normal → Do Not Use Pak to enter
 * E1M1 (The Slipgate Complex) in 3D, exercising both F3DEX.NoN and F3DLP.Rej. */
export function quake64OpeningControls(system: N64System): void {
  const pad = system.memory.serial;
  pad.onControllerRead = () => {
    pad.buttons = pad.stickX = pad.stickY = 0;
    const sync = system.memory.display.fullSyncs;
    if (
      (sync >= TITLE_FULL_SYNCS + 2 && sync <= TITLE_FULL_SYNCS + 5) ||
      (sync >= TITLE_FULL_SYNCS + 38 && sync <= TITLE_FULL_SYNCS + 41) ||
      (sync >= TITLE_FULL_SYNCS + 64 && sync <= TITLE_FULL_SYNCS + 67)
    ) {
      pad.buttons = 0x8000; // A
    } else if (sync >= TITLE_FULL_SYNCS + 52 && sync <= TITLE_FULL_SYNCS + 55) {
      pad.stickY = -80; // Down to "Do Not Use Pak"
    }
  };
}

/** Pinned USA revision-0 code layout: OS vectors and main engine ($80000000..$80070000).
 * Unvisited words are a coverage envelope, separate from observed assembly in Learn. */
function includeCpuEnvelope(recovery: N64Recovery, system: N64System): void {
  recovery.includeCpuMemory(system.memory.ram.bytes, 0x80000000, 0x80070000);
}

export function prepareQuake64Playback(options: Quake64PlaybackOptions = {}) {
  return prepareN64Playback(
    {
      gameKey: 'n64/quake64',
      codePrefix: 'QUAKE64',
      titleFullSyncs: TITLE_FULL_SYNCS,
      openingFullSyncs: OPENING_FULL_SYNCS,
      clearTrace: true,
      sourceFiles: [
        'src/games/n64/quake64/recovery/playback.ts',
        'src/games/n64/quake64/recovery/build.ts',
      ],
      loadCartridge: loadQuake64Cartridge,
      defaultOrigin: (media) => ({ kind: 'current-original-ipl3', cic: media.facts.cic }),
      async bootToStart(media, recovery, bootOptions) {
        bootOptions.onProgress?.(
          'Booting Quake 64 through its own CIC-6102 IPL3 and capturing the Main menu…',
        );
        return runN64Ipl3(media.rom, media.facts, {
          cpuStep: recovery.stepCpu,
          rspStep: recovery.stepRsp,
        });
      },
      titleControls: quake64BootToTitleControls,
      onTitleSync: (system, recovery) => includeCpuEnvelope(recovery, system),
      openingControls: quake64OpeningControls,
      openingProgress:
        'Selecting New Game, Normal skill, and Do Not Use Pak into The Slipgate Complex…',
      onOpeningSync: (system, recovery) =>
        recovery.includeRspMemory(system.memory.signal.memory.subarray(4096)),
      replayProgress: (cpu, rsp) =>
        `Replaying Main menu into 3D level using ${cpu} static CPU and ${rsp} RSP instruction variants…`,
    },
    options,
  );
}

export function hasQuake64Capture(): Promise<boolean> {
  return hasN64Capture('n64/quake64');
}

export async function loadQuake64Capture(options: StartupOptions = {}) {
  return loadN64Capture('n64/quake64', await loadQuake64Cartridge(options), 'QUAKE64_CAPTURE');
}
