/**
 * The Theme and Mode choices (console #154): two dropdowns in place of the single Theme list. Used in
 * Settings > General, the shared-chat settings, and (compact) on the sign-in pages. Every change goes
 * through the AppearanceProvider, so it is applied, kept in the browser and, when signed in, saved.
 */
import { Dropdown } from '@librechat/client';
import type { ModeChoice, ThemeChoice } from './appearance';
import { useAppearance } from './AppearanceProvider';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

type PortalElement = ((element: HTMLElement) => HTMLElement | null) | HTMLElement | null;
type Placement = { portal?: boolean; portalElement?: PortalElement; popoverClassName?: string };

function useThemeOptions() {
  const localize = useLocalize();
  const { brandAvailable, brandName } = useAppearance();
  const options: { value: ThemeChoice; label: string }[] = [
    { value: 'aviator', label: localize('com_mindstone_theme_aviator') },
    { value: 'classic', label: localize('com_mindstone_theme_classic') },
    { value: 'high-contrast', label: localize('com_mindstone_theme_high_contrast') },
  ];
  if (brandAvailable) {
    // The deployment's brand shows as its own theme, named after the deployment.
    options.unshift({ value: 'brand', label: brandName || localize('com_mindstone_theme_brand') });
  }
  return options;
}

function useModeOptions() {
  const localize = useLocalize();
  const options: { value: ModeChoice; label: string }[] = [
    { value: 'light', label: localize('com_mindstone_mode_light') },
    { value: 'dark', label: localize('com_mindstone_mode_dark') },
    { value: 'system', label: localize('com_mindstone_mode_system') },
  ];
  return options;
}

export function ThemeChoiceSelector({ portal = true, portalElement, popoverClassName }: Placement) {
  const localize = useLocalize();
  const { theme, setAppearance } = useAppearance();
  const labelId = 'ms-theme-label';
  return (
    <div className="flex items-center justify-between">
      <div id={labelId}>{localize('com_nav_theme')}</div>
      <Dropdown
        value={theme}
        onChange={(value: string) => setAppearance({ theme: value as ThemeChoice })}
        options={useThemeOptions()}
        sizeClasses={cn('z-50 w-[200px]', popoverClassName)}
        testId="ms-theme-selector"
        aria-labelledby={labelId}
        portal={portal}
        portalElement={portalElement}
      />
    </div>
  );
}

export function ModeChoiceSelector({ portal = true, portalElement, popoverClassName }: Placement) {
  const localize = useLocalize();
  const { mode, setAppearance } = useAppearance();
  const labelId = 'ms-mode-label';
  return (
    <div className="flex items-center justify-between">
      <div id={labelId}>{localize('com_mindstone_theme_mode')}</div>
      <Dropdown
        value={mode}
        onChange={(value: string) => setAppearance({ mode: value as ModeChoice })}
        options={useModeOptions()}
        sizeClasses={cn('z-50 w-[200px]', popoverClassName)}
        testId="ms-mode-selector"
        aria-labelledby={labelId}
        portal={portal}
        portalElement={portalElement}
      />
    </div>
  );
}

/** The sign-in pages' compact version: the same two choices, side by side, each with its own label. */
export function CompactAppearancePicker() {
  const localize = useLocalize();
  const { theme, mode, setAppearance } = useAppearance();
  const themeOptions = useThemeOptions();
  const modeOptions = useModeOptions();
  return (
    <div className="flex items-center gap-2" data-testid="ms-compact-appearance">
      <Dropdown
        value={theme}
        onChange={(value: string) => setAppearance({ theme: value as ThemeChoice })}
        options={themeOptions}
        sizeClasses="z-50 w-[200px]"
        testId="ms-theme-selector"
        ariaLabel={localize('com_nav_theme')}
      />
      <Dropdown
        value={mode}
        onChange={(value: string) => setAppearance({ mode: value as ModeChoice })}
        options={modeOptions}
        sizeClasses="z-50 w-[160px]"
        testId="ms-mode-selector"
        ariaLabel={localize('com_mindstone_theme_mode')}
      />
    </div>
  );
}
