import L from "leaflet";
import type { ArmaCoord } from "../../utils/coordinates";
import type { DrawInput, DrawnStroke } from "../renderer.interface";
import { strokeWidth } from "./strokeWidth";

const PANE = "drawing";
/** Shorter movements add no point. */
const MIN_STEP_PX = 3;

/** The strokes of a Director session, and the mouse input the host draws them with. */
export class DrawingLayer {
  private readonly pane: HTMLElement;
  private readonly svg: L.SVG;
  private readonly container: HTMLElement;
  private readonly lines = new Map<string, { line: L.Polyline; count: number }>();
  private input: DrawInput | null = null;
  private last: { x: number; y: number } | null = null;

  constructor(
    private readonly map: L.Map,
    private readonly toLatLng: (point: ArmaCoord) => L.LatLng,
    private readonly toArma: (latlng: L.LatLng) => ArmaCoord,
  ) {
    this.container = map.getContainer();
    this.pane = map.createPane(PANE);
    this.pane.style.zIndex = "590"; // below markers and units
    this.pane.style.pointerEvents = "none";
    this.svg = L.svg({ pane: PANE, padding: 0.5 });
    map.on("zoomend", this.onZoom);
  }

  show(strokes: readonly DrawnStroke[], opacity: number): void {
    this.pane.style.opacity = String(opacity);
    const ids = new Set(strokes.map((stroke) => stroke.id));
    for (const [id, { line }] of this.lines) {
      if (ids.has(id)) continue;
      line.remove();
      this.lines.delete(id);
    }
    for (const { id, color, points } of strokes) {
      const known = this.lines.get(id);
      if (known?.count === points.length) continue;
      const latLngs: L.LatLng[] = [];
      for (let i = 0; i < points.length; i += 2) latLngs.push(this.toLatLng([points[i], points[i + 1]]));
      if (latLngs.length === 1) latLngs.push(latLngs[0]); // a single click becomes a dot
      if (known) {
        known.line.setLatLngs(latLngs);
        known.count = points.length;
        continue;
      }
      const line = L.polyline(latLngs, {
        pane: PANE, renderer: this.svg, interactive: false, color, weight: this.width(), opacity: 1,
      }).addTo(this.map);
      this.lines.set(id, { line, count: points.length });
    }
  }

  setInput(input: DrawInput | null): void {
    if (!input) this.finish();
    if (Boolean(input) !== Boolean(this.input)) {
      const listen = input ? "addEventListener" : "removeEventListener";
      // In the capture phase, or Leaflet would pan the map while drawing.
      this.container[listen]("pointerdown", this.onDown as EventListener, true);
      this.container[listen]("mousedown", this.onDown as EventListener, true);
      this.container[listen]("click", this.onClick as EventListener, true);
      this.container[listen]("contextmenu", this.onContextMenu as EventListener, true);
      window[listen]("keydown", this.onKey as EventListener);
      window[listen]("keyup", this.onKey as EventListener);
      this.container.classList.remove("ocap-drawing");
    }
    this.input = input;
  }

  dispose(): void {
    this.setInput(null);
    this.map.off("zoomend", this.onZoom);
    for (const { line } of this.lines.values()) line.remove();
    this.lines.clear();
    this.svg.remove();
  }

  private width(): number {
    const x = (meters: number) => this.map.latLngToContainerPoint(this.toLatLng([meters, 0])).x;
    return strokeWidth(Math.abs(x(10000) - x(0)) / 10000);
  }

  private readonly onZoom = () => {
    const weight = this.width();
    for (const { line } of this.lines.values()) line.setStyle({ weight });
  };

  private readonly onKey = (event: KeyboardEvent) => {
    this.container.classList.toggle("ocap-drawing", event.ctrlKey);
  };

  private readonly onDown = (event: MouseEvent) => {
    if (event.button !== 0 || !event.ctrlKey || (event.target as Element).closest(".leaflet-control")) return;
    event.stopPropagation();
    if (event.type !== "mousedown") return;
    event.preventDefault();
    this.finish();
    this.last = { x: event.clientX, y: event.clientY };
    window.addEventListener("mousemove", this.onMove);
    window.addEventListener("mouseup", this.finish);
    window.addEventListener("blur", this.finish);
    this.input?.start(this.toArma(this.map.mouseEventToLatLng(event)));
  };

  private readonly onMove = (event: MouseEvent) => {
    if (!(event.buttons & 1)) {
      this.finish(); // released outside the window
      return;
    }
    if (!this.last || Math.hypot(event.clientX - this.last.x, event.clientY - this.last.y) < MIN_STEP_PX) return;
    this.last = { x: event.clientX, y: event.clientY };
    this.input?.extend(this.toArma(this.map.mouseEventToLatLng(event)));
  };

  private readonly finish = () => {
    if (!this.last) return;
    this.last = null;
    window.removeEventListener("mousemove", this.onMove);
    window.removeEventListener("mouseup", this.finish);
    window.removeEventListener("blur", this.finish);
    this.input?.end();
  };

  /** The click after a stroke must not select anything on the map. */
  private readonly onClick = (event: MouseEvent) => {
    if (event.ctrlKey) event.stopPropagation();
  };

  private readonly onContextMenu = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (!this.last) this.input?.undo(); // on a Mac, Ctrl + left click opens a context menu too
  };
}
