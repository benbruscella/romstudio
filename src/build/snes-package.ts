import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { Diagnostic, sha256 } from '../core.js';
import { gameBuildDirectory, repositoryRoot } from '../paths.js';
import { encodePng } from '../png.js';
import type { StartupOptions } from '../startup.js';
import { snesBrowserPackage } from '../systems/snes.js';
import { loadSnesCartridge } from '../systems/snes/recipe.js';
import { SnesSystem } from '../systems/snes/system.js';
import {
  replaySnesControls,
  type RecordedSnesControls,
  type SnesPackageLaunch,
} from '../systems/snes/player.js';
import type { Wdc65816Program } from '../runtime/wdc65816.js';
import { SnesRecovery } from '../transpiler/snes-recovery.js';
import { deskModules, deskSymbols } from './web-package.js';
import { verifyWebImports } from './web-imports.js';

export interface SnesRoute {
  readonly id: string;
  readonly frames: number;
  readonly controls: readonly RecordedSnesControls[];
}

export interface SnesGameStudy {
  readonly id: string;
  readonly title: string;
  readonly codeBanks: readonly number[];
  readonly routes: readonly SnesRoute[];
}

export type SnesBuildOptions = StartupOptions & {
  onProgress?: (message: string) => void;
  verify?: boolean;
};

const snesBaseBrowserModules = [
  'contracts.js',
  'memory.js',
  'runtime/mos6502.js',
  'runtime/controls.js',
  'runtime/frame.js',
  'web/keyboard.js',
  'web/saves.js',
  'web/shell-types.js',
  'web/titles.js',
  'web/audio.js',
  'web/app.js',
  ...deskModules,
];

function hashPcmObserver(sys: SnesSystem) {
  const hash = createHash('sha256');
  const buf = new ArrayBuffer(8);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  let samples = 0;
  let nonZero = 0;
  sys.bus.apu.onSample = (left, right) => {
    samples += 2;
    if (Math.abs(left) > 1e-4 || Math.abs(right) > 1e-4) {
      nonZero += 2;
    }
    view.setFloat32(0, left, true);
    view.setFloat32(4, right, true);
    hash.update(bytes);
  };
  return {
    finish: () => ({ samples, nonZero, sha256: hash.digest('hex') }),
  };
}

/** Shared SNES recovery, original-vs-static verification, and web packaging. */
export async function buildSnesGame(study: SnesGameStudy, options: SnesBuildOptions = {}) {
  const verify = options.verify ?? true;
  const { recipe, media, launch } = await loadSnesCartridge(
    join(repositoryRoot, `src/games/snes/${study.id}/recipe.json`),
    options,
  );
  const directory = resolve(options.outputDirectory ?? gameBuildDirectory(`snes/${study.id}`));
  await mkdir(join(directory, 'game-code'), { recursive: true });

  const recovery = new SnesRecovery();
  interface RouteSummary {
    id: string;
    frames: number;
    cpuHash: string;
    wramHash: string;
    vramHash: string;
    pixelHash: string;
    pcm: { samples: number; nonZero: number; sha256: string };
    pixels: Uint8Array;
    polls: number;
  }
  const originalResults: RouteSummary[] = [];

  for (const route of study.routes) {
    options.onProgress?.(`Recovering ${study.title}: ${route.id} (${route.frames} frames)…`);
    const sys = new SnesSystem(launch);
    const pcm = hashPcmObserver(sys);
    const nextInput = replaySnesControls(route.controls);
    let polls = 0;
    sys.onControllerSample = () => nextInput(++polls).buttons;
    for (let f = 0; f < route.frames; f++) {
      sys.stepFrame(recovery.stepCpu);
    }
    originalResults.push({
      id: route.id,
      frames: route.frames,
      cpuHash: sha256(JSON.stringify(sys.cpu.snapshot())),
      wramHash: sha256(sys.bus.wram),
      vramHash: sha256(sys.bus.ppu.vram),
      pixelHash: sha256(sys.bus.ppu.rgba),
      pcm: pcm.finish(),
      pixels: new Uint8Array(sys.bus.ppu.rgba),
      polls,
    });
  }

  // Static coverage envelope (unvisited ROM instructions remain separate from observed-source.json).
  const refSys = new SnesSystem(launch);
  const peek = (a: number) => refSys.bus.peek(a);
  recovery.includeStaticReachable(
    peek,
    [
      { address: media.header.resetVector, m8: true, x8: true },
      { address: media.header.nmiVector, m8: true, x8: true },
      { address: media.header.irqVector, m8: true, x8: true },
    ],
    launch.mapping,
  );
  recovery.includeCodeBanks(peek, study.codeBanks, launch.mapping);

  options.onProgress?.(
    `Lifting ${recovery.instructionList().length.toLocaleString()} 65C816 instructions (${recovery.observedList().length.toLocaleString()} observed)…`,
  );
  const lifted = recovery.liftPages();
  for (const [rel, content] of lifted.files) {
    const out = join(directory, 'game-code', rel);
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, content);
  }
  await writeFile(join(directory, 'package.json'), JSON.stringify({ type: 'module' }));

  const checks: { name: string; passed: boolean }[] = [];
  if (verify) {
    const program = (await import(
      pathToFileURL(join(directory, 'game-code/program.js')).href
    )) as Wdc65816Program;
    for (let i = 0; i < study.routes.length; i++) {
      const route = study.routes[i]!;
      const expected = originalResults[i]!;
      options.onProgress?.(`Verifying static replay for ${study.title}: ${route.id}…`);
      const sys = new SnesSystem(launch);
      const pcm = hashPcmObserver(sys);
      const nextInput = replaySnesControls(route.controls);
      let polls = 0;
      sys.onControllerSample = () => nextInput(++polls).buttons;
      for (let f = 0; f < route.frames; f++) {
        sys.stepFrame(program.step);
      }
      const actualPcm = pcm.finish();
      checks.push(
        {
          name: `${route.id}:original-vs-static-cpu-and-memory`,
          passed:
            sha256(JSON.stringify(sys.cpu.snapshot())) === expected.cpuHash &&
            sha256(sys.bus.wram) === expected.wramHash &&
            sha256(sys.bus.ppu.vram) === expected.vramHash &&
            polls === expected.polls,
        },
        {
          name: `${route.id}:original-vs-static-picture`,
          passed: sha256(sys.bus.ppu.rgba) === expected.pixelHash,
        },
        {
          name: `${route.id}:original-vs-static-stereo-pcm`,
          passed:
            actualPcm.samples === expected.pcm.samples &&
            actualPcm.sha256 === expected.pcm.sha256 &&
            actualPcm.nonZero > 0,
        },
      );
    }
    if (checks.some((c) => !c.passed)) {
      throw new Diagnostic('SNES_VERIFY_PARITY', JSON.stringify(checks, null, 2));
    }
  }

  // Package browser shell + modules + assets + Learn docs.
  const sourceDirectory = fileURLToPath(new URL('../', import.meta.url));
  const titleModules = [`games/snes/${study.id}/web/title.js`];
  const modules = [...snesBaseBrowserModules, ...snesBrowserPackage.modules, ...titleModules];
  const symbols = await deskSymbols(`snes/${study.id}`);
  const learnSource = join(repositoryRoot, `src/games/snes/${study.id}/README.md`);
  const checkpointData: SnesPackageLaunch = {
    mapping: launch.mapping,
    pal: launch.pal,
    sramBytes: launch.sramBytes,
    romBase64: Buffer.from(launch.rom).toString('base64'),
  };

  const exampleRoute = study.routes[0]!;
  const referencePixels = originalResults[0]!.pixels;

  const packageRelativeFiles = [
    ...(symbols ? ['desk/symbols.json'] : []),
    ...modules,
    'index.html',
    'style.css',
    ...[...lifted.files.keys()].map((k) => 'game-code/' + k),
    'package.json',
    'checkpoint.json',
    'example.json',
    'game-code/observed-source.json',
    'reference-final.png',
    'learn/README.md',
  ];

  for (const rel of packageRelativeFiles) {
    await mkdir(dirname(join(directory, rel)), { recursive: true });
  }

  await Promise.all([
    ...modules.map((rel) => copyFile(join(sourceDirectory, rel), join(directory, rel))),
    copyFile(join(repositoryRoot, 'src/web/index.html'), join(directory, 'index.html')),
    copyFile(join(repositoryRoot, 'src/web/style.css'), join(directory, 'style.css')),
    copyFile(learnSource, join(directory, 'learn/README.md')),
    ...(symbols ? [writeFile(join(directory, 'desk/symbols.json'), symbols)] : []),
    writeFile(join(directory, 'checkpoint.json'), JSON.stringify(checkpointData)),
    writeFile(join(directory, 'example.json'), JSON.stringify(exampleRoute.controls)),
    writeFile(
      join(directory, 'game-code/observed-source.json'),
      JSON.stringify({
        schemaVersion: 1,
        architecture: 'wdc65816',
        observations: recovery.observedList(),
      }),
    ),
    writeFile(join(directory, 'reference-final.png'), encodePng(256, 224, referencePixels)),
  ]);

  // Verify every copied browser module resolves cleanly inside the package.
  const moduleSources = new Map<string, string>();
  for (const rel of modules) {
    if (rel.endsWith('.js')) {
      moduleSources.set(rel, await readFile(join(directory, rel), 'utf8'));
    }
  }
  for (const [rel, content] of lifted.files) {
    if (rel.endsWith('.js')) {
      moduleSources.set('game-code/' + rel, content);
    }
  }
  verifyWebImports(moduleSources);

  const hashes: Record<string, string> = {};
  for (const rel of [...new Set(packageRelativeFiles)].sort()) {
    hashes[rel] = sha256(await readFile(join(directory, rel)));
  }

  const manifest = {
    schemaVersion: 2,
    titleId: study.id,
    gameKey: `snes/${study.id}`,
    system: 'snes',
    build: {
      status: 'release-ready',
      playable: true,
      artifact: 'static-snes-package',
    },
    backend: {
      cpu: 'wdc-65c816',
      execution: 'static-original-instruction-functions',
      scheduling: 'browser-animation-frame',
    },
    verification: {
      referenceReplay: verify ? 'passed' : 'not-run',
      hardwareParity: 'unverified',
      gameplay: 'unverified',
      pixelPrecision: 'functional-approximation',
      checks,
    },
    shell: {
      titleModule: `../games/snes/${study.id}/web/title.js`,
      system: snesBrowserPackage.id,
      runtime: snesBrowserPackage.runtime,
      inputFormat: snesBrowserPackage.inputFormat,
    },
    media: {
      rawSha256: recipe.media[0]!.sha256,
      canonicalSha256: media.canonicalSha256,
      mapping: media.header.mapping,
      region: media.header.region,
    },
    example: {
      controlFrames: originalResults[0]!.polls,
      completion: false,
    },
    exportId: sha256(JSON.stringify(hashes)),
    files: hashes,
  };
  await writeFile(join(directory, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return { outputDirectory: directory, manifest };
}
