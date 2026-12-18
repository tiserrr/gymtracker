// Sounds (spec §4.5, sounds-*): the style, the volume, the mute on Rest, a switch and a play
// button for each moment, and vibration. Grouped white rows, like Settings. Every choice is saved on this device
// as it changes; the workout reads them when it plays.
import { Link } from "@tanstack/react-router";
import { type CSSProperties, useState } from "react";
import { useTranslation } from "react-i18next";

import { WIDE } from "../../components/Dialog";
import { Icon } from "../../components/Icon";
import { Row } from "../../components/Row";
import { Switch } from "../../components/Switch";
import { canVibrate, play } from "../../lib/sound/player";
import {
  MOMENTS,
  readSounds,
  saveSounds,
  type SoundSettings,
  STYLES,
} from "../../lib/sound/settings";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { Page } from "../placeholders/Page";
import { SettingsGroup } from "./SettingsGroup";

export function SoundsScreen() {
  const { t } = useTranslation();
  const wide = useMediaQuery(WIDE);
  const touch = useMediaQuery("(pointer: coarse)");
  const [sounds, setSounds] = useState(readSounds);

  const change = (patch: Partial<SoundSettings>) => {
    const next = { ...sounds, ...patch };
    saveSounds(next);
    setSounds(next);
  };
  const percent = Math.round(sounds.volume * 100);
  const percentText = t("sounds.percent", { percent });

  return (
    <Page
      title={t("sounds.title")}
      subtitle={t("sounds.subtitle")}
      back={
        // On a computer Settings stays selected in the menu, which is the way back.
        !wide && (
          <Link to="/settings" className="icon-button" aria-label={t("controls.back")}>
            <Icon name="back" />
          </Link>
        )
      }
    >
      <div className="sounds">
        <SettingsGroup heading={t("sounds.style_heading")}>
          {STYLES.map((style) => (
            <Row
              key={style}
              title={t(`sounds.style.${style}`)}
              current={sounds.style === style}
              trailing={sounds.style === style && <Icon name="tick" />}
              onClick={() => change({ style })}
            />
          ))}
        </SettingsGroup>

        <SettingsGroup heading={t("sounds.volume")}>
          <div className="row sounds__volume">
            <Icon name="sound" />
            <input
              type="range"
              className="sounds__slider"
              min={0}
              max={100}
              step={1}
              value={percent}
              aria-label={t("sounds.volume")}
              aria-valuetext={percentText}
              style={{ "--filled": `${percent}%` } as CSSProperties}
              onChange={(event) => change({ volume: Number(event.target.value) / 100 })}
            />
            <span className="sounds__percent num" aria-hidden="true">
              {percentText}
            </span>
          </div>
        </SettingsGroup>

        {/* The switch on Rest mutes everything (§4.5). Shown here too, right under the volume,
            where someone looks first for why it is silent; it is the same stored value. */}
        <div className="grouped">
          <Switch
            label={t("sounds.muted")}
            hint={t("sounds.muted_hint")}
            checked={sounds.muted}
            onChange={(muted) => change({ muted })}
          />
        </div>

        <SettingsGroup heading={t("sounds.when_heading")}>
          {MOMENTS.map((moment) => {
            const label = t(`sounds.moment.${moment}`);
            return (
              <div key={moment} className="row sounds__moment">
                <button
                  type="button"
                  className="sounds__play"
                  aria-label={t("sounds.play", { moment: label })}
                  onClick={() => play(moment, true)}
                >
                  <Icon name="play" />
                </button>
                <Switch
                  label={label}
                  checked={sounds.on[moment]}
                  onChange={(on) => change({ on: { ...sounds.on, [moment]: on } })}
                />
              </div>
            );
          })}
        </SettingsGroup>

        <div className="grouped">
          {canVibrate() ? (
            <Switch
              label={t("sounds.vibration")}
              checked={sounds.vibrate}
              onChange={(vibrate) => change({ vibrate })}
            />
          ) : (
            <Row
              title={t("sounds.vibration")}
              detail={touch ? t("sounds.vibration_iphone") : t("sounds.vibration_elsewhere")}
            />
          )}
        </div>
      </div>
    </Page>
  );
}
