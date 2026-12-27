import { cleanup, fireEvent, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DashboardNav } from "../../../components/DashboardNav";
import type { DirectorMode } from "../../../data/apiClient";
import { DirectorPage } from "../DirectorPage";
import { hostToken, setHostToken, setViewerName, viewerName } from "../hostTokens";
import { SessionPage } from "../SessionPage";
import { WatchTogetherButton } from "../WatchTogetherButton";
import { renderAt, resetBrowser, session, signIn, stubServer } from "./helpers";

vi.mock("../SessionPlayback", () => ({
  SessionPlayback: (props: object) => <p data-testid="playback">{JSON.stringify(props)}</p>,
}));

const API = "/api/v1/director/sessions";
const hosted = { ...session, hostToken: "host-secret", viewers: 3, created: "2026-01-01T00:00:00Z" };

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  resetBrowser();
});

describe("DirectorPage", () => {
  const open = () => renderAt("/director", "/director", DirectorPage);

  it("joins by code", async () => {
    stubServer({});
    open();
    fireEvent.click(await screen.findByText("Join"));
    expect(screen.getByTestId("director-page")).toBeTruthy();
    fireEvent.input(screen.getByLabelText("Code"), { target: { value: " abc " } });
    fireEvent.click(screen.getByText("Join"));
    expect((await screen.findByTestId("elsewhere")).textContent).toBe("/director/ABC");
  });

  it("lists own sessions, forgets ended ones and ends one after a second click", async () => {
    for (const code of ["ABCDEFGH", "GONE", "UNKNOWN"]) setHostToken(code, "host-secret");
    let token: string | null = null;
    const server = stubServer({
      [`GET ${API}/ABCDEFGH`]: [200, session],
      [`GET ${API}/GONE`]: [404, { error: "session_not_found" }],
      [`DELETE ${API}/ABCDEFGH`]: (init) => {
        token = new Headers(init.headers).get("X-Director-Token");
        server.routes[`GET ${API}/ABCDEFGH`] = [404, {}];
        return [204];
      },
    });
    open();
    await screen.findByText("Op Alpha");
    expect(screen.getByText("Your sessions")).toBeTruthy();
    expect([hostToken("GONE"), hostToken("UNKNOWN")]).toEqual([null, "host-secret"]);

    fireEvent.click(screen.getByText("End"));
    expect(token).toBeNull();
    fireEvent.click(screen.getByText("End for everyone?"));
    await waitFor(() => expect(screen.queryByText("Op Alpha")).toBeNull());
    expect([token, hostToken("ABCDEFGH")]).toEqual(["host-secret", null]);
  });

  it("forgets the first click on End after a while", async () => {
    setHostToken("ABCDEFGH", "host-secret");
    stubServer({ [`GET ${API}/ABCDEFGH`]: [200, session] });
    open();
    const button = await screen.findByText("End");
    vi.useFakeTimers();
    fireEvent.click(button);
    vi.advanceTimersByTime(3001);
    expect(button.textContent).toBe("End");
  });

  it("shows admins every session and lets them take over", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const server = stubServer({ ...signIn("admin"), [`GET ${API}`]: [200, [hosted]], [`DELETE ${API}/ABCDEFGH`]: [403, { error: "not_host" }] });
    open();
    await screen.findByText(/Viewers: 3/);
    server.routes[`GET ${API}`] = [200, [{ ...hosted, viewers: 4 }]];
    await vi.advanceTimersByTimeAsync(5000);
    await screen.findByText(/Viewers: 4/);
    server.routes[`GET ${API}`] = [500, {}];
    await vi.advanceTimersByTimeAsync(5000);
    expect(screen.queryByRole("alert")).toBeNull();

    fireEvent.click(screen.getByText("End"));
    fireEvent.click(screen.getByText("End for everyone?"));
    expect((await screen.findByRole("alert")).textContent).toBe("Only the host can end this session.");
    fireEvent.click(screen.getByText("Open"));
    expect((await screen.findByTestId("elsewhere")).textContent).toBe("/director/ABCDEFGH");
    expect(hostToken("ABCDEFGH")).toBe("host-secret");
  });

  it("counts participants in Watch2Gether mode", async () => {
    stubServer({ ...signIn("admin"), [`GET ${API}`]: [200, [{ ...hosted, mode: "together" }]] });
    open();
    await screen.findByText(/Watch2Gether.*Participants: 3/);
  });

  it("says when the list cannot be loaded", async () => {
    stubServer({ ...signIn("admin"), [`GET ${API}`]: [500, { error: "constructor" }] });
    open();
    expect((await screen.findByRole("alert")).textContent).toBe("The server reported an error (500).");
  });
});

describe("SessionPage", () => {
  const open = (code = "abcdefgh") => renderAt(`/director/${code}`, "/director/:code", SessionPage);
  const played = async () => JSON.parse((await screen.findByTestId("playback")).textContent!) as object;

  it("asks viewers for a name and remembers it", async () => {
    stubServer({ [`GET ${API}/ABCDEFGH`]: [200, session] });
    open();
    const input = await screen.findByLabelText<HTMLInputElement>("Your name");
    await waitFor(() => expect(document.activeElement).toBe(input));
    fireEvent.click(screen.getByText("Watch"));
    expect(screen.queryByTestId("playback")).toBeNull();
    fireEvent.input(input, { target: { value: " Anna " } });
    fireEvent.click(screen.getByText("Watch"));
    expect(await played()).toEqual({ ...session, name: "Anna", token: null });
    expect(viewerName()).toBe("Anna");
  });

  it("suggests the last name, or the Steam name", async () => {
    stubServer({ ...signIn("viewer", "SteamAnna"), [`GET ${API}/ABCDEFGH`]: [200, session] });
    open();
    await screen.findByDisplayValue("SteamAnna");
    cleanup();
    setViewerName("Ben");
    open();
    await screen.findByDisplayValue("Ben");
  });

  it("takes the host straight to the playback", async () => {
    setHostToken("ABCDEFGH", "host-secret");
    stubServer({ [`GET ${API}/ABCDEFGH`]: [200, session] });
    open();
    expect(await played()).toEqual({ ...session, name: "", token: "host-secret" });
  });

  it("asks the creator of a shared session for a name once", async () => {
    setHostToken("ABCDEFGH", "host-secret");
    const shared = { ...session, mode: "together" };
    stubServer({ [`GET ${API}/ABCDEFGH`]: [200, shared] });
    open();
    fireEvent.input(await screen.findByLabelText("Your name"), { target: { value: "Lead" } });
    expect(screen.getByText(/Everyone controls playback together/)).toBeTruthy();
    fireEvent.click(screen.getByText("Join"));
    expect(await played()).toEqual({ ...shared, name: "Lead", token: "host-secret" });
    cleanup();
    open();
    expect(await played()).toMatchObject({ name: "Lead" });
  });

  it("explains a missing session and leads back", async () => {
    stubServer({ [`GET ${API}/GONE`]: [404, { error: "session_not_found" }] });
    open("gone");
    expect((await screen.findByRole("alert")).textContent).toBe("This session does not exist or has ended.");
    fireEvent.click(screen.getByText("Back to overview"));
    expect((await screen.findByTestId("elsewhere")).textContent).toBe("/director");
  });
});

describe("WatchTogetherButton", () => {
  const onError = vi.fn();
  const open = (iconOnly = false, mode: DirectorMode = "director") => renderAt("/", "/", () => (
    <WatchTogetherButton recordingId="7" mode={mode} frame={() => 12} class="" iconOnly={iconOnly} onError={onError} />
  ));

  it("starts a session as host", async () => {
    let body: unknown;
    stubServer({ [`POST ${API}`]: (init) => { body = JSON.parse(init.body as string); return [201, hosted]; } });
    open();
    fireEvent.click(await screen.findByText("Watch together in Director Mode"));
    expect((await screen.findByTestId("elsewhere")).textContent).toBe("/director/ABCDEFGH");
    expect([body, hostToken("ABCDEFGH")]).toEqual([{ recordingId: "7", mode: "director", frame: 12 }, "host-secret"]);
  });

  it("starts a session in Watch2Gether mode", async () => {
    let body: unknown;
    stubServer({ [`POST ${API}`]: (init) => { body = JSON.parse(init.body as string); return [201, hosted]; } });
    open(false, "together");
    fireEvent.click(await screen.findByText("Watch together in Watch2Gether Mode"));
    await screen.findByTestId("elsewhere");
    expect(body).toEqual({ recordingId: "7", mode: "together", frame: 12 });
  });

  it("reports errors", async () => {
    const server = stubServer({});
    open(true);
    const button = await screen.findByTitle("Watch together in Director Mode");
    fireEvent.click(button);
    await waitFor(() => expect(onError).toHaveBeenLastCalledWith("The server cannot be reached."));
    server.routes[`POST ${API}`] = [429, { error: "too_many_sessions" }];
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(button);
    await waitFor(() => expect(onError).toHaveBeenLastCalledWith("Too many sessions are running right now. Please try again later."));
  });

  it("is hidden while the server has sessions turned off", async () => {
    const server = stubServer({ "GET /api/v1/customize": [200, {}] });
    open();
    await waitFor(() => expect(server.calls).toContain("GET /api/v1/customize"));
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByText("Watch together in Director Mode")).toBeNull();
  });
});

describe("DashboardNav", () => {
  it("links to the Director when it is available", async () => {
    stubServer({});
    renderAt("/director", "/director", DashboardNav);
    expect((await screen.findByText("Director")).getAttribute("aria-current")).toBe("page");
    cleanup();
    renderAt("/", "/", DashboardNav);
    expect((await screen.findByText("Director")).getAttribute("aria-current")).toBeNull();
  });
});
