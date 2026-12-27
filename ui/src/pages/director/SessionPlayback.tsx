import { createEffect, createSignal, Match, onCleanup, onMount, Show, Switch, untrack } from "solid-js";
import type { JSX } from "solid-js";
import { ApiClient, type DirectorSession } from "../../data/apiClient";
import type { WorldConfig } from "../../data/types";
import { EngineProvider } from "../../hooks/useEngine";
import { useI18n } from "../../hooks/useLocale";
import { RendererProvider } from "../../hooks/useRenderer";
import { MarkerManager } from "../../playback/markerManager";
import { formatElapsedTime, type TimeMode } from "../../playback/time";
import { CanvasLeafletRenderer } from "../../renderers/leaflet/canvasLeafletRenderer";
import loadingStyles from "../LoadingTransition.module.css";
import { loadBookmarks } from "../recording-playback/bookmarks";
import { BottomBar } from "../recording-playback/components/BottomBar";
import { CounterDisplay } from "../recording-playback/components/CounterDisplay";
import { FollowIndicator } from "../recording-playback/components/FollowIndicator";
import { Hint } from "../recording-playback/components/Hint";
import { MapContainer } from "../recording-playback/components/MapContainer";
import { MapControls } from "../recording-playback/components/MapControls";
import { SidePanel } from "../recording-playback/components/SidePanel";
import { ViewSettings } from "../recording-playback/components/ViewSettings";
import { loadRecording } from "../recording-playback/loadRecording";
import {
  activePanelTab, leftPanelVisible, registerShortcuts, setActivePanelTab, setLeftPanelVisible, unregisterShortcuts,
} from "../recording-playback/shortcuts";
import { useRenderBridge } from "../recording-playback/useRenderBridge";
import { Connection } from "./connection";
import styles from "./Director.module.css";
import { forgetHostToken } from "./hostTokens";
import { SessionBar } from "./SessionBar";
import { Notice } from "./SessionPage";
import { followView, publishView } from "./sharedView";
import { SyncedEngine } from "./syncedEngine";

const nothing = () => {};
const never = () => false;
const none = () => null;

/** The playback of a session, for everyone in either mode. */
export function SessionPlayback(props: {
  code: string;
  mode: DirectorSession["mode"];
  recording: DirectorSession["recording"];
  name: string;
  token: string | null;
}): JSX.Element {
  const { t } = useI18n();
  const { code, mode, recording, name, token } = untrack(() => ({ ...props }));
  const isHost = token !== null;
  const together = mode === "together";
  /** Uses playback and map directly instead of following the host. */
  const inControl = isHost || together;

  const api = new ApiClient();
  const connection = new Connection(api, code, name, token, together);
  const renderer = new CanvasLeafletRenderer();
  const engine = new SyncedEngine(renderer, inControl, () => connection.clock.now());
  const markers = new MarkerManager(renderer);
  const [world, setWorld] = createSignal<WorldConfig>();
  const [ready, setReady] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  const [timeMode, setTimeMode] = createSignal<TimeMode>("elapsed");
  let disposed = false;

  const panelWasVisible = untrack(leftPanelVisible);
  setLeftPanelVisible(inControl);
  useRenderBridge(engine, renderer, markers, timeMode);

  onMount(() => {
    void (async () => {
      const result = await loadRecording(api, engine, markers, await api.getRecording(String(recording.id)), setWorld);
      const hidden = await api.getMarkerBlacklist(result.recordingId).catch(() => []);
      if (disposed) return;
      markers.setBlacklist(new Set(hidden));
      if (inControl) loadBookmarks(result.recordingFilename);
      else renderer.disableInteraction();
      registerShortcuts(engine);
      setReady(true);
    })().catch((error: unknown) => {
      console.error("Failed to load recording:", error);
      setFailed(true);
    });
  });

  engine.onCommand = (playback) => connection.sendPlayback(playback);

  const online = () => ready() && connection.status() === "online";

  // After every reconnect too: the server may have been restarted in between.
  createEffect(() => {
    if (inControl && online()) {
      connection.send({ t: "timeline", timeline: { endFrame: engine.endFrame(), captureDelayMs: engine.captureDelayMs() } });
    }
  });

  createEffect(() => {
    const playback = connection.playback();
    if (ready() && playback) untrack(() => engine.apply(playback));
  });

  const [viewStarted, setViewStarted] = createSignal(false);
  createEffect(() => {
    if (online()) setViewStarted(true);
  });
  createEffect(() => {
    // In Watch2Gether mode everyone has a map and view settings of their own.
    if (!viewStarted() || together) return;
    const shared = { engine, renderer, connection, timeMode, setTimeMode };
    untrack(() => (isHost ? publishView : followView)(shared));
  });

  createEffect(() => {
    if (ready()) renderer.setStrokes(connection.drawing.strokes(), 1 - connection.drawing.fade());
  });
  createEffect(() => {
    renderer.setDrawInput(isHost && !together && online() && connection.drawing.active() ? connection.drawing : null);
  });

  createEffect(() => {
    if (connection.status() === "ended") forgetHostToken(code);
  });

  onCleanup(() => {
    disposed = true;
    connection.close();
    unregisterShortcuts();
    loadBookmarks(null);
    markers.clear();
    engine.dispose();
    renderer.dispose();
    setLeftPanelVisible(panelWasVisible);
  });

  const banner = () => {
    if (connection.status() === "connecting" && ready()) return t("director_reconnecting");
    if (!inControl && !connection.hostOnline()) return t("director_host_away");
    return null;
  };

  return (
    <Switch>
      <Match when={failed()}><Notice text={t("load_failed")} retry /></Match>
      <Match when={connection.status() === "ended"}><Notice text={t("director_ended")} /></Match>
      <Match when={connection.status() === "kicked"}><Notice text={t(together ? "director_kicked_together" : "director_kicked")} /></Match>
      <Match when={connection.status() === "full"}><Notice text={t("director_full")} retry /></Match>
      <Match when={connection.status() === "unauthorized"}><Notice text={t("director_unauthorized")} retry /></Match>
      <Match when={true}>
        <EngineProvider engine={engine}>
          <RendererProvider renderer={renderer}>
            <MapContainer renderer={renderer} worldConfig={world()} />
            <SessionBar
              code={code}
              missionName={recording.missionName}
              subtitle={`${recording.worldName} · ${formatElapsedTime(engine.endFrame(), engine.captureDelayMs())}`}
              isHost={isHost}
              together={together}
              connection={connection}
              viewSettings={<ViewSettings timeMode={timeMode} onTimeMode={setTimeMode} worldConfig={world} />}
            />
            <SidePanel
              visible={leftPanelVisible}
              onToggle={() => setLeftPanelVisible((visible) => !visible)}
              activeTab={activePanelTab}
              onTabChange={setActivePanelTab}
              onSeek={(frame) => engine.seekTo(frame)}
            />
            <BottomBar
              session={inControl ? "host" : "viewer"}
              panelOpen={leftPanelVisible}
              onTogglePanel={() => setLeftPanelVisible((visible) => !visible)}
              timeMode={timeMode}
              // Sessions play the whole recording: a focus range only sets where they start.
              focusRange={none}
              editingFocus={never}
              focusDraft={none}
              onDraftChange={nothing}
              showFullTimeline={never}
              onToggleFullTimeline={nothing}
              constrainToFocus={never}
              isAdmin={never}
              onStartFocusEdit={nothing}
              onSetIn={nothing}
              onSetOut={nothing}
              onClearFocus={nothing}
              onCancelFocus={nothing}
              onSaveFocus={nothing}
            />
            <Show when={inControl}><MapControls /></Show>
            <CounterDisplay />
            <FollowIndicator readOnly={!inControl} />
            <Hint />
            <Show when={banner()}>
              {(text) => <div class={styles.banner} role="status">{text()}</div>}
            </Show>
            <Show when={!ready()}>
              <div class={loadingStyles.loadingScreen}>
                <div class={loadingStyles.loadingContent}>
                  <div class={loadingStyles.loadingTitle}>{t("loading_mission")} {recording.missionName}</div>
                  <div class={loadingStyles.loadingSubtitle}>{recording.worldName}</div>
                  <div class={loadingStyles.loadingBarTrack}><div class={loadingStyles.loadingBarFill} /></div>
                </div>
              </div>
            </Show>
          </RendererProvider>
        </EngineProvider>
      </Match>
    </Switch>
  );
}
