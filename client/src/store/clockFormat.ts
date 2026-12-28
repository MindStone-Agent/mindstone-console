import { LocalStorageKeys } from 'librechat-data-provider';
import { createStorageAtom } from './jotai-utils';

export type ClockFormatPreference = 'system' | '12h' | '24h';

const DEFAULT_CLOCK_FORMAT: ClockFormatPreference = 'system';

export const clockFormatAtom = createStorageAtom<ClockFormatPreference>(
  LocalStorageKeys.CLOCK_FORMAT,
  DEFAULT_CLOCK_FORMAT,
);
