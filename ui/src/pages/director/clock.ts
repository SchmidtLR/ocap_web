/**
 * Estimates the server's clock from ping replies. Every browser derives the
 * same playback position from it, however wrong its own clock is.
 */
export class ServerClock {
  private samples: Array<{ offset: number; rtt: number }> = [];
  private offset = 0;

  constructor(private readonly local: () => number = () => performance.timeOrigin + performance.now()) {}

  localNow(): number {
    return this.local();
  }

  now(): number {
    return this.local() + this.offset;
  }

  /** First rough estimate, without measuring the round trip. */
  init(serverNow: number): void {
    this.samples = [];
    this.offset = serverNow - this.local();
  }

  /** The reply to a ping sent at the local time `sentAt`. */
  sample(sentAt: number, serverNow: number): void {
    const received = this.local();
    const rtt = received - sentAt;
    this.samples.push({ offset: serverNow - (sentAt + received) / 2, rtt });
    if (this.samples.length > 8) this.samples.shift();
    // The fastest reply carries the smallest error.
    this.offset = this.samples.reduce((best, s) => (s.rtt < best.rtt ? s : best)).offset;
  }
}
