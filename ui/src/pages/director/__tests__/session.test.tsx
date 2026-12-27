import { cleanup, fireEvent, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ViewRect } from "../../../renderers/renderer.interface";
import { MockRenderer } from "../../../renderers/mockRenderer";
import { hostToken, setHostToken } from "../hostTokens";
import type { Message, SharedView } from "../protocol";
import { SessionPlayback } from "../SessionPlayback";
import { activeSide, leftPanelVisible, setActiveSide, setLeftPanelVisible, sharedSide } from "../../recording-playback/shortcuts";
import { deathHeatmapVisible, setDeathHeatmapVisible } from "../../recording-playback/viewOptions";
import { makeManifest, unitDef } from "../../recording-playback/__tests__/testHelpers";
import { FakeSocket, welcome } from "./fakeSocket";
import { renderAt, resetBrowser, session, stubServer } from "./helpers";
import type { PlaybackEngine } from "../../../playback/engine";

let renderer: MockRenderer;
let engine: PlaybackEngine;
let loading: Promise<void>;

vi.mock("../../../renderers/leaflet/canvasLeafletRenderer", () => ({
  CanvasLeafletRenderer: vi.fn(function () { return renderer; }),
}));
vi.mock("../../recording-playback/useRenderBridge", () => ({ useRenderBridge: vi.fn() }));
vi.mock("../../recording-playback/loadRecording", () => ({
  loadRecording: async (_api: unknown, target: PlaybackEngine) => {
    await loading;
    engine = target;
    engine.loadRecording(makeManifest([unitDef(), unitDef({ id: 2, side: "EAST" })], [], 500));
    return { recordingId: "7", recordingFilename: "synthetic" };
  },
}));

const view: SharedView = {
  side: "EAST", style: 1, layers: { grid: false }, names: "none", markers: "none", projectileLabels: false,
  constructionLabels: true, transmissions: true, heatmap: true, explosions: false, trajectories: "advanced",
  trails: "off", time: "elapsed", follow: 1,
};
const camera: ViewRect = { x: 1, y: 2, w: 3, h: 4 };

beforeEach(() => {
  renderer = new MockRenderer();
  loading = Promise.resolve();
  FakeSocket.install();
  stubServer({ "GET /api/v1/operations/7": [200, { id: 7, filename: "synthetic", mission_name: "Op Alpha", world_name: "altis" }] });
  setActiveSide("WEST");
});
afterEach(() => {
  cleanup();
  resetBrowser();
  setLeftPanelVisible(true);
  setDeathHeatmapVisible(false);
});

const start = async (token: string | null, first: Message | null = welcome, mode = session.mode) => {
  FakeSocket.install(); // renderAt resets nothing, but every test starts with its own sockets
  const result = renderAt("/director/ABCDEFGH", "/director/:code", () => (
    <SessionPlayback code={session.code} mode={mode} recording={session.recording} name="Anna" token={token} />
  ));
  await waitFor(() => expect(FakeSocket.all.length).toBe(1));
  const socket = FakeSocket.last();
  socket.accept();
  if (first) socket.receive(first);
  return { ...result, socket, sent: (kind: string) => socket.sent.filter((m) => m.t === kind) };
};
const loaded = () => waitFor(() => expect(screen.queryByText(/^Loading/)).toBeNull());

describe("SessionPlayback as host", () => {
  it("reports the timeline, commands, view and map section", async () => {
    const { socket, sent, unmount } = await start("host-secret");
    await loaded();
    expect(sent("timeline")[0].timeline).toEqual({ endFrame: 500, captureDelayMs: 1000 });
    expect(sent("view")[0].view).toMatchObject({ side: "WEST", follow: null });
    expect(sent("camera").length).toBe(1);

    fireEvent.click(screen.getByTitle("Play forwards"));
    expect(sent("playback")[0].playback).toMatchObject({ playing: true, frame: 0 });
    renderer.emitForTest("camera");
    renderer.emitForTest("camera");
    await waitFor(() => expect(sent("camera").length).toBe(2));
    setActiveSide("EAST");
    expect(sent("view").pop()!.view!.side).toBe("EAST");

    socket.receive(welcome); // back after a lost connection
    unmount();
    expect(socket.closed).toBe(true);
  });

  it("continues where the viewers are after a reload", async () => {
    const show = vi.spyOn(renderer, "showViewRect");
    renderer.setMapStylesForTest([{ label: "a", available: true }, { label: "b", available: false }] as never);
    const { sent } = await start("host-secret", { ...welcome, view, camera });
    await loaded();
    expect(show).toHaveBeenCalledWith(camera);
    expect([activeSide(), engine.followTarget(), deathHeatmapVisible()]).toEqual(["EAST", 1, true]);
    expect(sent("view").pop()!.view!.style).toBe(1); // still loading here, viewers keep it

    const setStyle = vi.spyOn(renderer, "setMapStyle").mockImplementation((i) => renderer.setActiveStyleIndexForTest(i));
    renderer.setMapStylesForTest([{ label: "a", available: true }, { label: "b", available: true }] as never);
    expect(setStyle).toHaveBeenCalledWith(1);
    renderer.setActiveStyleIndexForTest(0);
    expect(sent("view").pop()!.view!.style).toBe(0);
  });

  it("offers drawing, people and the invitation", async () => {
    const drawInput = vi.spyOn(renderer, "setDrawInput");
    const strokes = vi.spyOn(renderer, "setStrokes");
    const { socket, sent } = await start("host-secret");
    await loaded();
    fireEvent.click(screen.getByTitle("Director tools"));
    expect(drawInput).toHaveBeenLastCalledWith(null);
    fireEvent.click(screen.getByRole("switch"));
    const input = drawInput.mock.lastCall![0]!;
    fireEvent.click(screen.getByLabelText("Colour 3"));
    input.start([1, 2]);
    input.end();
    expect(sent("stroke")[0].stroke).toMatchObject({ color: "#34c759", points: [1, 2] });
    fireEvent.input(screen.getByRole("slider"), { target: { value: "40" } });
    expect(strokes.mock.lastCall![1]).toBeCloseTo(0.6);
    fireEvent.click(screen.getByText("Delete all strokes"));
    expect(sent("clear").length).toBe(1);

    socket.receive({
      t: "people", hostOnline: true,
      people: [{ id: "h", name: "", host: true }, { id: "a", name: "Anna", host: false }, { id: "g", name: "", host: false }],
    });
    fireEvent.click(screen.getByTitle("Viewers"));
    expect([screen.getByText("Host"), screen.getByText("Guest")].length).toBe(2);
    fireEvent.click(screen.getAllByText("Remove")[0]);
    expect(sent("kick")).toEqual([{ t: "kick", id: "a" }]);

    fireEvent.click(screen.getByTitle("Invite"));
    const link = screen.getByLabelText<HTMLInputElement>("Invite");
    expect(link.value).toBe(`${window.location.origin}/director/ABCDEFGH`);
    expect(screen.getByText(/only works on this computer/)).toBeTruthy();
    fireEvent.click(screen.getByText("End session"));
    fireEvent.click(screen.getByText("End for everyone?"));
    expect(sent("end").length).toBe(1);
  });

  it("copies the invitation with and without the clipboard API", async () => {
    await start("host-secret");
    await loaded();
    fireEvent.click(screen.getByTitle("Invite"));
    const command = vi.fn();
    Object.assign(document, { execCommand: command });
    fireEvent.click(screen.getByText("Copy link"));
    expect(command).toHaveBeenCalledWith("copy");
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { clipboard: { writeText } }));
    await waitFor(() => screen.getByText("Copy link"), { timeout: 3000 });
    fireEvent.click(screen.getByText("Copy link"));
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining("/director/ABCDEFGH"));
  });

  it("keeps the selected side when nobody is followed", async () => {
    await start("host-secret", { ...welcome, view: { ...view, follow: null } });
    await loaded();
    expect([activeSide(), engine.followTarget()]).toEqual(["EAST", null]);
  });

  it("closes the panel", async () => {
    await start("host-secret");
    await loaded();
    fireEvent.click(screen.getByText("Panel").closest("button")!);
    expect(leftPanelVisible()).toBe(false);
  });

  it("returns to the overview", async () => {
    await start("host-secret");
    fireEvent.click(screen.getByTitle("Back to overview"));
    expect((await screen.findByTestId("elsewhere")).textContent).toBe("/director");
  });
});

describe("SessionPlayback in Watch2Gether mode", () => {
  const people = [{ id: "h", name: "Lead", host: true }, { id: "me", name: "Anna", host: false }];

  it("lets a guest control playback and their own map only", async () => {
    const still = vi.spyOn(renderer, "disableInteraction");
    const { socket, sent } = await start(null, welcome, "together");
    await loaded();
    expect(still).not.toHaveBeenCalled();
    expect(leftPanelVisible()).toBe(true);
    expect(screen.getByText("Everyone controls")).toBeTruthy();
    expect([screen.queryByTitle("Director tools"), screen.queryByTitle("Invite")]).toEqual([null, null]);
    expect(screen.getByTitle("View Settings")).toBeTruthy();
    expect(sent("timeline").length).toBe(1);

    fireEvent.click(screen.getByTitle("Play forwards"));
    expect(sent("playback")[0].playback).toMatchObject({ playing: true });
    renderer.emitForTest("camera");
    setActiveSide("EAST");
    expect([...sent("view"), ...sent("camera")]).toEqual([]);

    socket.receive({ t: "people", people, hostOnline: false });
    expect(screen.queryByRole("status")).toBeNull(); // the others go on without the creator
    fireEvent.click(screen.getByTitle("Participants"));
    expect(screen.getByTitle("Participants").textContent).toBe("2");
    expect(screen.getByText("Lead · Creator")).toBeTruthy();
    expect(screen.queryByText("Remove")).toBeNull();
    socket.receive({ t: "kicked" });
    expect(screen.getByRole("alert").textContent).toBe("You were removed from the session.");
  });

  it("leaves the creator the invitation and removing people", async () => {
    const { socket, sent } = await start("host-secret", welcome, "together");
    await loaded();
    expect([screen.queryByTitle("Director tools"), sent("view").length]).toEqual([null, 0]);
    expect(screen.getByTitle("Invite")).toBeTruthy();
    socket.receive({ t: "people", people, hostOnline: true });
    fireEvent.click(screen.getByTitle("Participants"));
    fireEvent.click(screen.getByText("Remove"));
    expect(sent("kick")).toEqual([{ t: "kick", id: "me" }]);
  });
});

describe("SessionPlayback as viewer", () => {
  it("follows the host and keeps its own settings", async () => {
    const still = vi.spyOn(renderer, "disableInteraction");
    const show = vi.spyOn(renderer, "showViewRect");
    const { socket, sent, unmount } = await start(null);
    await loaded();
    expect(still).toHaveBeenCalledOnce();
    expect(screen.queryByTitle("Invite")).toBeNull();
    expect(leftPanelVisible()).toBe(false);

    window.dispatchEvent(new Event("resize"));
    expect(show).not.toHaveBeenCalled();
    socket.receive({ t: "view", view });
    socket.receive({ t: "camera", camera });
    socket.receive({ t: "playback", playback: { playing: false, frame: 42, speed: 5, at: 0 } });
    expect([sharedSide(), activeSide(), engine.followTarget(), deathHeatmapVisible()]).toEqual(["EAST", "WEST", 1, true]);
    expect([renderer.nameDisplayMode(), renderer.markerDisplayMode(), renderer.layerVisibility().grid]).toEqual(["none", "none", false]);
    expect([engine.currentFrame(), engine.playbackSpeed()]).toEqual([42, 5]);
    window.dispatchEvent(new Event("resize"));
    expect(show.mock.calls).toEqual([[camera], [camera]]);

    expect(screen.queryByRole("status")).toBeNull();
    socket.receive({ t: "people", people: [], hostOnline: false });
    expect(screen.getByRole("status").textContent).toContain("The host is not connected");
    socket.onclose!();
    expect(screen.getByRole("status").textContent).toContain("reconnecting");
    expect([...sent("view"), ...sent("camera"), ...sent("timeline"), ...sent("playback")]).toEqual([]);

    unmount();
    expect([sharedSide(), deathHeatmapVisible(), leftPanelVisible()]).toEqual([null, false, true]);
  });

  it("toggles the panel", async () => {
    await start(null);
    await loaded();
    fireEvent.click(screen.getByText("Panel").closest("button")!);
    expect(leftPanelVisible()).toBe(true);
  });

  it.each([
    ["ended", "The session has ended."],
    ["kicked", "The host removed you from the session."],
    ["full", "The session is full."],
    ["unauthorized", "Your sign-in has expired."],
  ])("explains %s", async (kind, text) => {
    setHostToken(session.code, "host-secret");
    const { socket } = await start(null);
    socket.receive({ t: kind });
    expect(screen.getByRole("alert").textContent).toBe(text);
    expect(hostToken(session.code)).toBe(kind === "ended" ? null : "host-secret");
  });

  it("offers a reload when the recording cannot be loaded", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    loading = Promise.reject(new Error("broken"));
    await start(null);
    const reload = vi.fn();
    const button = await screen.findByText("Reload");
    vi.stubGlobal("location", { ...window.location, reload });
    fireEvent.click(button);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("does not touch the page when it is left while loading", async () => {
    let finish!: () => void;
    loading = new Promise((resolve) => { finish = resolve; });
    const still = vi.spyOn(renderer, "disableInteraction");
    const { unmount } = await start(null, null);
    unmount();
    finish();
    await new Promise((r) => setTimeout(r, 20));
    expect(still).not.toHaveBeenCalled();
  });
});
