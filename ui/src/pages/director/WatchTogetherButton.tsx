import { createSignal, Show } from "solid-js";
import type { JSX } from "solid-js";
import { useNavigate } from "@solidjs/router";
import { ApiClient } from "../../data/apiClient";
import { UsersIcon } from "../../components/Icons";
import { useCustomize } from "../../hooks/useCustomize";
import { useI18n } from "../../hooks/useLocale";
import { directorError } from "./errors";
import { setHostToken } from "./hostTokens";

/** Starts a session with a recording and opens it as host. Hidden while the server has sessions turned off. */
export function WatchTogetherButton(props: {
  recordingId: string;
  /** Where the session starts; by default the recording's focus range or its beginning. */
  frame?: () => number;
  class: string;
  iconOnly?: boolean;
  onError: (message: string) => void;
}): JSX.Element {
  const customize = useCustomize();
  const navigate = useNavigate();
  const { t } = useI18n();
  const [starting, setStarting] = createSignal(false);
  const api = new ApiClient();

  const start = async () => {
    setStarting(true);
    try {
      const session = await api.createDirectorSession(props.recordingId, props.frame?.());
      setHostToken(session.code, session.hostToken);
      navigate(`/director/${session.code}`);
    } catch (error) {
      props.onError(directorError(error, t));
    } finally {
      setStarting(false);
    }
  };

  return (
    <Show when={customize().directorEnabled}>
      <button type="button" class={props.class} title={t("director_watch_together")} disabled={starting()} onClick={() => void start()}>
        <UsersIcon size={props.iconOnly ? 16 : 14} />
        <Show when={!props.iconOnly}>{t("director_watch_together")}</Show>
      </button>
    </Show>
  );
}
