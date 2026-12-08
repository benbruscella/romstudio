import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from '../../../../core.js';
import { Diagnostic } from '../../../../contracts.js';
import { repositoryRoot, gameBuildDirectory } from '../../../../paths.js';
import type { StartupOptions } from '../../../../startup.js';
import type { N64Launch, N64Checkpoint } from '../../../../systems/n64/checkpoint.js';
import { liftVr4300Pages, type Vr4300Instruction } from '../../../../transpiler/vr4300.js';
import { emitVr4300Blocks } from '../../../../transpiler/vr4300-blocks.js';
import { liftRsp, type RspInstruction } from '../../../../transpiler/rsp.js';
import { programFiles } from '../../../../transpiler/static.js';
import { verifyWebImports } from '../../../../build/web-imports.js';
import { deskModules, deskSymbols } from '../../../../build/web-package.js';
import { loadDk64Capture, prepareDk64Playback, type Dk64PlaybackOptions } from './playback.js';
import { assertSourceSnapshot } from '../../../../analysis/source-snapshot.js';

/** N64 packaging owns no CPU decoder at runtime. The browser gets original
 * instruction functions, exact captured launch memories and its worker UI. */
export async function buildDk64Web(options: Dk64PlaybackOptions = {}) {
  const prepared = await prepareDk64Playback(options);
  return packageDk64Playback(prepared, options);
}

/** Build: package the saved recovery capture with the current code, without
 * re-verifying. The manifest marks verification stale unless the capture was
 * verified for these exact sources; `verify-game` refreshes it. */
export async function packageDk64Web(options: Dk64PlaybackOptions = {}) {
  let capture: Awaited<ReturnType<typeof loadDk64Capture>>;
  try {
    capture = await loadDk64Capture(options);
  } catch (error) {
    if (!(error instanceof Diagnostic) || error.code !== 'DK64_CAPTURE') {
      throw error;
    }
    options.onProgress?.(
      'No DK64 capture yet; running the original recovery once (no comparison)…',
    );
    await prepareDk64Playback({ ...options, skipReplay: true });
    capture = await loadDk64Capture(options);
  }
  options.onProgress?.(
    capture.current
      ? 'Packaging DK64 from the capture verified for the current sources…'
      : `Packaging DK64 from capture ${capture.record.fingerprint.slice(0, 8)}…; verification is stale until npm run cli -- verify-game n64/dk64.`,
  );
  return packageDk64Playback(capture, { ...options, verified: capture.current });
}

/** Package a capture separately from the expensive recovery. */
export async function packageDk64Playback(
  prepared: Awaited<ReturnType<typeof prepareDk64Playback>>,
  options: StartupOptions & { verified?: boolean } = {},
) {
  const verified = options.verified ?? true;
  if (verified) {
    if (!prepared.record.sourceSnapshot) {
      throw new Diagnostic(
        'DK64_MODEL_SNAPSHOT',
        'Reverify the current model before packaging DK64.',
      );
    }
    await assertSourceSnapshot(prepared.record.sourceSnapshot);
  }
  const directory = resolve(options.outputDirectory ?? gameBuildDirectory('n64/dk64'));
  const compiled = fileURLToPath(new URL('../../../../', import.meta.url));
  const files: Record<string, string> = {},
    sources = new Map<string, string>();
  const put = async (name: string, bytes: Uint8Array | string) => {
    await mkdir(dirname(join(directory, name)), { recursive: true });
    await writeFile(join(directory, name), bytes);
    files[name] = sha256(bytes);
    if (name.endsWith('.js')) {
      sources.set(name, typeof bytes === 'string' ? bytes : Buffer.from(bytes).toString());
    }
  };
  const asset = async (bytes: Uint8Array, extension = 'bin') => {
    const name = `assets/${sha256(bytes)}.${extension}`;
    await put(name, bytes);
    return name;
  };
  const launch: N64Launch = {
    schemaVersion: 1,
    state: JSON.parse(Buffer.from(prepared.files['title.json']!).toString()) as N64Checkpoint,
    assets: {
      cartridge: await asset(prepared.media.rom),
      rdram: await asset(prepared.files['rdram.bin']!),
      signal: await asset(prepared.files['signal.bin']!),
    },
    cartridgeSha256: prepared.media.identity.canonicalSha256,
    hardware: prepared.media.hardware,
    // Story cutscenes divide by VIs elapsed between frames; charging two ticks
    // per compiled instruction keeps frames from finishing inside one VI.
    blockTicksPerInstruction: 2,
    width: 320,
    height: 240,
  };
  await put('checkpoint.json', JSON.stringify(launch));
  await put('reference-final.png', prepared.files['title.png']!);
  await put('package.json', JSON.stringify({ type: 'module' }));
  const cpuInstructions = JSON.parse(
    Buffer.from(prepared.files['cpu.json']!).toString(),
  ) as Vr4300Instruction[];
  const cpu = liftVr4300Pages(cpuInstructions);
  // Play tier: compiled basic blocks of the same recovered instructions.
  for (const [name, source] of Object.entries(emitVr4300Blocks(cpuInstructions).files)) {
    await put('game-code/' + name, source);
  }
  const rsp = liftRsp(
    JSON.parse(Buffer.from(prepared.files['rsp.json']!).toString()) as RspInstruction[],
  );
  for (const [folder, program] of [
    ['game-code/', cpu],
    ['game-code/rsp-play/', rsp],
  ] as const) {
    for (const [name, source] of Object.entries(programFiles(program, true))) {
      await put(
        folder + name,
        folder === 'game-code/rsp-play/' && name.endsWith('.ts')
          ? source.replace("'../runtime/rsp.js'", "'../../runtime/rsp.js'")
          : source,
      );
    }
  }
  for (const [processor, folder] of [
    ['cpu', 'game-code/'],
    ['rsp', 'game-code/rsp-play/'],
  ] as const) {
    const observations = JSON.parse(
      Buffer.from(prepared.files[processor + '-observed.json']!).toString(),
    ) as unknown[];
    const parts: string[] = [];
    if (observations.length > 1000) {
      for (let offset = 0; offset < observations.length; offset += 1000) {
        const name = `observations/${(offset / 1000).toString(16).padStart(4, '0')}.json`;
        await put(folder + name, JSON.stringify(observations.slice(offset, offset + 1000)));
        parts.push(name);
      }
    }
    await put(
      folder + 'observed-source.json',
      JSON.stringify({
        schemaVersion: 1,
        architecture: processor === 'cpu' ? 'mips3-vr4300' : 'n64-rsp',
        scope:
          'Original CIC-6105 IPL3 boot and title-to-menu execution, checked by fresh static CPU/RSP replay. Unvisited instruction words from declared memory ranges broaden coverage but are not observations. Hardware parity and full gameplay remain unverified.',
        observationCount: observations.length,
        mappings: parts.length ? [] : observations,
        ...(parts.length ? { parts } : {}),
      }),
    );
  }
  const modules = [
    'contracts',
    'web/audio',
    'web/keyboard',
    ...[
      'vr4300',
      'vr4300-control',
      'vr4300-fpu',
      'binary-float',
      'register-words',
      'vr4300-memory',
      'rsp',
      'rsp-vector',
      'rsp-reciprocal',
    ].map((name) => 'runtime/' + name),
    ...[
      'system',
      'memory',
      'interrupts',
      'video',
      'peripheral',
      'serial',
      'audio',
      'signal',
      'display',
      'texture',
      'rdp-triangle',
      'rdp-pixels',
      'rdp-combiner',
      'rdp-span-pixels',
      'render',
      'input',
      'checkpoint',
      'hardware',
      'player',
      // Play tier: high-level Fast3D/F3DEX2 tasks and the parallel RDP stream.
      'fast3d',
      'aspmain',
      'rdp-stream',
    ].map((name) => 'systems/n64/' + name),
    ...['app', 'worker', 'rdp-worker', 'protocol', 'desk'].map((name) => 'systems/n64/web/' + name),
    ...deskModules
      .filter((name) => name !== 'web/desk/mos6502.js')
      .map((name) => name.slice(0, -3)),
    'games/n64/dk64/web/title',
  ];
  for (const name of modules) {
    await put(name + '.js', await readFile(join(compiled, name + '.js')));
    if (name.startsWith('runtime/')) {
      await put(name + '.d.ts', await readFile(join(compiled, name + '.d.ts')));
    }
  }
  await put(
    'index.html',
    (await readFile(join(repositoryRoot, 'src/web/index.html'), 'utf8')).replace(
      './web/app.js',
      './systems/n64/web/app.js',
    ),
  );
  await put('style.css', await readFile(join(repositoryRoot, 'src/web/style.css')));
  const symbols = await deskSymbols('n64/dk64');
  if (symbols) {
    await put('desk/symbols.json', symbols);
  }
  await put(
    'learn/README.md',
    await readFile(join(repositoryRoot, 'src/games/n64/dk64/README.md')),
  );
  verifyWebImports(sources);
  if (verified) {
    await assertSourceSnapshot(prepared.record.sourceSnapshot!);
  }
  const manifest = {
    schemaVersion: 2,
    titleId: 'dk64',
    gameKey: 'n64/dk64',
    system: 'n64',
    build: { status: 'release-ready', playable: true, artifact: 'static-n64-worker-study' },
    backend: {
      cpu: 'mips3-vr4300',
      signalProcessor: 'n64-rsp',
      execution: 'static-original-instruction-functions',
      scheduling: 'dedicated-browser-worker',
    },
    verification: verified
      ? prepared.record.verification
      : {
          ...prepared.record.verification,
          referenceReplay: 'stale',
          currentSource: `Packaged with current code from capture ${prepared.record.fingerprint}; not verified for these sources.`,
        },
    recovery: {
      sourceFingerprint: prepared.record.fingerprint,
      modelSourceFiles: Object.keys(prepared.record.sourceSnapshot?.files ?? {}).length,
      modelSourceFingerprint: sha256(JSON.stringify(prepared.record.sourceSnapshot ?? null)),
      origin: prepared.record.origin ?? { kind: 'current-original-ipl3' },
      checkedFullSyncs: [prepared.record.title.fullSyncs, prepared.record.end.fullSyncs],
      scope:
        'Captured original title through Adventure menu; broader live play requires separate acceptance.',
    },
    launch: {
      origin: 'original captured title',
      consoleReset: 'ipl3-verified',
      ticks: prepared.record.title.ticks,
    },
    shell: {
      kind: 'n64-worker-shell',
      runtime: 'vr4300-rsp-static',
      titleModule: '../games/n64/dk64/web/title.js',
      inputFormat: 'n64-controller',
    },
    media: prepared.media.identity,
    example: { controlFrames: 0, completion: false },
    exportId: sha256(JSON.stringify(files)),
    files,
  };
  await writeFile(join(directory, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return { outputDirectory: directory, manifest };
}
