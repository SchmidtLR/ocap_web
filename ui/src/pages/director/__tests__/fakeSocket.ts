import { vi } from "vitest";
import type { Message } from "../protocol";

export const welcome: Message = {
  t: "welcome", id: "me", now: 1_000_000, hostOnline: true,
  playback: { playing: false, frame: 0, speed: 10, at: 1_000_000 },
};

/** Stands in for the browser's WebSocket. */
export class FakeSocket {
  static readonly OPEN = 1;
  static all: FakeSocket[] = [];
  static last = () => FakeSocket.all[FakeSocket.all.length - 1];
  static install(): void {
    FakeSocket.all = [];
    vi.stubGlobal("WebSocket", FakeSocket);
  }

  readyState = 0;
  closed = false;
  sent: Message[] = [];
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onclose?: () => void;

  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }

  accept(): void {
    this.readyState = FakeSocket.OPEN;
    this.onopen!();
  }

  receive(message: Message): void {
    this.onmessage!({ data: JSON.stringify(message) });
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Message);
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
  }
}
