import { createSignal, Match, onMount, Show, Switch } from "solid-js";
import type { JSX } from "solid-js";
import { useNavigate, useParams } from "@solidjs/router";
import ui from "../../components/ui.module.css";
import { ApiClient, type DirectorSession } from "../../data/apiClient";
import { useAuth } from "../../hooks/useAuth";
import { useI18n } from "../../hooks/useLocale";
import styles from "./Director.module.css";
import { directorError } from "./errors";
import { hostToken, setViewerName, viewerName } from "./hostTokens";
import { SessionPlayback } from "./SessionPlayback";

/**
 * Where the invitation link leads. Everyone gives a name first, except the host of a
 * session in Director mode, and the creator of a shared one who gave a name before.
 */
export function SessionPage(): JSX.Element {
  const { t } = useI18n();
  const { steamName } = useAuth();
  const code = decodeURIComponent(useParams<{ code: string }>().code).toUpperCase();
  const token = hostToken(code);
  const [session, setSession] = createSignal<DirectorSession | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [typed, setTyped] = createSignal<string | null>(null);
  const [entered, setEntered] = createSignal(false);
  const together = () => session()?.mode === "together";
  const joined = () => entered() || (token !== null && (!together() || viewerName() !== ""));
  const name = () => typed() ?? (viewerName() || (steamName() ?? ""));

  onMount(() => {
    new ApiClient().getDirectorSession(code).then(setSession, (e: unknown) => setError(directorError(e, t)));
  });

  return (
    <Switch fallback={<div class={styles.centered} />}>
      <Match when={error()}>{(text) => <Notice text={text()} />}</Match>
      <Match when={session() && !joined()}>
        <div class={styles.centered}>
          <form class={styles.card} onSubmit={(event) => {
            event.preventDefault();
            const chosen = name().trim();
            if (!chosen) return;
            setTyped(chosen);
            setViewerName(chosen);
            setEntered(true);
          }}>
            <h1 class={styles.title}>{session()!.recording.missionName}</h1>
            <p class={styles.muted}>{session()!.recording.worldName}. {t(together() ? "director_together_text" : "director_watch_text")}</p>
            <div class={styles.formRow}>
              <input class={ui.input} aria-label={t("director_your_name")} placeholder={t("director_your_name")} maxLength={32}
                ref={(el) => queueMicrotask(() => el.focus())}
                value={name()} onInput={(event) => setTyped(event.currentTarget.value)} />
              <button class={ui.btnPrimary}>{t(together() ? "director_join" : "director_watch")}</button>
            </div>
          </form>
        </div>
      </Match>
      <Match when={session()}>
        {(running) => <SessionPlayback code={running().code} mode={running().mode} recording={running().recording} name={name().trim()} token={token} />}
      </Match>
    </Switch>
  );
}

/** A message in place of the page, such as after the end of a session. */
export function Notice(props: { text: string; retry?: boolean }): JSX.Element {
  const { t } = useI18n();
  const navigate = useNavigate();
  return (
    <div class={styles.centered}>
      <div class={styles.card}>
        <p role="alert">{props.text}</p>
        <div class={styles.formRow}>
          <Show when={props.retry}>
            <button class={ui.btnPrimary} onClick={() => window.location.reload()}>{t("director_reload")}</button>
          </Show>
          <button class={ui.btnGhost} onClick={() => navigate("/director")}>{t("director_back")}</button>
        </div>
      </div>
    </div>
  );
}
