import L from "leaflet";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DrawInput } from "../../renderer.interface";
import { DrawingLayer } from "../drawingLayer";

let map: L.Map;
let layer: DrawingLayer;
let input: { [K in keyof DrawInput]: ReturnType<typeof vi.fn> };

beforeEach(() => {
  const container = document.createElement("div");
  document.body.append(container);
  map = L.map(container, { crs: L.CRS.Simple, minZoom: -5, zoomAnimation: false, fadeAnimation: false }).setView([0, 0], 0);
  layer = new DrawingLayer(map, ([x, y]) => L.latLng(y, x), (ll) => [ll.lng, ll.lat]);
  input = { start: vi.fn(), extend: vi.fn(), end: vi.fn(), undo: vi.fn() };
});

afterEach(() => {
  layer.dispose();
  map.remove();
  document.body.innerHTML = "";
});

const lines = () => {
  const found: L.Polyline[] = [];
  map.eachLayer((l) => { if (l instanceof L.Polyline) found.push(l); });
  return found;
};
const mouse = (type: string, init: MouseEventInit = {}, target: EventTarget = map.getContainer()) => {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, ctrlKey: true, buttons: 1, ...init });
  target.dispatchEvent(event);
  return event;
};

describe("DrawingLayer", () => {
  it("adds, extends, rescales and removes strokes", () => {
    const pane = map.getPane("drawing")!;
    layer.show([{ id: "a", color: "#ff0000", points: [1, 2] }, { id: "b", color: "#00ff00", points: [0, 0, 5, 5] }], 0.4);
    expect(pane.style.opacity).toBe("0.4");
    const [a, b] = lines();
    expect((a.getLatLngs() as L.LatLng[]).length).toBe(2); // a dot
    layer.show([{ id: "a", color: "#ff0000", points: [1, 2, 3, 4, 5, 6] }], 1);
    expect(lines()).toEqual([a]);
    expect(b).not.toBe(a);
    expect((a.getLatLngs() as L.LatLng[]).length).toBe(3);
    layer.show([{ id: "a", color: "#ff0000", points: [1, 2, 3, 4, 5, 6] }], 1);

    const before = a.options.weight;
    map.setZoom(-3, { animate: false });
    expect(a.options.weight).toBeLessThan(before!);
    layer.dispose();
    expect(lines()).toEqual([]);
  });

  it("draws with Ctrl and the left button", () => {
    layer.setInput(input as unknown as DrawInput);
    mouse("mousedown", { ctrlKey: false });
    mouse("mousedown", { button: 2 });
    mouse("pointerdown");
    expect(input.start).not.toHaveBeenCalled();

    expect(mouse("mousedown", { clientX: 10, clientY: 10 }).defaultPrevented).toBe(true);
    expect(input.start).toHaveBeenCalledOnce();
    mouse("mousemove", { clientX: 11, clientY: 10 }, window);
    expect(input.extend).not.toHaveBeenCalled();
    mouse("mousemove", { clientX: 20, clientY: 10 }, window);
    expect(input.extend).toHaveBeenCalledOnce();
    mouse("contextmenu");
    expect(input.undo).not.toHaveBeenCalled(); // Ctrl + click on a Mac
    mouse("mouseup", {}, window);
    mouse("mousemove", { clientX: 40, clientY: 10 }, window);
    expect([input.extend.mock.calls.length, input.end.mock.calls.length]).toEqual([1, 1]);

    mouse("mousedown");
    mouse("mousemove", { buttons: 0 }, window);
    expect(input.end).toHaveBeenCalledTimes(2);
    expect(mouse("contextmenu").defaultPrevented).toBe(true);
    expect(input.undo).toHaveBeenCalledOnce();
  });

  it("keeps clicks after a stroke off the map, and shows the cursor", () => {
    const clicked = vi.fn();
    const child = document.createElement("i");
    map.getContainer().append(child);
    child.addEventListener("click", clicked);
    layer.setInput(input as unknown as DrawInput);
    mouse("click", {}, child);
    expect(clicked).not.toHaveBeenCalled();
    mouse("click", { ctrlKey: false }, child);
    expect(clicked).toHaveBeenCalledOnce();

    const cursor = () => map.getContainer().classList.contains("ocap-drawing");
    window.dispatchEvent(new KeyboardEvent("keydown", { ctrlKey: true }));
    expect(cursor()).toBe(true);
    window.dispatchEvent(new KeyboardEvent("keyup", { ctrlKey: false }));
    expect(cursor()).toBe(false);

    layer.setInput(null);
    mouse("mousedown");
    expect(input.start).not.toHaveBeenCalled();
  });
});
