import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Manifest } from "../../../data/types";
import type { MapRenderer } from "../../../renderers/renderer.interface";
import { PlaybackEngine } from "../../../playback/engine";
import { ServerClock } from "../clock";
import type { Playback } from "../protocol";
import { SyncedEngine } from "../syncedEngine";

const manifest = {
  version: 0, worldName: "x", missionName: "x", endFrame: 1000, chunkSize: 1000, captureDelayMs: 1000,
  chunkCount: 1, entities: [], events: [], markers: [], times: [],
} as unknown as Manifest;

const last = (sent: Playback[]) => sent[sent.length - 1];
let now = 0;
let frames = new Map<number, FrameRequestCallback>();
let nextId = 1;
const tick = () => {
  const run = frames;
  frames = new Map();
  for (const f of run.values()) f(0);
};

afterEach(() => {
  vi.unstubAllGlobals();
});
beforeEach(() => {
  now = 50_000;
  frames.clear();
  vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => {
    frames.set(nextId, f);
    return nextId++;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
});

function engine(canControl: boolean) {
  const renderer = { setView: vi.fn(), getZoom: () => 1 } as unknown as MapRenderer;
  const e = new SyncedEngine(renderer, canControl, () => now);
  e.loadRecording(manifest);
  const sent: Playback[] = [];
  e.onCommand = (p) => sent.push(p);
  return { e, sent };
}

describe("SyncedEngine", () => {
  it("keeps host and viewer on the same frame", () => {
    const host = engine(true);
    const viewer = engine(false);
    host.e.setSpeed(20);
    host.e.seekTo(100);
    host.e.play();
    now += 300; // message on its way
    viewer.e.apply(last(host.sent));
    now += 1700;
    tick();
    expect(host.e.isPlaying()).toBe(true);
    expect(host.e.currentFrame()).toBe(140);
    expect(viewer.e.currentFrame()).toBe(140);

    host.e.setSpeed(5);
    viewer.e.apply(last(host.sent));
    now += 2000;
    host.e.pause();
    viewer.e.apply(last(host.sent));
    expect(last(host.sent)).toMatchObject({ playing: false, frame: 150, speed: 5 });
    expect([host.e.currentFrame(), viewer.e.currentFrame()]).toEqual([150, 150]);
    expect(viewer.e.isPlaying()).toBe(false);
  });

  it("catches up what a throttled background tab missed", () => {
    const { e } = engine(true);
    e.play();
    now += 30_000;
    tick();
    expect(e.currentFrame()).toBe(300);
  });

  it("ignores commands from viewers", () => {
    const { e, sent } = engine(false);
    e.play();
    e.seekTo(500);
    e.setSpeed(60);
    e.followEntity(1);
    expect(sent).toEqual([]);
    expect([e.isPlaying(), e.currentFrame(), e.playbackSpeed(), e.followTarget()]).toEqual([false, 0, 10, null]);
  });

  it("plays backwards, changes direction and stops at the start", () => {
    const host = engine(true);
    const viewer = engine(false);
    const sync = () => viewer.e.apply(last(host.sent));
    const frames = () => [host.e.currentFrame(), viewer.e.currentFrame()];
    host.e.seekTo(500);
    host.e.play();
    sync();
    now += 5000;
    tick();
    expect(frames()).toEqual([550, 550]);

    host.e.play(true);
    sync();
    now += 10_000;
    tick();
    expect(frames()).toEqual([450, 450]);
    host.e.setSpeed(20);
    sync();
    now += 5000;
    host.e.pause();
    sync();
    expect(frames()).toEqual([350, 350]);

    host.e.togglePlayPause(); // resumes in the same direction
    expect(last(host.sent)).toMatchObject({ playing: true, reverse: true, frame: 350 });
    sync();
    now += 60_000;
    tick();
    expect([...frames(), host.e.isPlaying(), viewer.e.isPlaying()]).toEqual([0, 0, false, false]);
    host.e.togglePlayPause(); // from the start it can only go forward
    sync();
    now += 1000;
    tick();
    expect(frames()).toEqual([20, 20]);
  });

  it("stops at the end and starts again after seeking back", () => {
    const host = engine(true);
    const viewer = engine(false);
    host.e.setSpeed(60);
    host.e.play();
    viewer.e.apply(last(host.sent));
    now += 60_000;
    tick();
    expect([host.e.currentFrame(), host.e.isPlaying(), viewer.e.currentFrame(), viewer.e.isPlaying()]).toEqual([1000, false, 1000, false]);
    host.e.seekTo(10);
    viewer.e.apply(last(host.sent));
    now += 5000;
    expect(viewer.e.expectedFrame()).toBe(10);
    host.e.play();
    viewer.e.apply(last(host.sent));
    expect(viewer.e.isPlaying()).toBe(true);
  });
});

describe("SyncedEngine camera", () => {
  it("moves only the host's own map", () => {
    const host = engine(true).e;
    const viewer = engine(false).e;
    const pan = vi.spyOn(PlaybackEngine.prototype, "panToEntity");
    const panTo = vi.spyOn(PlaybackEngine.prototype, "panToPosition");
    for (const e of [viewer, host]) {
      e.panToEntity(1);
      e.panToPosition([1, 2]);
      e.unfollowEntity();
    }
    expect([pan.mock.calls.length, panTo.mock.calls.length]).toEqual([1, 1]);
    host.followEntity(5);
    viewer.showFollowed(5);
    viewer.unfollowEntity();
    expect([host.followTarget(), viewer.followTarget()]).toEqual([5, 5]);
  });

  it("does not report a play or pause that changes nothing", () => {
    const { e, sent } = engine(true);
    e.pause();
    e.play(true);
    expect(sent).toEqual([]);
    e.play();
    e.play();
    expect(sent.length).toBe(1);
  });
});

describe("ServerClock", () => {
  it("trusts the fastest sample", () => {
    let local = 1000;
    const clock = new ServerClock(() => local);
    clock.init(6000);
    local = 1400; // 400 ms round trip, delayed on one side
    clock.sample(1000, 6050);
    local = 1420;
    clock.sample(1400, 6410); // 20 ms round trip, true offset 5000
    expect(clock.now()).toBe(6420);
    for (let i = 0; i < 8; i++) clock.sample(1320, 6370); // old samples make room
    expect(clock.now()).toBe(6420);
  });
});
