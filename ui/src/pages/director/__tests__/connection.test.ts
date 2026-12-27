import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, setAuthToken, type ApiClient } from "../../../data/apiClient";
import { Connection } from "../connection";
import type { Message } from "../protocol";
import { FakeSocket, welcome } from "./fakeSocket";

const getDirectorSession = vi.fn();
const api = { getDirectorSession, getDirectorSocketUrl: (code: string) => `ws://test/${code}` } as unknown as ApiClient;
let open: Connection[] = [];

const connect = (token: string | null = null, together = false) => {
  const connection = new Connection(api, "ABC", "Anna", token, together);
  open.push(connection);
  const socket = FakeSocket.last();
  socket.accept();
  return { connection, socket };
};

beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.install();
  getDirectorSession.mockReset().mockResolvedValue({});
});
afterEach(() => {
  open.forEach((connection) => connection.close());
  open = [];
  setAuthToken(null);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Connection", () => {
  it("introduces itself, takes over the state and measures the clock", () => {
    setAuthToken("synthetic-login");
    const { connection, socket } = connect("host");
    expect(socket.url).toBe("ws://test/ABC");
    expect(socket.sent[0]).toEqual({ t: "hello", name: "Anna", token: "host", auth: "synthetic-login" });
    expect(connection.send({ t: "clear" })).toBe(false);

    const camera = { x: 1, y: 2, w: 3, h: 4 };
    socket.receive({ ...welcome, hostOnline: undefined, camera, view: { side: "EAST" } as Message["view"] });
    expect([connection.status(), connection.hostOnline(), connection.camera()]).toEqual(["online", false, camera]);
    expect(connection.view()).toEqual({ side: "EAST" });
    expect(connection.playback()).toEqual(welcome.playback);
    vi.advanceTimersByTime(700);
    const pings = socket.sent.filter((m) => m.t === "ping");
    expect(pings.length).toBe(5);
    socket.receive({ t: "pong", c: pings[4].c, now: 9_000_000 });
    expect(Math.abs(connection.clock.now() - 9_000_000)).toBeLessThan(200);
    expect(connection.send({ t: "clear" })).toBe(true);
  });

  it("follows every kind of change", () => {
    const { connection, socket } = connect();
    socket.receive(welcome);
    const playback = { playing: true, frame: 5, speed: 2, at: 1 };
    socket.receive({ t: "playback", playback });
    socket.receive({ t: "camera", camera: { x: 9, y: 9, w: 9, h: 9 } });
    socket.receive({ t: "view", view: { side: "GUER" } as Message["view"] });
    socket.receive({ t: "people", people: [{ id: "1", name: "Anna", host: false }], hostOnline: true });
    socket.receive({ t: "stroke", stroke: { id: "a", color: "#ffffff", points: [1, 2] } });
    socket.receive({ t: "denied" });
    expect(connection.playback()).toEqual(playback);
    expect(connection.camera()?.x).toBe(9);
    expect(connection.view()?.side).toBe("GUER");
    expect([connection.people().length, connection.hostOnline(), connection.drawing.strokes().length]).toEqual([1, true, 1]);
    socket.receive({ t: "people" });
    expect([connection.people(), connection.hostOnline()]).toEqual([[], false]);
  });

  it("ends up with the last state when several people press at once", () => {
    const { connection, socket } = connect(null, true);
    const at = (frame: number) => ({ playing: false, frame, speed: 10, at: 0 });
    const frame = () => connection.playback()!.frame;
    socket.receive(welcome);
    connection.sendPlayback(at(10));
    connection.sendPlayback(at(20));
    socket.receive({ t: "playback", id: "me", playback: at(10) }); // would move the timeline back
    socket.receive({ t: "playback", id: "other", playback: at(99) }); // before one's own second command
    expect(frame()).toBe(0);
    socket.receive({ t: "playback", id: "me", playback: at(20) });
    expect(frame()).toBe(20);
    socket.receive({ t: "playback", id: "other", playback: at(50) });
    expect(frame()).toBe(50);

    connection.sendPlayback(at(60));
    socket.receive(welcome); // the answer was lost with the connection
    socket.receive({ t: "playback", id: "other", playback: at(70) });
    expect(frame()).toBe(70);
  });

  it("waits for no confirmation in Director mode", () => {
    const { connection, socket } = connect("host");
    connection.sendPlayback(welcome.playback!); // not connected yet
    socket.receive(welcome);
    connection.sendPlayback(welcome.playback!);
    socket.receive({ t: "playback", playback: { ...welcome.playback!, frame: 5 } });
    expect(connection.playback()!.frame).toBe(5);
  });

  it.each(["ended", "kicked", "full", "unauthorized"] as const)("stays away after %s", async (reason) => {
    const { connection, socket } = connect();
    socket.receive({ t: reason });
    expect([connection.status(), socket.closed]).toEqual([reason, true]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.all.length).toBe(1);
  });

  it("reconnects while the session exists", async () => {
    const { connection, socket } = connect();
    socket.receive(welcome);
    getDirectorSession.mockRejectedValueOnce(new TypeError("offline"));
    socket.onclose!();
    expect(connection.status()).toBe("connecting");
    await vi.advanceTimersByTimeAsync(500);
    expect(FakeSocket.all.length).toBe(2);
    socket.receive({ t: "kicked" }); // a late message of the old socket
    socket.onclose!();
    expect(connection.status()).toBe("connecting");

    getDirectorSession.mockRejectedValueOnce(new ApiError("gone", 404, "Not Found"));
    FakeSocket.last().onclose!();
    await vi.advanceTimersByTimeAsync(10_000);
    expect([connection.status(), FakeSocket.all.length]).toEqual(["ended", 2]);
  });

  it("gives up on a silent connection", async () => {
    const { connection, socket } = connect();
    socket.receive(welcome);
    await vi.advanceTimersByTimeAsync(21_000);
    expect(socket.closed).toBe(true);
    expect([connection.status(), FakeSocket.all.length]).toEqual(["connecting", 2]);
  });

  it("does not come back after close", async () => {
    const { connection, socket } = connect();
    let answer!: (value: object) => void;
    getDirectorSession.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    socket.onclose!();
    connection.close();
    answer({});
    await vi.advanceTimersByTimeAsync(10_000);
    expect(FakeSocket.all.length).toBe(1);
  });

  it("disconnects when the page is left and reloads when it returns", () => {
    const { socket } = connect();
    window.dispatchEvent(new Event("pagehide"));
    expect(socket.closed).toBe(true);
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    const show = (persisted: boolean) => window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted }));
    show(false);
    expect(reload).not.toHaveBeenCalled();
    show(true);
    expect(reload).toHaveBeenCalledOnce();
  });
});
