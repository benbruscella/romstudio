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
import { loadDk64Cartridge } from './cartridge.js';

export type PlaybackRecord = N64PlaybackRecord;
export type Dk64PlaybackOptions = N64PlaybackOptions;

const TITLE_FULL_SYNCS = 570;
const OPENING_FULL_SYNCS = 680;

/** Press Start once during the DK Rap to enter the DK TV title screen. */
function dk64BootToTitleControls(system: N64System): void {
  const pad = system.memory.serial;
  pad.onControllerRead = () => {
    pad.buttons = pad.stickX = pad.stickY = 0;
    const fields = system.memory.video.fields;
    if (fields >= 1060 && fields <= 1066) {
      pad.buttons = 0x1000;
    }
  };
}

/** Press Start from the title screen to enter the Adventure main menu. */
export function dk64OpeningControls(system: N64System): void {
  const pad = system.memory.serial;
  pad.onControllerRead = () => {
    pad.buttons = pad.stickX = pad.stickY = 0;
    const sync = system.memory.display.fullSyncs;
    if (sync >= TITLE_FULL_SYNCS + 10 && sync <= TITLE_FULL_SYNCS + 16) {
      pad.buttons = 0x1000;
    }
  };
}

/** Pinned USA revision-0 code layout: OS/boot, active overlay slot and the
 * inflated main engine. Unvisited words are a coverage envelope, kept
 * separate from observed assembly in Learn. */
function includeCpuEnvelope(recovery: N64Recovery, system: N64System, includeMenuSlot: boolean) {
  const ram = system.memory.ram.bytes;
  for (const [start, end] of [
    [0x80000000, 0x8000d000],
    [0x80024000, includeMenuSlot ? 0x80034000 : 0x8002a000],
    [0x805fb300, 0x80742000],
  ] as const) {
    recovery.includeCpuMemory(ram, start, end);
  }
}

export function prepareDk64Playback(options: Dk64PlaybackOptions = {}) {
  return prepareN64Playback(
    {
      gameKey: 'n64/dk64',
      codePrefix: 'DK64',
      titleFullSyncs: TITLE_FULL_SYNCS,
      openingFullSyncs: OPENING_FULL_SYNCS,
      clearTrace: true,
      sourceFiles: [
        'src/games/n64/dk64/recovery/playback.ts',
        'src/games/n64/dk64/recovery/build.ts',
      ],
      loadCartridge: loadDk64Cartridge,
      defaultOrigin: (media) => ({ kind: 'current-original-ipl3', cic: media.facts.cic }),
      async bootToStart(media, recovery, bootOptions) {
        bootOptions.onProgress?.(
          'Booting DK64 through its own CIC-6105 IPL3 and capturing the title screen…',
        );
        return runN64Ipl3(media.rom, media.facts, {
          cpuStep: recovery.stepCpu,
          rspStep: recovery.stepRsp,
          ...(media.bootImem ? { bootImem: media.bootImem } : {}),
        });
      },
      titleControls: dk64BootToTitleControls,
      onTitleSync: (system, recovery) => includeCpuEnvelope(recovery, system, false),
      openingControls: dk64OpeningControls,
      openingProgress: 'Pressing Start on the title screen to enter the Adventure menu…',
      // Capture the Adventure menu overlay at $80024000..$80034000 as well.
      onOpeningSync: (system, recovery) =>
        includeCpuEnvelope(recovery, system, system.memory.display.colorImage.address >= 0x34000),
      replayProgress: (cpu, rsp) =>
        `Replaying title-to-menu using ${cpu} static CPU and ${rsp} RSP instruction variants…`,
    },
    options,
  );
}

export function hasDk64Capture(): Promise<boolean> {
  return hasN64Capture('n64/dk64');
}

export async function loadDk64Capture(options: StartupOptions = {}) {
  return loadN64Capture('n64/dk64', await loadDk64Cartridge(options), 'DK64_CAPTURE');
}
