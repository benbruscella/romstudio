/** Browser output only. Sound comes from the system's generated PCM, never
 * replacement tunes or UI-triggered game effects. No audio before a gesture. */
export class BrowserAudio {
  private context: AudioContext | undefined;
  private readonly sources = new Set<AudioBufferSourceNode>();
  private next = 0;
  /** Seconds of audio to queue ahead after a restart. Starts small to keep
   * sound close to the picture and grows after each underrun, so a host with
   * jittery scheduling settles on a lead that covers it. */
  private lead = 0.06;
  private static readonly maximumLead = 0.16;
  /** Playback health: `underruns` counts queued audio that arrived after the
   * previous buffer had finished (an audible gap); `overruns` counts restarts
   * because far more than the lead was already queued. */
  readonly stats = { buffers: 0, underruns: 0, overruns: 0, seconds: 0, lead: 0.06 };
  /** `headroomSeconds`: how far past the lead the queue may run before it
   * restarts. A player that runs ahead of wall time on purpose (N64 load
   * banking) must pass its largest early margin, or its sound is cut. */
  constructor(private readonly headroomSeconds = 0.15) {}
  get active(): boolean {
    return this.context?.state === 'running';
  }
  get sampleRate(): number {
    return this.context?.sampleRate ?? 44100;
  }
  async resume(): Promise<void> {
    this.context ??= new AudioContext({ latencyHint: 'interactive' });
    await this.context.resume();
  }
  stop(): void {
    for (const source of this.sources) {
      source.stop();
      source.disconnect();
    }
    this.sources.clear();
    this.next = 0;
  }
  queue(samples: Float32Array, channels: 1 | 2 = 1): void {
    const context = this.context;
    if (!context || context.state !== 'running' || !samples.length) {
      return;
    }
    const now = context.currentTime,
      limit = this.lead + this.headroomSeconds;
    if (this.next < now || this.next > now + limit) {
      if (this.next > now + limit) {
        this.stats.overruns++;
      } else if (this.next > 0) {
        this.stats.underruns++;
        this.lead = Math.min(BrowserAudio.maximumLead, this.lead + 0.02);
        this.stats.lead = this.lead;
      }
      this.stop();
      this.next = now + this.lead;
    }
    const frames = Math.floor(samples.length / channels);
    const buffer = context.createBuffer(channels, frames, context.sampleRate);
    for (let channel = 0; channel < channels; channel++) {
      const values = new Float32Array(frames);
      for (let frame = 0; frame < frames; frame++) {
        values[frame] = samples[frame * channels + channel]!;
      }
      buffer.copyToChannel(values, channel);
    }
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    this.sources.add(source);
    source.onended = () => {
      source.disconnect();
      this.sources.delete(source);
    };
    source.start(this.next);
    this.next += frames / context.sampleRate;
    this.stats.buffers++;
    this.stats.seconds += frames / context.sampleRate;
  }
}
