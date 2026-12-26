import { For, Show } from "solid-js";
import type { JSX } from "solid-js";
import { ActivityIcon, SkullIcon, UsersIcon } from "../../../components/Icons";
import { SIDE_COLORS_UI, SIDE_LABELS, SIDES } from "../../../config/sideColors";
import { useFactionPopulation } from "../../../hooks/useEngine";
import { useI18n } from "../../../hooks/useLocale";
import styles from "./TopBar.module.css";

/** Per-side strengths at the current frame: alive / bodies / deaths / spawned. */
export function ForceIndicators(): JSX.Element {
  const { counts: population } = useFactionPopulation();
  const { t } = useI18n();
  return (
    <div class={styles.center}>
      <For each={SIDES}>
        {(side) => (
          <Show when={population().get(side)}>
            {(counts) => (
              <div class={styles.forceIndicator} title={SIDE_LABELS[side]} role="group" aria-label={SIDE_LABELS[side]}>
                <span class={styles.forceFaction}>
                  <span class={styles.forceDot} style={{ background: SIDE_COLORS_UI[side] }} />
                  {SIDE_LABELS[side]}
                </span>
                <span class={styles.forceCounts}>
                  <span class={`${styles.forceMetric} ${styles.forceAlive}`} title={`${t("alive")}: ${counts().alive}`}>
                    <span aria-hidden="true"><ActivityIcon size={12} /></span>{counts().alive}
                  </span>
                  <span class={`${styles.forceMetric} ${styles.forceDead}`}>
                    <span class={styles.forceMetric} title={`${t("bodies_present")}: ${counts().dead}`}>
                      <span aria-hidden="true"><SkullIcon size={12} /></span>{counts().dead}
                    </span>
                    <span aria-hidden="true">/</span>
                    <span title={`${t("deaths_label")}: ${counts().deaths}`}>{counts().deaths}</span>
                  </span>
                  <span class={styles.forceMetric} title={`${t("units_spawned")}: ${counts().spawned}`}>
                    <span aria-hidden="true"><UsersIcon size={12} /></span>{counts().spawned}
                  </span>
                </span>
              </div>
            )}
          </Show>
        )}
      </For>
    </div>
  );
}
