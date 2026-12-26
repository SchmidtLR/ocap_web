import { createSignal, onCleanup } from "solid-js";
import type { JSX } from "solid-js";

/** A button that only acts on a second click within three seconds. */
export function ConfirmButton(props: {
  label: string;
  confirm: string;
  class?: string;
  onConfirm: () => void;
}): JSX.Element {
  const [armed, setArmed] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  return (
    <button
      type="button"
      class={props.class}
      onClick={() => {
        clearTimeout(timer);
        if (armed()) {
          setArmed(false);
          props.onConfirm();
          return;
        }
        setArmed(true);
        timer = setTimeout(() => setArmed(false), 3000);
      }}
    >
      {armed() ? props.confirm : props.label}
    </button>
  );
}
