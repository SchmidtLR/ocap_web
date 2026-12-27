import { createEffect, createSignal, For, on, onCleanup, Show } from "solid-js";
import type { JSX } from "solid-js";
import { A, useNavigate } from "@solidjs/router";
import ui from "../../components/ui.module.css";
import { ApiClient, ApiError, type DirectorHostSession, type DirectorSession } from "../../data/apiClient";
import { useAuth } from "../../hooks/useAuth";
import { useI18n } from "../../hooks/useLocale";
import { ConfirmButton } from "./ConfirmButton";
import styles from "./Director.module.css";
import { directorError } from "./errors";
import { forgetHostToken, hostToken, ownSessionCodes, setHostToken } from "./hostTokens";

const REFRESH_MS = 5000;

type Listed = DirectorSession & Partial<DirectorHostSession>;

/** Join a session, and return to or end running ones: one's own, or all of them as admin. */
export function DirectorPage(): JSX.Element {
  const { t } = useI18n();
  const { isAdmin } = useAuth();
  const navigate = useNavigate();
  const api = new ApiClient();
  const [sessions, setSessions] = createSignal<Listed[]>([]);
  const [error, setError] = createSignal<string | null>(null);
  const [code, setCode] = createSignal("");

  const ownSessions = async (): Promise<Listed[]> => {
    const found = await Promise.all(ownSessionCodes().map((own) => api.getDirectorSession(own).catch((e: unknown) => {
      if (e instanceof ApiError && e.status === 404) forgetHostToken(own);
      return null;
    })));
    return found.filter((session) => session !== null);
  };

  const refresh = async () => {
    const admin = isAdmin();
    const list = await (admin ? api.getDirectorSessions() : ownSessions());
    if (admin === isAdmin()) setSessions(list);
  };

  createEffect(on(isAdmin, () => {
    void refresh().catch((e: unknown) => setError(directorError(e, t)));
  }));
  // Keeps the viewer counts current. The next real action shows an error.
  const timer = setInterval(() => {
    if (isAdmin() && !document.hidden) void refresh().catch(() => undefined);
  }, REFRESH_MS);
  onCleanup(() => clearInterval(timer));

  const open = (session: Listed) => {
    if (session.hostToken) setHostToken(session.code, session.hostToken);
    navigate(`/director/${session.code}`);
  };

  const end = async (session: Listed) => {
    setError(null);
    try {
      await api.endDirectorSession(session.code, hostToken(session.code) ?? "");
      forgetHostToken(session.code);
      await refresh();
    } catch (e) {
      setError(directorError(e, t));
    }
  };

  return (
    <div class={styles.page} data-testid="director-page">
      <main class={styles.column}>
        <header>
          <h1 class={styles.title}>{t("director")}</h1>
          <p class={styles.muted}>{t("director_tagline")}</p>
        </header>

        <Show when={error()}>
          <p class={styles.error} role="alert">{error()}</p>
        </Show>

        <form class={styles.card} onSubmit={(event) => {
          event.preventDefault();
          const wanted = code().trim().toUpperCase();
          if (wanted) navigate(`/director/${encodeURIComponent(wanted)}`);
        }}>
          <h2 class={styles.subtitle}>{t("director_join_title")}</h2>
          <p class={styles.muted}>{t("director_join_text")}</p>
          <div class={styles.formRow}>
            <input class={ui.input} aria-label={t("director_code")} placeholder={t("director_code")} autocomplete="off"
              value={code()} onInput={(event) => setCode(event.currentTarget.value)} />
            <button class={ui.btnPrimary}>{t("director_join")}</button>
          </div>
        </form>

        <section class={styles.card}>
          <h2 class={styles.subtitle}>{t("director_start_title")}</h2>
          <p class={styles.muted}>{t("director_start_text")}</p>
          <A class={styles.link} href="/">{t("director_choose_mission")}</A>
        </section>

        <Show when={sessions().length > 0}>
          <section class={styles.section}>
            <h2 class={styles.subtitle}>{t(isAdmin() ? "director_all_sessions" : "director_own_sessions")}</h2>
            <For each={sessions()}>
              {(session) => (
                <div class={styles.item}>
                  <div class={styles.itemText}>
                    <strong>{session.recording.missionName}</strong>
                    <span>
                      {session.code} · {t(session.mode === "together" ? "director_mode_together" : "director")} · {session.recording.worldName}
                      {session.viewers === undefined ? "" : ` · ${t(session.mode === "together" ? "director_participants" : "director_viewers")}: ${session.viewers}`}
                    </span>
                  </div>
                  <ConfirmButton class={ui.btnGhost} label={t("director_end")} confirm={t("director_end_confirm")}
                    onConfirm={() => void end(session)} />
                  <button class={ui.btnPrimary} onClick={() => open(session)}>{t("director_open")}</button>
                </div>
              )}
            </For>
          </section>
        </Show>
      </main>
    </div>
  );
}
