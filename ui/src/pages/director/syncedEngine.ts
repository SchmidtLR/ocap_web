import { PlaybackEngine } from "../../playback/engine";
import type { MapRenderer } from "../../renderers/renderer.interface";
import type { Playback } from "./protocol";

/**
 * Playback that follows the shared server clock.
 *
 * For those in control, the host or in Watch2Gether mode everyone, the controls
 * change the state and report it through `onCommand`. For viewers the same
 * commands do nothing, only `apply` counts. All derive the current frame from the
 * same anchor: the replay then keeps running for everyone while the tab of whoever
 * controls it is in the background and throttled.
 */
export class SyncedEngine extends PlaybackEngine {
  onCommand: ((state: Playback) => void) | null = null;
  private anchor: Playback = { playing: false, frame: 0, speed: 10, reverse: false, at: 0 };

  constructor(
    renderer: MapRenderer,
    readonly canControl: boolean,
    private readonly now: () => number,
  ) {
    super(renderer);
  }

  /** The frame everyone should see at this moment. */
  expectedFrame(): number {
    const { playing, frame, speed, reverse, at } = this.anchor;
    const elapsed = playing ? Math.max(0, this.now() - at) : 0;
    const steps = (elapsed / this.captureDelayMs()) * speed;
    return Math.max(0, Math.min(reverse ? frame - steps : frame + steps, this.endFrame()));
  }

  /** The whole frame for it, which stays until the next one is reached in either direction. */
  private shownFrame(): number {
    return this.anchor.playing && this.anchor.reverse ? Math.ceil(this.expectedFrame()) : Math.floor(this.expectedFrame());
  }

  /** Takes over the state from the server. */
  apply(state: Playback): void {
    this.anchor = { ...state };
    super.setSpeed(state.speed);
    const target = this.shownFrame();
    if (!state.playing || (state.reverse ? target <= 0 : target >= this.endFrame())) super.pause();
    if (target !== this.currentFrame()) super.seekTo(target);
    // Kept while paused too, so a host who reloads resumes in the same direction.
    this._setReverse(state.reverse ?? false);
    if (state.playing) super.play(state.reverse ?? false);
  }

  override play(reverse = this.reverse()): void {
    if (!this.canControl) return;
    const before = this.currentFrame();
    const wasPlaying = this.isPlaying();
    const wasReverse = this.reverse();
    const frame = wasPlaying ? this.expectedFrame() : before;
    super.play(reverse);
    if (this.isPlaying() && (!wasPlaying || wasReverse !== this.reverse())) {
      this.commit({ playing: true, reverse, frame });
    }
  }

  override pause(): void {
    if (!this.canControl || !this.isPlaying()) return;
    const frame = this.shownFrame();
    super.pause();
    this.commit({ playing: false, frame });
    if (frame !== this.currentFrame()) super.seekTo(frame);
  }

  override seekTo(frame: number): void {
    if (!this.canControl) return;
    const target = Math.max(0, Math.min(Math.round(frame), this.endFrame()));
    this.commit({ frame: target });
    super.seekTo(target);
  }

  override setSpeed(speed: number): void {
    if (!this.canControl) return;
    this.commit({ speed });
    super.setSpeed(speed);
  }

  // Viewers see the host's map section; their own map never moves by itself.

  override panToEntity(id: number): void {
    if (this.canControl) super.panToEntity(id);
  }

  override panToPosition(pos: [number, number]): void {
    if (this.canControl) super.panToPosition(pos);
  }

  override followEntity(id: number): void {
    if (this.canControl) super.followEntity(id);
  }

  override unfollowEntity(): void {
    if (this.canControl) super.unfollowEntity();
  }

  /** Shows viewers whom the host follows. */
  showFollowed(id: number | null): void {
    this._setFollowTarget(id);
  }

  protected override cameraFollows(): boolean {
    return this.canControl;
  }

  protected override framesToAdvance(): number {
    return this.shownFrame() - this.currentFrame();
  }

  private commit(change: Partial<Playback>): void {
    this.anchor = {
      playing: this.isPlaying(),
      speed: this.playbackSpeed(),
      reverse: this.reverse(),
      frame: this.expectedFrame(),
      ...change,
      at: this.now(),
    };
    this.onCommand?.(this.anchor);
  }
}
