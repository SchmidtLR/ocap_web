import { batch, createSignal } from "solid-js";
import { ApiError, getAuthToken, type ApiClient } from "../../data/apiClient";
import type { ViewRect } from "../../renderers/renderer.interface";
import { ServerClock } from "./clock";
import { Drawing } from "./drawing";
import type { Message, Person, Playback, SharedView } from "./protocol";

export type Status = "connecting" | "online" | "ended" | "kicked" | "full" | "unauthorized";

const PING_INTERVAL_MS = 5000;
/** Without an answer for this long the connection counts as dead. */
const SILENCE_MS = 15000;

/** The connection to a session. It reconnects by itself. */
export class Connection {
  readonly clock = new ServerClock();

  private readonly statusSignal = createSignal<Status>("connecting");
  private readonly peopleSignal = createSignal<Person[]>([]);
  private readonly hostOnlineSignal = createSignal(true);
  private readonly playbackSignal = createSignal<Playback | null>(null);
  private readonly cameraSignal = createSignal<ViewRect | null>(null);
  private readonly viewSignal = createSignal<SharedView | null>(null);

  readonly status = this.statusSignal[0];
  readonly people = this.peopleSignal[0];
  readonly hostOnline = this.hostOnlineSignal[0];
  /** The last state from the server, not the host's own commands. */
  readonly playback = this.playbackSignal[0];
  readonly camera = this.cameraSignal[0];
  readonly view = this.viewSignal[0];

  readonly drawing = new Drawing((message) => this.send(message));

  private socket: WebSocket | null = null;
  private retryTimer = 0;
  private pingTimer = 0;
  private attempts = 0;
  private lastMessage = 0;
  private closed = false;
  private id = "";
  /** Own playback commands in Watch2Gether mode the server has not confirmed yet. */
  private unconfirmed = 0;

  constructor(
    private readonly api: ApiClient,
    private readonly code: string,
    private readonly name: string,
    private readonly token: string | null,
    private readonly together = false,
  ) {
    // Browsers keep pages left behind in memory, connection included. A host
    // who is long gone would still count as present.
    window.addEventListener("pagehide", this.onHide);
    window.addEventListener("pageshow", this.onShow);
    this.open();
  }

  private readonly onHide = () => this.disconnect();
  private readonly onShow = (event: PageTransitionEvent) => {
    if (event.persisted) window.location.reload();
  };

  /** Returns false while there is no connection. */
  send(message: Message): boolean {
    if (this.socket?.readyState !== WebSocket.OPEN || this.status() !== "online") return false;
    this.socket.send(JSON.stringify(message));
    return true;
  }

  /** Reports one's own playback command. */
  sendPlayback(playback: Playback): void {
    if (this.send({ t: "playback", playback }) && this.together) this.unconfirmed++;
  }

  close(): void {
    this.closed = true;
    window.removeEventListener("pagehide", this.onHide);
    window.removeEventListener("pageshow", this.onShow);
    this.disconnect();
  }

  private disconnect(): void {
    clearTimeout(this.retryTimer);
    clearInterval(this.pingTimer);
    const socket = this.socket;
    this.socket = null;
    socket?.close();
  }

  private open(): void {
    const socket = new WebSocket(this.api.getDirectorSocketUrl(this.code));
    this.socket = socket;
    socket.onopen = () => {
      this.lastMessage = this.clock.localNow();
      socket.send(JSON.stringify({
        t: "hello", name: this.name, token: this.token ?? "", auth: getAuthToken() ?? "",
      }));
      clearInterval(this.pingTimer);
      this.pingTimer = window.setInterval(() => this.ping(), PING_INTERVAL_MS);
    };
    socket.onmessage = (event) => {
      if (this.socket === socket) this.receive(JSON.parse(event.data as string) as Message);
    };
    socket.onclose = () => {
      if (this.socket === socket) void this.reconnect();
    };
  }

  private ping(): void {
    if (this.clock.localNow() - this.lastMessage > SILENCE_MS) {
      const socket = this.socket;
      this.socket = null; // onclose can take very long on a dead network
      socket?.close();
      void this.reconnect();
      return;
    }
    this.send({ t: "ping", c: this.clock.localNow() });
  }

  private async reconnect(): Promise<void> {
    clearInterval(this.pingTimer);
    clearTimeout(this.retryTimer);
    if (this.status() !== "connecting" && this.status() !== "online") return;
    this.statusSignal[1]("connecting");
    try {
      await this.api.getDirectorSession(this.code); // an expired login leaves for the login page
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        this.statusSignal[1]("ended");
        return;
      }
      // The server cannot be reached right now, keep trying.
    }
    if (this.closed) return;
    this.retryTimer = window.setTimeout(() => this.open(), Math.min(5000, 500 * 2 ** this.attempts++));
  }

  private receive(message: Message): void {
    this.lastMessage = this.clock.localNow();
    this.drawing.receive(message);
    switch (message.t) {
      case "welcome":
        this.attempts = 0;
        this.id = message.id!;
        this.unconfirmed = 0;
        this.clock.init(message.now!);
        batch(() => {
          this.statusSignal[1]("online");
          this.hostOnlineSignal[1](message.hostOnline ?? false);
          if (message.camera) this.cameraSignal[1](message.camera);
          if (message.view) this.viewSignal[1](message.view);
          this.playbackSignal[1](message.playback!);
        });
        for (let i = 0; i < 5; i++) window.setTimeout(() => this.ping(), i * 150);
        break;
      case "pong":
        this.clock.sample(message.c!, message.now!);
        break;
      case "playback":
        if (this.together && message.id === this.id) this.unconfirmed--;
        // One's own command reaches the server after this one and then counts.
        if (this.unconfirmed > 0) break;
        this.playbackSignal[1](message.playback!);
        break;
      case "camera":
        this.cameraSignal[1](message.camera!);
        break;
      case "view":
        this.viewSignal[1](message.view!);
        break;
      case "people":
        batch(() => {
          this.peopleSignal[1](message.people ?? []);
          this.hostOnlineSignal[1](message.hostOnline ?? false);
        });
        break;
      case "ended":
      case "kicked":
      case "full":
      case "unauthorized":
        this.statusSignal[1](message.t);
        this.close();
        break;
    }
  }
}
