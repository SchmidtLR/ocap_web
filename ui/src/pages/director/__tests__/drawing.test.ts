import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { strokeWidth } from "../../../renderers/leaflet/strokeWidth";
import { Drawing } from "../drawing";
import type { Message } from "../protocol";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function pair() {
  const viewer = new Drawing(() => true);
  const sent: Message[] = [];
  const host = new Drawing((m) => {
    sent.push(m);
    viewer.receive(JSON.parse(JSON.stringify(m)) as Message);
    return true;
  });
  return { host, viewer, sent };
}

describe("Drawing", () => {
  it("sends strokes to viewers in batches", () => {
    const { host, viewer, sent } = pair();
    host.setActive(true);
    host.start([1.23, 2]);
    host.extend([3, 4]);
    vi.advanceTimersByTime(60);
    expect(sent.length).toBe(1);
    host.extend([5, 6]);
    host.end();
    host.setColor("#0a84ff");
    host.start([7, 8]);
    host.end();
    expect(host.strokes().map((k) => [k.color, k.points])).toEqual([["#ff3b30", [1.2, 2, 3, 4, 5, 6]], ["#0a84ff", [7, 8]]]);
    expect(viewer.strokes()).toEqual(host.strokes());
    host.undo();
    expect(viewer.strokes().length).toBe(1);
    host.setFade(2);
    vi.advanceTimersByTime(60);
    expect(viewer.fade()).toBe(0.8);
    host.clear();
    expect(viewer.strokes()).toEqual([]);
  });

  it("changes nothing while switched off", () => {
    const { host, sent } = pair();
    host.setActive(true);
    host.start([1, 2]);
    host.end();
    host.setActive(false);
    sent.length = 0;
    host.start([3, 4]);
    host.extend([5, 6]);
    host.end();
    host.undo();
    host.clear();
    host.setFade(0.5);
    vi.advanceTimersByTime(60);
    expect(sent).toEqual([]);
    expect([host.strokes().length, host.fade()]).toEqual([1, 0]);
  });

  it("stops at the limit and takes over the server's state after a lost connection", () => {
    const { host } = pair();
    host.setActive(true);
    host.receive({ t: "welcome", strokes: [{ id: "a", color: "#ffffff", points: Array<number>(79_998).fill(0) }] });
    host.start([1, 1]);
    host.extend([2, 2]);
    host.end();
    expect(host.full()).toBe(true);
    expect(host.strokes()[1].points).toEqual([1, 1]);
    host.receive({ t: "welcome" });
    expect(host.strokes()).toEqual([]);
  });
});

describe("Drawing limits", () => {
  it("refuses a stroke too many until one is removed", () => {
    const { host } = pair();
    host.setActive(true);
    host.receive({ t: "welcome", fade: 0.3, strokes: Array.from({ length: 500 }, (_, i) => ({ id: `${i}`, color: "#ffffff", points: [0, 0] })) });
    expect(host.fade()).toBe(0.3);
    host.start([1, 1]);
    expect([host.full(), host.strokes().length]).toEqual([true, 500]);
    host.undo();
    expect([host.full(), host.strokes().length]).toEqual([false, 499]);
  });

  it("keeps the drawing when a change cannot be sent", () => {
    const offline = new Drawing(() => false);
    offline.setActive(true);
    offline.receive({ t: "welcome", strokes: [{ id: "a", color: "#ffffff", points: [0, 0] }] });
    offline.undo();
    offline.clear();
    expect(offline.strokes().length).toBe(1);
    expect(offline.receive({ t: "people" })).toBe(false);
    offline.receive({ t: "fade" });
    expect(offline.fade()).toBe(0);
  });
});

describe("strokeWidth", () => {
  it("grows with the zoom up to its limit", () => {
    expect([0.01, 0.4, 5].map(strokeWidth)).toEqual([3, 6, 9]);
  });
});
