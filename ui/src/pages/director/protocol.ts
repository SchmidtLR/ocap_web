import type { Side } from "../../data/types";
import type { TimeMode } from "../../playback/time";
import type { ViewRect } from "../../renderers/renderer.interface";
import type { TrailMode, TrajectoryMode } from "../recording-playback/viewOptions";

// Counterpart of internal/director/session.go.

/** `frame` was shown at the server time `at` (ms). */
export interface Playback {
  playing: boolean;
  frame: number;
  speed: number;
  /** Absent while playing forwards. */
  reverse?: boolean;
  at: number;
}

export interface Person {
  id: string;
  name: string;
  host: boolean;
}

/** The view everyone takes over from the host. The server only passes it on. */
export interface SharedView {
  side: Side;
  style: number;
  layers: Record<string, boolean>;
  names: "players" | "all" | "none";
  markers: "all" | "noLabels" | "none";
  projectileLabels: boolean;
  constructionLabels: boolean;
  transmissions: boolean;
  heatmap: boolean;
  explosions: boolean;
  trajectories: TrajectoryMode;
  trails: TrailMode;
  time: TimeMode;
  follow: number | null;
}

/** A drawn stroke: x and y alternate, in Arma metres. */
export interface Stroke {
  id: string;
  color: string;
  points: number[];
}

export interface Message {
  t: string;
  /** With a playback in Watch2Gether mode: who sent the command. */
  id?: string;
  name?: string;
  token?: string;
  auth?: string;
  c?: number;
  now?: number;
  host?: boolean;
  hostOnline?: boolean;
  timeline?: { endFrame: number; captureDelayMs: number };
  playback?: Playback;
  camera?: ViewRect;
  view?: SharedView;
  people?: Person[];
  stroke?: Stroke;
  strokes?: Stroke[];
  fade?: number;
}
