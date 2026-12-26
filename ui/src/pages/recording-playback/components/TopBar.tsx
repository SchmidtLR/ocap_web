import { createSignal, onCleanup, Show } from "solid-js";
import type { JSX, Accessor } from "solid-js";
import { ArrowLeftIcon, DownloadIcon, InfoIcon, ShareIcon } from "../../../components/Icons";
import { AuthBadge } from "../../../components/AuthBadge";
import { useCustomize } from "../../../hooks/useCustomize";
import { useI18n } from "../../../hooks/useLocale";
import type { WorldConfig } from "../../../data/types";
import { basePath } from "../../../data/basePath";
import { buildDeepLinkSearch, type DeepLinkState } from "../deepLink";
import { ForceIndicators } from "./ForceIndicators";
import { ViewSettings } from "./ViewSettings";
import type { TimeMode } from "../../../playback/time";
import styles from "./TopBar.module.css";

export interface TopBarProps {
  missionName: Accessor<string>;
  mapName: Accessor<string>;
  duration: Accessor<string>;
  recordingId: Accessor<string | null>;
  recordingFilename: Accessor<string | null>;
  worldConfig: Accessor<WorldConfig | undefined>;
  timeMode: Accessor<TimeMode>;
  onTimeMode: (mode: TimeMode) => void;
  shareState: Accessor<DeepLinkState>;
  onInfoClick?: () => void;
  onBack?: () => void;
  /** Further buttons before the download. */
  actions?: JSX.Element;
}

/**
 * TopBar for the redesigned playback page.
 *
 * Three-column layout:
 *   Left   - logo mark + mission info
 *   Center - per-side force indicators (alive / bodies / deaths / spawned)
 *   Right  - layer toggle, download, share, info buttons
 */
export function TopBar(props: TopBarProps): JSX.Element {
  const customize = useCustomize();
  const { t } = useI18n();

  // ── Share ──

  const [showCopied, setShowCopied] = createSignal(false);
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;

  const handleShare = () => {
    const id = props.recordingId()!;
    const name = props.recordingFilename?.() ?? id;
    const url = new URL(window.location.origin);
    url.pathname = `${basePath}recording/${encodeURIComponent(id)}/${encodeURIComponent(name)}`;
    url.search = buildDeepLinkSearch(props.shareState());
    void navigator.clipboard.writeText(url.toString()).then(() => {
      clearTimeout(copiedTimer);
      setShowCopied(true);
      copiedTimer = setTimeout(() => setShowCopied(false), 2000);
    });
  };

  onCleanup(() => clearTimeout(copiedTimer));

  // ── Download ──

  const downloadHref = () => {
    const filename = props.recordingFilename?.() ?? props.recordingId()!;
    return `${basePath}data/${encodeURIComponent(filename)}.json.gz`;
  };

  return (
    <div class={styles.topBar}>
      {/* ── Left: back + logo + mission info ── */}
      <div class={styles.left}>
        <button class={styles.backBtn} title={t("back_to_recordings")} onClick={() => props.onBack?.()}>
          <ArrowLeftIcon size={16} />
        </button>
        <Show when={customize().websiteLogo}>
          {(logo) => {
            const img = (
              <img
                class={styles.customizeLogo}
                src={logo()}
                alt=""
                style={{ height: "28px" }}
              />
            );
            return (
              <Show when={customize().websiteURL} fallback={img}>
                {(url) => <a href={url()} target="_blank" rel="noopener noreferrer">{img}</a>}
              </Show>
            );
          }}
        </Show>
        <Show when={customize().headerTitle}>
          {(title) => (
            <div class={styles.branding}>
              <span class={styles.brandTitle}>{title()}</span>
              <Show when={customize().headerSubtitle}>
                {(sub) => <span class={styles.brandSubtitle}>{sub()}</span>}
              </Show>
            </div>
          )}
        </Show>
        <Show when={customize().websiteLogo || customize().headerTitle}>
          <div class={styles.divider} />
        </Show>
        <div class={styles.missionInfo}>
          <span class={styles.missionName}>{props.missionName()}</span>
          <span class={styles.missionSubtitle}>
            {props.mapName()} &middot; {props.duration()}
          </span>
        </div>
      </div>

      {/* ── Center: force indicators ── */}
      <ForceIndicators />

      {/* ── Right: actions ── */}
      <div class={styles.right}>
        {/* View Settings (layers + time/name/marker modes) */}
        <ViewSettings
          timeMode={props.timeMode}
          onTimeMode={props.onTimeMode}
          worldConfig={props.worldConfig}
        />

        {props.actions}

        {/* Download */}
        <Show when={props.recordingId()}>
          <a
            class={styles.actionBtn}
            title={t("download")}
            href={downloadHref()}
            download=""
          >
            <DownloadIcon size={16} />
          </a>
        </Show>

        {/* Share */}
        <Show when={props.recordingId()}>
          <div style={{ position: "relative" }}>
            <button class={styles.actionBtn} title={t("share")} onClick={handleShare}>
              <ShareIcon size={16} />
            </button>
            <Show when={showCopied()}>
              <div class={styles.copiedToast}>{t("link_copied")}</div>
            </Show>
          </div>
        </Show>

        {/* Info */}
        <button
          class={styles.actionBtn}
          title={t("info")}
          onClick={() => props.onInfoClick?.()}
        >
          <InfoIcon size={16} />
        </button>

        <div class={styles.divider} />

        {/* Auth badge */}
        <AuthBadge />
      </div>
    </div>
  );
}
