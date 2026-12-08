import { N64Display } from '../display.js';
import { renderN64ColorImage } from '../render.js';
import { replayRdpFrame } from '../rdp-stream.js';
import type { N64InputMark, N64RdpReply, N64RdpRequest } from './protocol.js';

/** Play tier: draws streamed graphics tasks with the same software RDP, on
 * a private RDRAM mirror, in parallel with the machine worker. Several of
 * these workers each draw one horizontal band of every task. */
const port = globalThis as unknown as {
  onmessage: (event: MessageEvent<N64RdpRequest>) => void;
  postMessage(message: N64RdpReply, transfer?: Transferable[]): void;
};
let display: N64Display | undefined,
  ram: Uint8Array = new Uint8Array(0),
  height = 0,
  band = { top: 0, bottom: 0 },
  generation = -1,
  finished = false,
  tasks = 0;
// Measured input marks wait here until a task finishes a picture.
let marks: N64InputMark[] = [];

port.onmessage = ({ data }) => {
  try {
    if (data.type === 'init') {
      generation = data.generation;
      tasks = 0;
      marks = [];
      ram = data.ram;
      height = data.height;
      display = new N64Display(
        ram,
        () => 0,
        () => {
          finished = true;
        },
      );
      display.restore(data.display);
      // Streamed tasks are already throttled by the machine's frozen-RDP hold,
      // and the worker never receives DPC_STATUS writes to thaw itself.
      display.write(12, 4);
      band = data.band;
      display.setBand(band.top, band.bottom);
      return;
    }
    if (data.generation !== generation || !display) {
      return;
    }
    const began = performance.now();
    finished = false;
    tasks++;
    if (data.marks) {
      marks.push(...data.marks);
    }
    replayRdpFrame(data.frame, display, ram);
    display.commands.length = 0;
    display.fills.length = 0;
    display.triangles.length = 0;
    display.texture.loads.length = 0;
    if (finished) {
      const bottom = Math.min(band.bottom, height),
        pixels = renderN64ColorImage(ram, display.colorImage, height, band.top, bottom);
      const drawn = marks.length ? marks.splice(0) : undefined;
      port.postMessage(
        {
          type: 'drawn',
          generation,
          pixels,
          width: display.colorImage.width,
          top: band.top,
          busy: performance.now() - began,
          ...(drawn ? { marks: drawn } : {}),
        },
        [pixels.buffer as ArrayBuffer],
      );
    } else {
      port.postMessage({ type: 'drawn', generation, busy: performance.now() - began });
    }
  } catch (error) {
    const image = display?.colorImage;
    port.postMessage({
      type: 'error',
      generation,
      detail: `RDP worker, task ${tasks}: ${(error as Error).message}${image ? ` (color image format ${image.format}, size ${image.size}, width ${image.width}, address ${image.address})` : ''}`,
    });
  }
};
