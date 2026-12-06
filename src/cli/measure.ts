import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir, cpus, platform, release, totalmem } from 'node:os';
import { dirname, join } from 'node:path';
import { Diagnostic } from '../core.js';
import { serveWeb } from '../build/serve.js';
import { summarizeIntervals, type IntervalSummary } from '../web/frame-stats.js';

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
  /** Nominal frame period in milliseconds (40 for a 25 Hz PAL game). */
  period: number;
  route?: unknown[];
  /** Extra player query parameters, such as present=immediate or tier=reference. */
  query?: string;
  headed?: boolean;
  /** Stop measuring once the route has delivered this many controller polls. */
  untilPolls?: number;
  screenshot?: string;
  onProgress?: (message: string) => void;
}

interface Snapshot {
  produced: { at: number; ticks: number }[];
  drawn: number[];
  arrived: number[];
  presented: number[];
  busy: number;
  started: number;
  last: { polls: number; ticks: number; fullSyncs: number; highLevelTasks: number };
  gap?: string;
  audio: { buffers: number; underruns: number; overruns: number; seconds: number; active: boolean };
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
  drawn: IntervalSummary;
  presented: IntervalSummary;
  /** Guest clock relative to real time: 1 means full speed. */
  guestSpeed: number;
  /** Fraction of the window the machine worker spent running the machine. */
  machineBusy: number;
  audio: { buffers: number; underruns: number; overruns: number; seconds: number; active: boolean };
  progress: { polls: number; fullSyncs: number; ticks: number };
  pageErrors: string[];
  gap?: string;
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
): Promise<{ process: ChildProcess; ws: string; profile: string }> {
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
    '--window-size=1200,900',
    ...(headed ? [] : ['--headless=new']),
    'about:blank',
  ];
  const child = spawn(binary, args, { stdio: 'ignore' });
  const portFile = join(profile, 'DevToolsActivePort');
  for (let attempt = 0; attempt < 200; attempt++) {
    if (existsSync(portFile)) {
      const [port, path] = (await readFile(portFile, 'utf8')).split('\n');
      if (port && path) {
        return { process: child, ws: `ws://127.0.0.1:${port}${path}`, profile };
      }
    }
    await delay(50);
  }
  child.kill();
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
  try {
    const version = await cdp.send<{ product: string }>('Browser.getVersion');
    const { targetId } = await cdp.send<{ targetId: string }>('Target.createTarget', {
      url: 'about:blank',
    });
    const { sessionId } = await cdp.send<{ sessionId: string }>('Target.attachToTarget', {
      targetId,
      flatten: true,
    });
    const page = <T = Record<string, unknown>>(method: string, params = {}) =>
      cdp.send<T>(method, params, sessionId);
    await page('Page.enable');
    await page('Runtime.enable');
    if (options.route) {
      await page('Page.addScriptToEvaluateOnNewDocument', {
        source: `window.romStudioRoute = ${JSON.stringify(options.route)};`,
      });
    }
    const query = ['measure', ...(options.query ? [options.query] : [])].join('&');
    const url = new URL(`games/${options.game}/index.html?${query}`, web.url).href;
    await page('Page.navigate', { url });
    const evaluate = async <T>(expression: string): Promise<T> => {
      const result = await page<{
        result: { value?: T };
        exceptionDetails?: { text: string };
      }>('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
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
    const before = (await snapshot())!;
    const from = Date.now();
    options.onProgress?.(`Measuring for up to ${options.seconds} s`);
    let after = before;
    while (Date.now() - from < options.seconds * 1000) {
      await delay(250);
      after = (await snapshot())!;
      if (
        after.gap ||
        (options.untilPolls !== undefined && after.last.polls >= options.untilPolls)
      ) {
        break;
      }
    }
    const to = Date.now();
    collectErrors();
    if (options.screenshot) {
      const shot = await page<{ data: string }>('Page.captureScreenshot', { format: 'png' });
      await mkdir(dirname(options.screenshot), { recursive: true });
      await writeFile(options.screenshot, Buffer.from(shot.data, 'base64'));
    }
    const produced = after.produced.filter((frame) => frame.at >= from && frame.at <= to);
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
      window: { seconds: (to - from) / 1000, warmup: options.warmup, period: options.period },
      produced: summarizeIntervals(
        produced.map((frame) => frame.at),
        options.period,
      ),
      drawn: summarizeIntervals(within(after.drawn, from, to), options.period),
      presented: summarizeIntervals(within(after.presented, from, to), options.period),
      // 93.75 MHz functional N64 clock; other systems report 0 until they add timing.
      guestSpeed:
        first && last && wall > 0
          ? Math.round(((last.ticks - first.ticks) / 93750 / wall) * 1000) / 1000
          : 0,
      machineBusy: Math.round(((after.busy - before.busy) / (to - from)) * 1000) / 1000,
      audio: {
        buffers: after.audio.buffers - before.audio.buffers,
        underruns: after.audio.underruns - before.audio.underruns,
        overruns: after.audio.overruns - before.audio.overruns,
        seconds: Math.round((after.audio.seconds - before.audio.seconds) * 100) / 100,
        active: after.audio.active,
      },
      progress: {
        polls: after.last.polls,
        fullSyncs: after.last.fullSyncs,
        ticks: after.last.ticks,
      },
      pageErrors: errors,
      ...(after.gap ? { gap: after.gap } : {}),
    };
  } finally {
    cdp.close();
    // Wait for Chrome to exit before removing its profile; keep-alive
    // connections from the page would otherwise hold the server (and Node) open.
    const exited = new Promise((resolve) => chrome.process.once('exit', resolve));
    chrome.process.kill();
    if (!(await Promise.race([exited.then(() => true), delay(5000).then(() => false)]))) {
      chrome.process.kill('SIGKILL');
      await exited;
    }
    web.server.closeAllConnections();
    web.server.close();
    await rm(chrome.profile, { recursive: true, force: true });
  }
}

/** One readable line per frame stream. */
export function describeMeasurement(result: MeasureResult): string {
  const line = (label: string, s: IntervalSummary) =>
    `${label.padEnd(10)} ${String(s.fps).padStart(6)} fps  p50 ${s.p50} ms  p95 ${s.p95}  p99 ${s.p99}  max ${s.max}  long ${s.long}  seconds ${s.worstSecond}–${s.bestSecond}`;
  return [
    `${result.game} · ${result.browser}${result.headless ? ' (headless)' : ''} · ${result.window.seconds.toFixed(1)} s after ${result.window.warmup} s warm-up`,
    line('produced', result.produced),
    line('drawn', result.drawn),
    line('presented', result.presented),
    `guest speed ${result.guestSpeed}× · machine worker busy ${(result.machineBusy * 100).toFixed(0)}% · audio ${result.audio.seconds} s queued, ${result.audio.underruns} underruns, ${result.audio.overruns} overruns${result.audio.active ? '' : ' (inactive)'}`,
    `progress: ${result.progress.polls} polls, FullSync ${result.progress.fullSyncs}${result.gap ? ` · stopped: ${result.gap}` : ''}${result.pageErrors.length ? ` · ${result.pageErrors.length} page errors` : ''}`,
  ].join('\n');
}
