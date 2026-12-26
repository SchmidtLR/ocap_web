import { createEffect, createSignal, onCleanup, untrack } from "solid-js";
import type { Accessor, Setter } from "solid-js";
import type { TimeMode } from "../../playback/time";
import type { MapRenderer } from "../../renderers/renderer.interface";
import type { RenderLayer } from "../../renderers/renderer.types";
import { activeSide, setActiveSide, setSharedSide } from "../recording-playback/shortcuts";
import {
  constructionLabelsVisible, deathHeatmapVisible, explosionsVisible, setConstructionLabelsVisible,
  setDeathHeatmapVisible, setExplosionsVisible, setTrailMode, setTrajectoryMode, setTransmissionsVisible,
  trailMode, trajectoryMode, transmissionsVisible,
} from "../recording-playback/viewOptions";
import type { Connection } from "./connection";
import type { SharedView } from "./protocol";
import type { SyncedEngine } from "./syncedEngine";

const CAMERA_INTERVAL_MS = 80;

interface Shared {
  engine: SyncedEngine;
  renderer: MapRenderer;
  connection: Connection;
  timeMode: Accessor<TimeMode>;
  setTimeMode: Setter<TimeMode>;
}

/**
 * Remembers the view options, which outlive the page, and returns a function
 * that restores them: a viewer's own settings survive the host's.
 */
function keepViewOptions(): () => void {
  const labels = constructionLabelsVisible();
  const transmissions = transmissionsVisible();
  const heatmap = deathHeatmapVisible();
  const explosions = explosionsVisible();
  const trajectories = trajectoryMode();
  const trails = trailMode();
  return () => {
    setConstructionLabelsVisible(labels);
    setTransmissionsVisible(transmissions);
    setDeathHeatmapVisible(heatmap);
    setExplosionsVisible(explosions);
    setTrajectoryMode(trajectories);
    setTrailMode(trails);
  };
}

/** Applies a view to this browser. */
function show(view: SharedView, { engine, renderer, setTimeMode }: Shared): void {
  for (const [layer, visible] of Object.entries(view.layers)) {
    if (renderer.layerVisibility()[layer] !== visible) renderer.setLayerVisible(layer as RenderLayer, visible);
  }
  if (renderer.nameDisplayMode() !== view.names) renderer.setNameDisplayMode(view.names);
  if (renderer.markerDisplayMode() !== view.markers) renderer.setMarkerDisplayMode(view.markers);
  if (renderer.projectileLabelsVisible() !== view.projectileLabels) renderer.setProjectileLabelsVisible(view.projectileLabels);
  setConstructionLabelsVisible(view.constructionLabels);
  setTransmissionsVisible(view.transmissions);
  setDeathHeatmapVisible(view.heatmap);
  setExplosionsVisible(view.explosions);
  setTrajectoryMode(view.trajectories);
  setTrailMode(view.trails);
  setTimeMode(view.time);
  if (!engine.canControl) {
    setSharedSide(view.side);
    engine.showFollowed(view.follow);
  }
}

/**
 * Switches the map style once it is available. MapLibre maps load their styles
 * one after another, so this depends on mapStyles().
 */
function followStyle(wanted: Accessor<number | undefined>, renderer: MapRenderer): void {
  createEffect(() => {
    const style = wanted();
    if (style === undefined || !renderer.mapStyles()[style]?.available) return;
    if (renderer.activeStyleIndex() !== style) untrack(() => renderer.setMapStyle(style));
  });
}

/** Host: reports map section and view. Call it once everything is loaded. */
export function publishView(shared: Shared): void {
  const { engine, renderer, connection, timeMode } = shared;

  // A host who reloads continues where the viewers are.
  const previous = untrack(connection.view);
  const camera = untrack(connection.camera);
  if (previous) {
    untrack(() => show(previous, shared));
    setActiveSide(previous.side);
    if (previous.follow !== null) engine.followEntity(previous.follow);
  }
  if (camera) renderer.showViewRect(camera);
  const [restoreStyle, setRestoreStyle] = createSignal(previous?.style);
  followStyle(restoreStyle, renderer);
  createEffect(() => {
    if (restoreStyle() !== undefined && renderer.activeStyleIndex() === restoreStyle()) setRestoreStyle(undefined);
  });

  let timer = 0;
  const sendCamera = () => {
    timer = 0;
    connection.send({ t: "camera", camera: renderer.getViewRect() });
  };
  const onCamera = () => {
    if (!timer) timer = window.setTimeout(sendCamera, CAMERA_INTERVAL_MS);
  };
  renderer.on("camera", onCamera);
  onCleanup(() => {
    clearTimeout(timer);
    renderer.off("camera", onCamera);
  });

  createEffect(() => {
    const view: SharedView = {
      side: activeSide(),
      style: restoreStyle() ?? renderer.activeStyleIndex(),
      layers: { ...renderer.layerVisibility() },
      names: renderer.nameDisplayMode(),
      markers: renderer.markerDisplayMode(),
      projectileLabels: renderer.projectileLabelsVisible(),
      constructionLabels: constructionLabelsVisible(),
      transmissions: transmissionsVisible(),
      heatmap: deathHeatmapVisible(),
      explosions: explosionsVisible(),
      trajectories: trajectoryMode(),
      trails: trailMode(),
      time: timeMode(),
      follow: engine.followTarget(),
    };
    // After every reconnect as well, or the server would keep an old state.
    if (connection.status() !== "online") return;
    connection.send({ t: "view", view });
    untrack(sendCamera);
  });
}

/** Viewer: takes over map section and view. */
export function followView(shared: Shared): void {
  const { renderer, connection } = shared;
  onCleanup(untrack(keepViewOptions));
  createEffect(() => {
    const view = connection.view();
    if (view) untrack(() => show(view, shared));
  });
  followStyle(() => connection.view()?.style, renderer);

  createEffect(() => {
    const camera = connection.camera();
    if (camera) untrack(() => renderer.showViewRect(camera));
  });
  const onResize = () => {
    const camera = connection.camera();
    if (camera) renderer.showViewRect(camera);
  };
  window.addEventListener("resize", onResize);
  onCleanup(() => {
    window.removeEventListener("resize", onResize);
    setSharedSide(null);
  });
}
