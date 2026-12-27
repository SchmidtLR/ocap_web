import type { JSX } from "solid-js";
import { render } from "@solidjs/testing-library";
import { Route, Router, useLocation } from "@solidjs/router";
import { vi } from "vitest";
import { AuthProvider } from "../../../hooks/useAuth";
import { CustomizeProvider } from "../../../hooks/useCustomize";
import { I18nProvider } from "../../../hooks/useLocale";
import { setAuthToken, type DirectorMode } from "../../../data/apiClient";

/** A status with a JSON body, or a function that answers itself. */
export type Answer = [number, unknown?] | ((init: RequestInit) => [number, unknown?]);

export const session = { code: "ABCDEFGH", mode: "director" as DirectorMode, recording: { id: 7, missionName: "Op Alpha", worldName: "altis" } };

/** Answers "METHOD /path"; everything else fails like an unreachable server. */
export function stubServer(routes: Record<string, Answer>) {
  const calls: string[] = [];
  const all: Record<string, Answer> = {
    "GET /api/v1/customize": [200, { directorEnabled: true }],
    "GET /api/v1/auth/config": [200, { mode: "public" }],
    ...routes,
  };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const key = `${init.method ?? "GET"} ${url}`;
    calls.push(key);
    const answer = all[key];
    if (!answer) throw new TypeError(`offline: ${key}`);
    const [status, body] = typeof answer === "function" ? answer(init) : answer;
    return new Response(status === 204 ? null : JSON.stringify(body ?? {}), { status });
  }));
  return { calls, routes: all };
}

export function signIn(role: "admin" | "viewer", steamName?: string): Record<string, Answer> {
  setAuthToken("synthetic-login");
  return { "GET /api/v1/auth/me": [200, { authenticated: true, role, steamName }] };
}

/** Renders a page at `path`; every other address shows its own path. */
export function renderAt(path: string, pattern: string, page: () => JSX.Element) {
  window.history.pushState({}, "", path);
  return render(() => (
    <Router root={(p) => (
      <I18nProvider locale="en"><CustomizeProvider><AuthProvider>{p.children}</AuthProvider></CustomizeProvider></I18nProvider>
    )}>
      <Route path={pattern} component={page} />
      <Route path="*" component={() => <p data-testid="elsewhere">{useLocation().pathname}</p>} />
    </Router>
  ));
}

export function resetBrowser(): void {
  setAuthToken(null);
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.pushState({}, "", "/");
}
