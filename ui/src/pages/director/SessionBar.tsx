import { createSignal, For, Show, untrack } from "solid-js";
import type { JSX } from "solid-js";
import { useNavigate } from "@solidjs/router";
import { ArrowLeftIcon, EditIcon, ShareIcon, UsersIcon } from "../../components/Icons";
import ui from "../../components/ui.module.css";
import { basePath } from "../../data/basePath";
import { useClickOutside } from "../../hooks/useClickOutside";
import { useI18n } from "../../hooks/useLocale";
import { ForceIndicators } from "../recording-playback/components/ForceIndicators";
import bar from "../recording-playback/components/TopBar.module.css";
import { ConfirmButton } from "./ConfirmButton";
import type { Connection } from "./connection";
import styles from "./Director.module.css";
import { COLORS, MAX_FADE, type Drawing } from "./drawing";

/** The mission on the left, the force strengths in the middle, the session on the right. */
export function SessionBar(props: {
  code: string;
  missionName: string;
  subtitle: string;
  isHost: boolean;
  /** Watch2Gether mode: everyone controls, nobody draws. */
  together: boolean;
  connection: Connection;
  viewSettings: JSX.Element;
}): JSX.Element {
  const { t } = useI18n();
  const navigate = useNavigate();
  return (
    <div class={bar.topBar}>
      <div class={bar.left}>
        <Show when={props.isHost}>
          <button class={bar.backBtn} title={t("director_back")} onClick={() => navigate("/director")}>
            <ArrowLeftIcon size={16} />
          </button>
        </Show>
        <div class={bar.missionInfo}>
          <span class={bar.missionName}>{props.missionName}</span>
          <span class={bar.missionSubtitle}>{props.subtitle}</span>
        </div>
      </div>
      <ForceIndicators />
      <div class={bar.right}>
        <span class={styles.badge} classList={{ [styles.badgeHost]: props.isHost || props.together }}>
          {t(props.together ? "director_together_badge" : props.isHost ? "director_host_badge" : "director_viewer_badge")}
        </span>
        <People connection={props.connection} isHost={props.isHost} together={props.together} />
        <Show when={props.isHost && !props.together}>
          <DirectorTools drawing={props.connection.drawing} />
        </Show>
        <Show when={props.isHost || props.together}>{props.viewSettings}</Show>
        <Show when={props.isHost}>
          <Invite code={props.code} connection={props.connection} />
        </Show>
      </div>
    </div>
  );
}

function DirectorTools(props: { drawing: Drawing }): JSX.Element {
  const { t } = useI18n();
  const drawing = untrack(() => props.drawing);
  const off = () => !drawing.active();
  return (
    <Menu
      title={t("director_tools")}
      active={drawing.active()}
      label={<><EditIcon size={14} /><span class={styles.menuLabel}>{t("director_tools")}</span></>}
    >
      {() => (
        <>
          <label class={styles.switchRow}>
            <span>{t("director_draw_switch")}</span>
            <input
              type="checkbox" role="switch" class={styles.switch}
              checked={drawing.active()}
              onChange={(e) => drawing.setActive(e.currentTarget.checked)}
            />
          </label>
          <dl class={styles.keys}>
            <dt>{t("director_draw_key_paint")}</dt><dd>{t("director_draw_paint")}</dd>
            <dt>{t("director_draw_key_undo")}</dt><dd>{t("director_draw_undo")}</dd>
            <dt>{t("director_draw_key_pan")}</dt><dd>{t("director_draw_pan")}</dd>
          </dl>
          <fieldset class={styles.tools} disabled={off()}>
            <div class={styles.colors} role="radiogroup" aria-label={t("director_draw_color")}>
              <For each={COLORS}>
                {(color, i) => (
                  <button
                    class={styles.color} style={{ background: color }}
                    role="radio" aria-checked={drawing.color() === color} aria-label={`${t("director_draw_color")} ${i() + 1}`}
                    onClick={() => drawing.setColor(color)}
                  />
                )}
              </For>
            </div>
            <label class={styles.fade}>
              <span>{t("director_draw_fade")}</span>
              <input
                type="range" min="0" max={MAX_FADE * 100} step="1"
                value={Math.round(drawing.fade() * 100)}
                onInput={(e) => drawing.setFade(e.currentTarget.valueAsNumber / 100)}
              />
              <span>{Math.round(drawing.fade() * 100)} %</span>
            </label>
            <button class={ui.btnDanger} disabled={off() || !drawing.strokes().length} onClick={() => drawing.clear()}>
              {t("director_draw_clear")}
            </button>
          </fieldset>
          <p class={styles.muted}>{t(drawing.full() ? "director_draw_full" : off() ? "director_draw_off" : "director_draw_on")}</p>
        </>
      )}
    </Menu>
  );
}

function Menu(props: { active?: boolean; label: JSX.Element; title: string; children: (close: () => void) => JSX.Element }): JSX.Element {
  const [open, setOpen] = createSignal(false);
  let anchor: HTMLDivElement | undefined;
  useClickOutside(() => anchor, setOpen);
  return (
    <div class={styles.anchor} ref={(el) => { anchor = el; }}>
      <button class={styles.menuButton} classList={{ [styles.menuButtonActive]: props.active }} title={props.title} aria-expanded={open()} onClick={() => setOpen((v) => !v)}>
        {props.label}
      </button>
      <Show when={open()}>
        <div class={styles.menu}>{props.children(() => setOpen(false))}</div>
      </Show>
    </div>
  );
}

function People(props: { connection: Connection; isHost: boolean; together: boolean }): JSX.Element {
  const { t } = useI18n();
  const count = () => props.connection.people().filter((p) => props.together || !p.host).length;
  return (
    <Menu title={t(props.together ? "director_participants" : "director_viewers")} label={<><UsersIcon size={14} />{count()}</>}>
      {() => (
        <For each={props.connection.people()}>
          {(person) => (
            <div class={styles.person}>
              <span>{person.host ? [person.name, t(props.together ? "director_creator" : "director_host")].filter(Boolean).join(" · ") : person.name || t("director_guest")}</span>
              <Show when={props.isHost && !person.host}>
                <button class={styles.linkButton} onClick={() => props.connection.send({ t: "kick", id: person.id })}>
                  {t("director_kick")}
                </button>
              </Show>
            </div>
          )}
        </For>
      )}
    </Menu>
  );
}

function Invite(props: { code: string; connection: Connection }): JSX.Element {
  const { t } = useI18n();
  return (
    <Menu title={t("director_invite")} label={<><ShareIcon size={14} />{t("director_invite")}</>}>
      {() => (
        <>
          <p class={styles.muted}>{t("director_invite_text")}</p>
          <InviteLink code={props.code} />
          <ConfirmButton
            class={ui.btnDanger}
            label={t("director_end_session")}
            confirm={t("director_end_confirm")}
            onConfirm={() => props.connection.send({ t: "end" })}
          />
        </>
      )}
    </Menu>
  );
}

function InviteLink(props: { code: string }): JSX.Element {
  const { t } = useI18n();
  const [copied, setCopied] = createSignal(false);
  let input!: HTMLInputElement;
  const local = /^(localhost|127\.|\[::1\]|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(window.location.host);

  const copy = () => {
    input.select();
    // navigator.clipboard only exists on https and localhost.
    if (navigator.clipboard) void navigator.clipboard.writeText(input.value).catch(() => undefined);
    else document.execCommand("copy");
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <>
      <div class={styles.formRow}>
        <input ref={input} class={ui.input} readOnly value={`${window.location.origin}${basePath}director/${props.code}`}
          aria-label={t("director_invite")} />
        <button class={ui.btnPrimary} onClick={copy}>{t(copied() ? "link_copied" : "copy_link")}</button>
      </div>
      <Show when={local}><p class={styles.muted}>{t("director_invite_local")}</p></Show>
    </>
  );
}
