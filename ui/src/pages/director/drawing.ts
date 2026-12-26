import { batch, createSignal } from "solid-js";
import type { DrawInput } from "../../renderers/renderer.interface";
import type { ArmaCoord } from "../../utils/coordinates";
import type { Message, Stroke } from "./protocol";

export const COLORS = ["#ff3b30", "#ffcc00", "#34c759", "#0a84ff", "#ffffff", "#000000"];
export const MAX_FADE = 0.8;
const SEND_INTERVAL_MS = 50;
/** Counterparts: internal/director. */
const MAX_STROKES = 500;
const MAX_COORDS = 80_000;

const round = (value: number) => Math.round(value * 10) / 10;

/** The drawing of a session. Only the host changes it, everyone else receives it. */
export class Drawing implements DrawInput {
  private readonly strokesSignal = createSignal<readonly Stroke[]>([]);
  private readonly fadeSignal = createSignal(0);
  private readonly activeSignal = createSignal(false);
  private readonly colorSignal = createSignal(COLORS[0]);
  private readonly fullSignal = createSignal(false);

  readonly strokes = this.strokesSignal[0];
  readonly fade = this.fadeSignal[0];
  /** While this is off, nothing about the drawing can be changed. */
  readonly active = this.activeSignal[0];
  readonly setActive = this.activeSignal[1];
  readonly color = this.colorSignal[0];
  readonly setColor = this.colorSignal[1];
  /** The last stroke did not fit in completely. */
  readonly full = this.fullSignal[0];

  private current: Stroke | null = null;
  private unsent: number[] = [];
  private fadeUnsent = false;
  private timer = 0;

  /** `send` returns false while there is no connection. */
  constructor(private readonly send: (message: Message) => boolean) {}

  /** Returns false when the message is not about the drawing. */
  receive(message: Message): boolean {
    switch (message.t) {
      case "welcome":
        // A stroke interrupted by a lost connection is not continued.
        this.current = null;
        this.unsent = [];
        batch(() => {
          this.strokesSignal[1](message.strokes ?? []);
          this.fadeSignal[1](message.fade ?? 0);
        });
        return true;
      case "stroke":
        this.add(message.stroke!);
        return true;
      case "undo":
        this.remove(message.id!);
        return true;
      case "clear":
        this.strokesSignal[1]([]);
        return true;
      case "fade":
        this.fadeSignal[1](message.fade ?? 0);
        return true;
    }
    return false;
  }

  start(point: ArmaCoord): void {
    if (!this.active()) return;
    if (this.strokes().length >= MAX_STROKES) {
      this.fullSignal[1](true);
      return;
    }
    const id = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, "0")).join("");
    this.current = { id, color: this.color(), points: [] };
    this.extend(point);
  }

  extend([x, y]: ArmaCoord): void {
    if (!this.current) return;
    const used = this.strokes().reduce((sum, stroke) => sum + stroke.points.length, 0);
    if (used + 2 > MAX_COORDS) {
      this.fullSignal[1](true);
      this.end();
      return;
    }
    const points = [round(x), round(y)];
    this.add({ ...this.current, points });
    this.unsent.push(...points);
    this.schedule();
  }

  end(): void {
    this.flush();
    this.current = null;
  }

  undo(): void {
    const last = this.strokes().slice(-1)[0] as Stroke | undefined;
    if (!this.active() || !last || !this.send({ t: "undo", id: last.id })) return;
    this.remove(last.id);
  }

  clear(): void {
    if (!this.active() || !this.send({ t: "clear" })) return;
    this.fullSignal[1](false);
    this.strokesSignal[1]([]);
  }

  setFade(value: number): void {
    if (!this.active()) return;
    this.fadeSignal[1](Math.max(0, Math.min(MAX_FADE, value)));
    this.fadeUnsent = true;
    this.schedule();
  }

  private schedule(): void {
    if (!this.timer) this.timer = window.setTimeout(() => this.flush(), SEND_INTERVAL_MS);
  }

  private flush(): void {
    clearTimeout(this.timer);
    this.timer = 0;
    if (this.current && this.unsent.length) {
      this.send({ t: "stroke", stroke: { ...this.current, points: this.unsent } });
      this.unsent = [];
    }
    if (this.fadeUnsent) {
      this.fadeUnsent = false;
      this.send({ t: "fade", fade: this.fade() });
    }
  }

  private add({ id, color, points }: Stroke): void {
    this.strokesSignal[1]((strokes) => {
      const i = strokes.findIndex((stroke) => stroke.id === id);
      if (i < 0) return [...strokes, { id, color, points }];
      const next = [...strokes];
      next[i] = { id, color, points: [...strokes[i].points, ...points] };
      return next;
    });
  }

  private remove(id: string): void {
    this.fullSignal[1](false);
    this.strokesSignal[1]((strokes) => strokes.filter((stroke) => stroke.id !== id));
  }
}
