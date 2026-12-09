import { useCallback } from 'react';
import Cookies from 'js-cookie';
import { useRecoilState } from 'recoil';
import type { ComponentType } from 'react';
import type { TranslationKeys } from '~/hooks';
import {
  ModeChoiceSelector,
  ThemeChoiceSelector,
} from '~/components/MindStone/appearance/ThemeModeSelectors';
import ToggleSwitch from '../SettingsTabs/ToggleSwitch';
import { LangSelector } from '~/components/Appearance';
import store from '~/store';

export function toggleControl(opts: {
  stateAtom: Parameters<typeof ToggleSwitch>[0]['stateAtom'];
  localizationKey: TranslationKeys;
  switchId: string;
  hoverCardText?: TranslationKeys;
}): ComponentType {
  const Control = () => (
    <ToggleSwitch
      stateAtom={opts.stateAtom}
      localizationKey={opts.localizationKey}
      switchId={opts.switchId}
      hoverCardText={opts.hoverCardText}
    />
  );
  Control.displayName = `Toggle(${opts.switchId})`;
  return Control;
}

/** Theme and Mode are two settings (console #154); each saves through the AppearanceProvider. */
export function ThemeSetting() {
  return <ThemeChoiceSelector />;
}

export function ModeSetting() {
  return <ModeChoiceSelector />;
}

export function LangSetting() {
  const [langcode, setLangcode] = useRecoilState(store.lang);
  const onChange = useCallback(
    (value: string) => {
      const userLang =
        value === 'auto' ? navigator.language || navigator.languages?.[0] || 'en-US' : value;
      requestAnimationFrame(() => {
        document.documentElement.lang = userLang;
      });
      setLangcode(userLang);
      Cookies.set('lang', userLang, { expires: 365 });
    },
    [setLangcode],
  );
  return <LangSelector langcode={langcode} onChange={onChange} />;
}
