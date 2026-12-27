import { createSignal, Show } from "solid-js";
import type { JSX } from "solid-js";
import { useNavigate } from "@solidjs/router";
import { ApiClient, type DirectorMode } from "../../data/apiClient";
import { OverlapIcon, UsersIcon } from "../../components/Icons";
import { useCustomize } from "../../hooks/useCustomize";
import { useI18n } from "../../hooks/useLocale";
import { directorError } from "./errors";
import { setHostToken } from "./hostTokens";

/** Starts a session in this mode with a recording and opens it as host. Hidden while the server has sessions turned off. */
export function WatchTogetherButton(props: {
  recordingId: string;
  mode: DirectorMode;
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

  const label = () => t(props.mode === "together" ? "director_watch2gether" : "director_watch_together");
  const size = () => (props.iconOnly ? 16 : 14);

  const start = async () => {
    setStarting(true);
    try {
      const session = await api.createDirectorSession(props.recordingId, props.mode, props.frame?.());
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
      <button type="button" class={props.class} title={label()} disabled={starting()} onClick={() => void start()}>
        <Show when={props.mode === "together"} fallback={<UsersIcon size={size()} />}><OverlapIcon size={size()} /></Show>
        <Show when={!props.iconOnly}>{label()}</Show>
      </button>
    </Show>
  );
}
