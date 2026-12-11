import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { existsSync, openSync } from 'node:fs';
import { tmpdir, cpus, platform, release, totalmem } from 'node:os';
import { dirname, join } from 'node:path';
import { Diagnostic } from '../core.js';
import { serveWeb } from '../build/serve.js';
import { percentile, summarizeIntervals, type IntervalSummary } from '../web/frame-stats.js';

/** Browser frame-pacing measurement (issue #11).
 *
 * Serves the built site, opens a game's player in the installed Chrome through
 * the DevTools protocol, optionally replays a route keyed by controller poll,
 * and summarizes frame timing over a measured window after a warm-up. The
 * page exposes its timestamps only when opened with `?measure`.
 */
export interface MeasureOptions {
  site: string;
  game: string;
  seconds: number;
  warmup: number;
  /** Frame period in milliseconds. Default: the game's own, the median guest
   * time between produced frames (40 for a 25 Hz PAL game). */
  period?: number;
  route?: unknown[];
  /** Extra player query parameters, such as present=immediate or tier=reference. */
  query?: string;
  headed?: boolean;
  /** Stop measuring once the route has delivered this many controller polls. */
  untilPolls?: number;
  screenshot?: string;
  /** Save the game canvas to this directory every `shotEvery` controller polls
   * (for developing routes; capturing perturbs timing). */
  shots?: string;
  shotEvery?: number;
  /** Send this many C-up key taps through Chrome's input pipeline during the
   * window and report input-to-picture latency. Ignored by routes. */
  latency?: number;
  onProgress?: (message: string) => void;
}

interface Snapshot {
  produced: { at: number; ticks: number; polls: number }[];
  drawn: number[];
  arrived: number[];
  presented: number[];
  busy: number;
  rdpBusy: number;
  stalled: number;
  inputs: {
    pressed: number;
    received: number;
    produced?: number;
    drawn?: number;
    presented?: number;
  }[];
  started: number;
  last: { polls: number; ticks: number; fullSyncs: number; highLevelTasks: number };
  gap?: string;
  audio: {
    buffers: number;
    underruns: number;
    overruns: number;
    seconds: number;
    active: boolean;
    /** Queue lead in seconds at the end of the window (grows after underruns). */
    lead?: number;
  };
}

export interface MeasureResult {
  schemaVersion: 1;
  game: string;
  url: string;
  measuredAt: string;
  host: { platform: string; release: string; cpu: string; cores: number; memoryGiB: number };
  browser: string;
  headless: boolean;
  window: { seconds: number; warmup: number; period: number };
  /** Guest frames completed (VI FullSync), pictures finished, pictures shown. */
  produced: IntervalSummary;
  /** How late each produced frame was against a steady clock: wall time
   * minus guest time, relative to the best-paced frame of the previous two
   * seconds (50 frames). Intervals mix early and late frames; lateness within
   * one period means a one-period buffer can show every frame evenly. */
  lateness?: {
    p50: number;
    p95: number;
    p99: number;
    max: number;
    overPeriod: number;
    /** Frames more than 120 ms late: the player restarts pacing there, as
     * after a level load, and later frames are measured from the new start. */
    hitches: number;
  };
  drawn: IntervalSummary;
  presented: IntervalSummary;
  /** Guest clock relative to real time: 1 means full speed. */
  guestSpeed: number;
  /** Fraction of the window the machine worker spent running the machine. */
  machineBusy: number;
  /** Fraction of wall time the RDP worker spent drawing, and the machine
   * spent waiting for it (two tasks already in flight). */
  rdpBusy: number;
  machineStalled: number;
  /** Key event to picture on screen, and its stages, in milliseconds. */
  latency?: {
    sent: number;
    presented: number;
    total: LatencySummary;
    toWorker: LatencySummary;
    toFrame: LatencySummary;
    toDrawn: LatencySummary;
    toScreen: LatencySummary;
  };
  audio: {
    buffers: number;
    underruns: number;
    overruns: number;
    seconds: number;
    active: boolean;
    /** Queue lead in seconds at the end of the window (grows after underruns). */
    lead?: number;
  };
  progress: { polls: number; fullSyncs: number; ticks: number };
  pageErrors: string[];
  /** Produced intervals over 1.5 periods: wall milliseconds, guest
   * milliseconds at 93.75 MHz (long on hardware too, as during level loads,
   * when guest time is as long as wall time) and the poll they ended at. */
  longFrames: { ms: number; guestMs: number; poll: number }[];
  gap?: string;
  /** Why measurement ended early: a renderer crash or an unresponsive page. */
  stopped?: string;
}

const CHROME_PATHS = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter((path): path is string => Boolean(path));

/** A small DevTools-protocol client over one browser WebSocket. */
class Cdp {
  private id = 0;
  private readonly pending = new Map<
    number,
    { resolve(value: unknown): void; reject(error: Error): void }
  >();
  readonly events: { method: string; params: Record<string, unknown>; sessionId?: string }[] = [];
  constructor(private readonly socket: WebSocket) {
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data)) as {
        id?: number;
        result?: unknown;
        error?: { message: string };
        method?: string;
        params?: Record<string, unknown>;
        sessionId?: string;
      };
      if (message.id !== undefined) {
        const waiter = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) {
          waiter?.reject(new Error(message.error.message));
        } else {
          waiter?.resolve(message.result);
        }
      } else if (message.method) {
        this.events.push({
          method: message.method,
          params: message.params ?? {},
          ...(message.sessionId ? { sessionId: message.sessionId } : {}),
        });
      }
    });
  }
  static async connect(url: string): Promise<Cdp> {
    const socket = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve(), { once: true });
      socket.addEventListener('error', () => reject(new Error('DevTools connection failed.')), {
        once: true,
      });
    });
    return new Cdp(socket);
  }
  send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
  ): Promise<T> {
    const id = ++this.id;
    this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return new Promise<T>((resolve, reject) => {
      // A page that stops answering must fail the measurement, not hang it.
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Diagnostic('MEASURE_BROWSER', `Chrome did not answer ${method}.`));
      }, 30_000);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value as T);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
    });
  }
  close(): void {
    this.socket.close();
  }
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function launchChrome(
  headed: boolean,
): Promise<{ stop: () => Promise<void>; ws: string; profile: string }> {
  const binary = CHROME_PATHS.find((path) => existsSync(path));
  if (!binary) {
    throw new Diagnostic('MEASURE_BROWSER', 'Chrome was not found; set CHROME_PATH.');
  }
  const profile = await mkdtemp(join(tmpdir(), 'rom-studio-measure-'));
  const args = [
    `--user-data-dir=${profile}`,
    '--remote-debugging-port=0',
    '--no-first-run',
    '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required',
    // Measurements must not be throttled when the window is not in front.
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    // Headed runs are for watching: a small window in a corner.
    ...(headed ? ['--window-size=760,700', '--window-position=40,40'] : ['--window-size=1200,900']),
    // Headless runs are silent; the audio clock still runs, so underruns count.
    ...(headed ? [] : ['--headless=new', '--mute-audio']),
    'about:blank',
  ];
  // MEASURE_CHROME_LOG=<file> keeps Chrome's own log, which names the reason
  // when a renderer process dies.
  const log = process.env.MEASURE_CHROME_LOG;
  // MEASURE_CHROME_ARGS adds Chrome arguments for diagnosis, such as
  // --js-flags=--no-maglev; results from such runs are not comparable.
  const extra = process.env.MEASURE_CHROME_ARGS?.split(' ').filter(Boolean) ?? [];
  args.splice(args.length - 1, 0, ...extra);
  if (log) {
    args.splice(args.length - 1, 0, '--enable-logging=stderr', '--v=0');
  }
  // On macOS a headed Chrome opens with `open -g`, in the background, so it
  // does not take focus from whatever the person is doing.
  const bundle = binary.match(/^(.*\.app)\/Contents\/MacOS\//)?.[1];
  const background = headed && platform() === 'darwin' && bundle !== undefined;
  const child: ChildProcess = background
    ? spawn('open', ['-g', '-n', '-a', bundle, '--args', ...args], { stdio: 'ignore' })
    : spawn(binary, args, {
        stdio: ['ignore', 'ignore', log ? openSync(log, 'w') : 'ignore'],
      });
  // Chrome's own processes for this profile (`open` exits at once).
  const killProfile = (signal: string) =>
    new Promise<void>((resolve) =>
      spawn('pkill', [`-${signal}`, '-f', `user-data-dir=${profile}`]).once('exit', () =>
        resolve(),
      ),
    );
  const running = () =>
    new Promise<boolean>((resolve) =>
      spawn('pgrep', ['-f', `user-data-dir=${profile}`]).once('exit', (code) =>
        resolve(code === 0),
      ),
    );
  // Never leave a playing Chrome behind if this process dies before cleanup.
  const orphan = () => {
    child.kill('SIGKILL');
    spawnSync('pkill', ['-KILL', '-f', `user-data-dir=${profile}`]);
  };
  process.once('exit', orphan);
  const stop = async () => {
    process.off('exit', orphan);
    if (!background) {
      const exited = new Promise((resolve) => child.once('exit', resolve));
      child.kill();
      if (!(await Promise.race([exited.then(() => true), delay(5000).then(() => false)]))) {
        child.kill('SIGKILL');
        await exited;
      }
      return;
    }
    await killProfile('TERM');
    for (let wait = 0; wait < 50 && (await running()); wait++) {
      await delay(100);
    }
    await killProfile('KILL');
  };
  const portFile = join(profile, 'DevToolsActivePort');
  for (let attempt = 0; attempt < 200; attempt++) {
    if (existsSync(portFile)) {
      const [port, path] = (await readFile(portFile, 'utf8')).split('\n');
      if (port && path) {
        return { stop, ws: `ws://127.0.0.1:${port}${path}`, profile };
      }
    }
    await delay(50);
  }
  await stop();
  throw new Diagnostic('MEASURE_BROWSER', 'Chrome did not open its DevTools port.');
}

/** Restrict timestamps to [from, to]. */
const within = (times: readonly number[], from: number, to: number) =>
  times.filter((time) => time >= from && time <= to);

export async function measurePlay(options: MeasureOptions): Promise<MeasureResult> {
  if (!/^[a-z0-9]+\/[a-z0-9-]+$/.test(options.game)) {
    throw new Diagnostic('MEASURE_GAME', 'Name a game as system/game, such as n64/sm64.');
  }
  const web = await serveWeb(options.site, 0);
  const chrome = await launchChrome(options.headed === true);
  const cdp = await Cdp.connect(chrome.ws);
  const errors: string[] = [];
  let crashed = false;
  try {
    const version = await cdp.send<{ product: string }>('Browser.getVersion');
    // Browser-level crash events carry the renderer's termination status.
    await cdp.send('Target.setDiscoverTargets', { discover: true });
    // Use the window's own first tab: a background tab is hidden and gets no
    // animation frames, so nothing would be presented.
    const { targetInfos } = await cdp.send<{
      targetInfos: { targetId: string; type: string }[];
    }>('Target.getTargets');
    const firstPage = targetInfos.find((target) => target.type === 'page');
    const targetId =
      firstPage?.targetId ??
      (
        await cdp.send<{ targetId: string }>('Target.createTarget', {
          url: 'about:blank',
          background: true,
        })
      ).targetId;
    const { sessionId } = await cdp.send<{ sessionId: string }>('Target.attachToTarget', {
      targetId,
      flatten: true,
    });
    const page = <T = Record<string, unknown>>(method: string, params = {}) =>
      cdp.send<T>(method, params, sessionId);
    await page('Page.enable');
    // MEASURE_HEAP=1: attach to the page's workers and report their V8 heaps.
    const heapWatch = process.env.MEASURE_HEAP === '1';
    // MEASURE_PROFILE=<file>: a V8 CPU profile of the machine worker.
    const profilePath = process.env.MEASURE_PROFILE;
    let profiling: string | undefined;
    const workers: { sessionId: string; url: string }[] = [];
    if (heapWatch || profilePath) {
      await page('Target.setAutoAttach', {
        autoAttach: true,
        waitForDebuggerOnStart: false,
        flatten: true,
      });
    }
    await page('Runtime.enable');
    await page('Inspector.enable');
    if (options.route) {
      await page('Page.addScriptToEvaluateOnNewDocument', {
        source: `window.romStudioRoute = ${JSON.stringify(options.route)};`,
      });
    }
    const query = ['measure', ...(options.query ? [options.query] : [])].join('&');
    const url = new URL(`games/${options.game}/index.html?${query}`, web.url).href;
    await page('Page.navigate', { url });
    const evaluate = async <T>(expression: string): Promise<T> => {
      if (crashed || cdp.events.some((event) => event.method === 'Inspector.targetCrashed')) {
        throw new Diagnostic('MEASURE_CRASH', 'The page crashed (Chrome renderer).');
      }
      let result: { result: { value?: T }; exceptionDetails?: { text: string } };
      try {
        result = await page('Runtime.evaluate', {
          expression,
          returnByValue: true,
          awaitPromise: true,
        });
      } catch (error) {
        if (cdp.events.some((event) => event.method === 'Inspector.targetCrashed')) {
          throw new Diagnostic('MEASURE_CRASH', 'The page crashed (Chrome renderer).');
        }
        throw error;
      }
      if (result.exceptionDetails) {
        throw new Error(result.exceptionDetails.text);
      }
      return result.result.value as T;
    };
    const snapshot = () =>
      evaluate<Snapshot | null>(
        'window.romStudioMeasure ? window.romStudioMeasure.snapshot() : null',
      );
    const collectErrors = () => {
      for (const event of cdp.events.splice(0)) {
        if (event.method === 'Target.attachedToTarget') {
          const attached = event.params as { sessionId: string; targetInfo: { url: string } };
          workers.push({ sessionId: attached.sessionId, url: attached.targetInfo.url });
          if (profilePath && !profiling && /\/worker\.js/.test(attached.targetInfo.url)) {
            profiling = attached.sessionId;
            void cdp
              .send('Profiler.enable', {}, profiling)
              .then(() => cdp.send('Profiler.setSamplingInterval', { interval: 500 }, profiling))
              .then(() => cdp.send('Profiler.start', {}, profiling))
              .catch(() => {});
          }
          void cdp
            .send(
              'Target.setAutoAttach',
              { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
              attached.sessionId,
            )
            .catch(() => {});
          continue;
        }
        if (event.method === 'Target.targetCrashed') {
          const info = event.params as { status: string; errorCode: number };
          errors.push(`Renderer terminated: status ${info.status}, code ${info.errorCode}.`);
          crashed = true;
          continue;
        }
        if (event.method === 'Inspector.targetCrashed') {
          crashed = true;
          errors.push('The page crashed (Chrome renderer).');
        }
        if (event.method === 'Runtime.exceptionThrown') {
          const details = event.params.exceptionDetails as {
            text: string;
            exception?: { description?: string };
          };
          errors.push(details.exception?.description ?? details.text);
        } else if (event.method === 'Runtime.consoleAPICalled' && event.params.type === 'error') {
          errors.push(
            (event.params.args as { value?: unknown; description?: string }[])
              .map((arg) => String(arg.value ?? arg.description ?? ''))
              .join(' '),
          );
        }
      }
    };
    // Wait for the machine to start reporting frames.
    options.onProgress?.(`Loading ${url}`);
    for (let attempt = 0; ; attempt++) {
      const state = await snapshot();
      collectErrors();
      if (state?.started && state.produced.length) {
        break;
      }
      if (state?.gap || errors.length || attempt > 1200) {
        throw new Diagnostic(
          'MEASURE_START',
          `The player did not start: ${state?.gap ?? (errors.join('; ') || 'timed out')}`,
        );
      }
      await delay(100);
    }
    options.onProgress?.(`Warming up for ${options.warmup} s`);
    await delay(options.warmup * 1000);
    // MEASURE_TRACE=<file>: record a Chrome trace of the measured window (V8
    // garbage collection, compilation and worker tasks) to find hitches.
    const tracePath = process.env.MEASURE_TRACE;
    if (tracePath) {
      await cdp.send('Tracing.start', {
        transferMode: 'ReportEvents',
        traceConfig: {
          includedCategories: ['v8', 'disabled-by-default-v8.gc', 'devtools.timeline', 'toplevel'],
        },
      });
    }
    const before = (await snapshot())!;
    const from = Date.now();
    options.onProgress?.(`Measuring for up to ${options.seconds} s`);
    let after = before;
    let nextShot = 0;
    if (options.shots) {
      await mkdir(options.shots, { recursive: true });
    }
    let stopped: string | undefined;
    let heapReport = -1;
    const taps = options.latency ?? 0;
    let tapped = 0;
    const tap = async () => {
      const key = { code: 'KeyI', key: 'i', windowsVirtualKeyCode: 73 };
      await page('Input.dispatchKeyEvent', { type: 'keyDown', ...key });
      await delay(60);
      await page('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
    };
    while (Date.now() - from < options.seconds * 1000) {
      await delay(250);
      try {
        if (
          tapped < taps &&
          Date.now() - from >= ((tapped + 0.5) * options.seconds * 1000) / taps
        ) {
          tapped++;
          await tap();
        }
        after = (await snapshot())!;
        if (profilePath && !profiling) {
          collectErrors();
        }
        if (heapWatch && Math.floor((Date.now() - from) / 10000) !== heapReport) {
          heapReport = Math.floor((Date.now() - from) / 10000);
          collectErrors();
          const sizes = await Promise.all(
            workers.map((worker) =>
              cdp
                .send<{ usedSize: number; totalSize: number }>(
                  'Runtime.getHeapUsage',
                  {},
                  worker.sessionId,
                )
                .then(
                  (heap) =>
                    `${worker.url.split('/').pop()} ${(heap.usedSize / 2 ** 20).toFixed(0)}/${(heap.totalSize / 2 ** 20).toFixed(0)} MB`,
                )
                .catch(() => `${worker.url.split('/').pop()} ?`),
            ),
          );
          options.onProgress?.(`poll ${after.last.polls}: ${sizes.join(' · ')}`);
        }
      } catch (error) {
        // Keep what was measured before a crash or hang; report why it ended.
        stopped = (error as Error).message;
        break;
      }
      if (options.shots && after.last.polls >= nextShot) {
        const data = await evaluate<string>(
          "document.getElementById('screen').toDataURL('image/png')",
        );
        const name = `poll-${String(after.last.polls).padStart(5, '0')}.png`;
        await writeFile(join(options.shots, name), Buffer.from(data.split(',')[1]!, 'base64'));
        nextShot = after.last.polls + (options.shotEvery ?? 25);
      }
      if (
        after.gap ||
        (options.untilPolls !== undefined && after.last.polls >= options.untilPolls)
      ) {
        break;
      }
    }
    const to = Date.now();
    if (profilePath && profiling && !stopped) {
      const { profile } = await cdp.send<{ profile: unknown }>('Profiler.stop', {}, profiling);
      await writeFile(profilePath, JSON.stringify(profile));
      options.onProgress?.(`Profile: ${profilePath}`);
    }
    if (tracePath && !stopped) {
      await cdp.send('Tracing.end');
      const began = Date.now();
      while (
        !cdp.events.some((event) => event.method === 'Tracing.tracingComplete') &&
        Date.now() - began < 60000
      ) {
        await delay(200);
      }
      const traceEvents = cdp.events
        .filter((event) => event.method === 'Tracing.dataCollected')
        .flatMap((event) => event.params.value as unknown[]);
      await writeFile(tracePath, JSON.stringify({ traceEvents }));
      options.onProgress?.(`Trace: ${traceEvents.length} events in ${tracePath}`);
    }
    collectErrors();
    if (options.screenshot && !stopped) {
      const shot = await page<{ data: string }>('Page.captureScreenshot', { format: 'png' });
      await mkdir(dirname(options.screenshot), { recursive: true });
      await writeFile(options.screenshot, Buffer.from(shot.data, 'base64'));
    }
    const produced = after.produced.filter((frame) => frame.at >= from && frame.at <= to);
    const period = options.period ?? guestPeriod(produced);
    const first = before.produced[before.produced.length - 1];
    const last = after.produced[after.produced.length - 1];
    const wall = (last?.at ?? to) - (first?.at ?? from);
    return {
      schemaVersion: 1,
      game: options.game,
      url,
      measuredAt: new Date().toISOString(),
      host: {
        platform: platform(),
        release: release(),
        cpu: cpus()[0]?.model ?? 'unknown',
        cores: cpus().length,
        memoryGiB: Math.round(totalmem() / 2 ** 30),
      },
      browser: version.product,
      headless: options.headed !== true,
      window: { seconds: (to - from) / 1000, warmup: options.warmup, period },
      produced: summarizeIntervals(
        produced.map((frame) => frame.at),
        period,
      ),
      lateness: summarizeLateness(produced, period),
      drawn: summarizeIntervals(within(after.drawn, from, to), period),
      presented: summarizeIntervals(within(after.presented, from, to), period),
      // 93.75 MHz functional N64 clock; other systems report 0 until they add timing.
      guestSpeed:
        first && last && wall > 0
          ? Math.round(((last.ticks - first.ticks) / 93750 / wall) * 1000) / 1000
          : 0,
      machineBusy: Math.round(((after.busy - before.busy) / (to - from)) * 1000) / 1000,
      ...(taps
        ? { latency: summarizeLatency(tapped, after.inputs.slice(before.inputs.length)) }
        : {}),
      rdpBusy: Math.round(((after.rdpBusy - before.rdpBusy) / (to - from)) * 1000) / 1000,
      machineStalled: Math.round(((after.stalled - before.stalled) / (to - from)) * 1000) / 1000,
      audio: {
        buffers: after.audio.buffers - before.audio.buffers,
        underruns: after.audio.underruns - before.audio.underruns,
        overruns: after.audio.overruns - before.audio.overruns,
        seconds: Math.round((after.audio.seconds - before.audio.seconds) * 100) / 100,
        active: after.audio.active,
        ...(after.audio.lead !== undefined ? { lead: after.audio.lead } : {}),
      },
      progress: {
        polls: after.last.polls,
        fullSyncs: after.last.fullSyncs,
        ticks: after.last.ticks,
      },
      pageErrors: errors,
      longFrames: produced.flatMap((frame, n) => {
        const ms = n ? frame.at - produced[n - 1]!.at : 0;
        const guestMs = n ? (frame.ticks - produced[n - 1]!.ticks) / 93750 : 0;
        return ms > period * 1.5
          ? [{ ms: Math.round(ms), guestMs: Math.round(guestMs), poll: frame.polls }]
          : [];
      }),
      ...(after.gap ? { gap: after.gap } : {}),
      ...(stopped ? { stopped } : {}),
    };
  } finally {
    cdp.close();
    // Wait for Chrome to exit before removing its profile; keep-alive
    // connections from the page would otherwise hold the server (and Node) open.
    await chrome.stop();
    web.server.closeAllConnections();
    web.server.close();
    await rm(chrome.profile, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    }).catch(() => {});
  }
}

/** The game's frame period: median guest milliseconds between frames. */
export function guestPeriod(produced: { ticks: number }[]): number {
  const deltas = produced
    .slice(1)
    .map((frame, n) => (frame.ticks - produced[n]!.ticks) / 93750)
    .filter((delta) => delta > 0)
    .sort((a, b) => a - b);
  return deltas.length ? Math.round(deltas[deltas.length >> 1]! * 10) / 10 : 40;
}

export function summarizeLateness(
  produced: { at: number; ticks: number }[],
  period: number,
): NonNullable<MeasureResult['lateness']> {
  const offsets = produced.map((frame) => frame.at - frame.ticks / 93750);
  // Frames produced early with time banked during a level load are not late,
  // and do not become the reference: the page shows them on schedule.
  const banked = new Set<number>();
  let start = 0,
    hitches = 0;
  const lateness = offsets.map((offset, n) => {
    let best = Infinity;
    for (let back = n - 1; back >= Math.max(start, n - 50); back--) {
      if (!banked.has(back)) {
        best = Math.min(best, offsets[back]!);
      }
    }
    if (Number.isFinite(best) && offset < best - period) {
      banked.add(n);
      return 0;
    }
    best = Math.min(best, offset);
    if (offset - best > 120) {
      // Matches the player's maximum lag (web/worker.ts): pacing restarts.
      hitches++;
      start = n;
    }
    return offset - best;
  });
  const sorted = [...lateness].sort((a, b) => a - b),
    round = (value: number) => Math.round(value * 10) / 10;
  return {
    p50: round(percentile(sorted, 0.5)),
    p95: round(percentile(sorted, 0.95)),
    p99: round(percentile(sorted, 0.99)),
    max: round(sorted[sorted.length - 1] ?? 0),
    overPeriod: lateness.filter((value) => value > period).length,
    hitches,
  };
}

export interface LatencySummary {
  p50: number;
  p95: number;
  max: number;
}

function latencySummary(values: number[]): LatencySummary {
  const sorted = [...values].sort((a, b) => a - b),
    round = (value: number) => Math.round(value * 10) / 10;
  return {
    p50: round(percentile(sorted, 0.5)),
    p95: round(percentile(sorted, 0.95)),
    max: round(sorted[sorted.length - 1] ?? 0),
  };
}

function summarizeLatency(
  sent: number,
  inputs: Snapshot['inputs'],
): NonNullable<MeasureResult['latency']> {
  const done = inputs.filter((mark) => mark.presented !== undefined) as Required<
    Snapshot['inputs'][number]
  >[];
  return {
    sent,
    presented: done.length,
    total: latencySummary(done.map((m) => m.presented - m.pressed)),
    toWorker: latencySummary(done.map((m) => m.received - m.pressed)),
    toFrame: latencySummary(done.map((m) => m.produced - m.received)),
    toDrawn: latencySummary(done.map((m) => m.drawn - m.produced)),
    toScreen: latencySummary(done.map((m) => m.presented - m.drawn)),
  };
}

/** One readable line per frame stream. */
export function describeMeasurement(result: MeasureResult): string {
  const line = (label: string, s: IntervalSummary) =>
    `${label.padEnd(10)} ${String(s.fps).padStart(6)} fps  p50 ${s.p50} ms  p95 ${s.p95}  p99 ${s.p99}  max ${s.max}  long ${s.long}  seconds ${s.worstSecond}–${s.bestSecond}`;
  return [
    `${result.game} · ${result.browser}${result.headless ? ' (headless)' : ''} · ${result.window.seconds.toFixed(1)} s after ${result.window.warmup} s warm-up`,
    line('produced', result.produced),
    ...(result.lateness
      ? [
          `lateness   p50 ${result.lateness.p50} ms  p95 ${result.lateness.p95}  p99 ${result.lateness.p99}  max ${result.lateness.max}  over one period ${result.lateness.overPeriod}  hitches ${result.lateness.hitches}`,
        ]
      : []),
    line('drawn', result.drawn),
    line('presented', result.presented),
    `guest speed ${result.guestSpeed}× · machine worker busy ${(result.machineBusy * 100).toFixed(0)}%, waiting for RDP ${(result.machineStalled * 100).toFixed(0)}% · RDP worker busy ${(result.rdpBusy * 100).toFixed(0)}% · audio ${result.audio.seconds} s queued, ${result.audio.underruns} underruns, ${result.audio.overruns} overruns${result.audio.active ? '' : ' (inactive)'}`,
    `progress: ${result.progress.polls} polls, FullSync ${result.progress.fullSyncs}${result.gap ? ` · recovery stop: ${result.gap}` : ''}${result.pageErrors.length ? ` · ${result.pageErrors.length} page errors` : ''}`,
    ...(result.latency
      ? [
          `input latency (${result.latency.presented}/${result.latency.sent} key presses on screen): p50 ${result.latency.total.p50} ms, p95 ${result.latency.total.p95}, max ${result.latency.total.max}`,
          `  stages p50: to worker ${result.latency.toWorker.p50} · to finished frame ${result.latency.toFrame.p50} · drawn ${result.latency.toDrawn.p50} · on screen ${result.latency.toScreen.p50}`,
        ]
      : []),
    ...(result.stopped ? [`ended early: ${result.stopped}`] : []),
    ...result.pageErrors.map((error) => `page error: ${error}`),
  ].join('\n');
}
