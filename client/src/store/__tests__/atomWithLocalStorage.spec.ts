import { snapshot_UNSTABLE } from 'recoil';
import { LocalStorageKeys } from 'librechat-data-provider';
import { atomWithLocalStorage } from '../utils';

/**
 * The helper now normalizes the default when nothing is persisted, not only a
 * saved value. That reaches every atom built with it, so the cases that matter
 * are the ones where a normalizer exists and could change an untouched default.
 */
describe('atomWithLocalStorage default normalization', () => {
  beforeEach(() => localStorage.clear());

  const read = <T>(atom: ReturnType<typeof atomWithLocalStorage<T>>) =>
    snapshot_UNSTABLE().getLoadable(atom).valueOrThrow();

  it('leaves the default alone without a normalizer', () => {
    expect(read(atomWithLocalStorage(LocalStorageKeys.CLOCK_FORMAT, 'kept'))).toBe('kept');
  });

  it('leaves the default alone when the normalizer accepts it', () => {
    /** The shape the speech-engine atoms have: valid defaults pass through. */
    const atom = atomWithLocalStorage(LocalStorageKeys.WEEK_START, 'browser', (engine) =>
      engine === 'browser' ? engine : 'browser',
    );

    expect(read(atom)).toBe('browser');
  });

  it('corrects a default the normalizer rejects', () => {
    const atom = atomWithLocalStorage(LocalStorageKeys.FONT_SIZE, 'legacy', (engine) =>
      engine === 'legacy' ? 'external' : engine,
    );

    expect(read(atom)).toBe('external');
  });

  it('still normalizes a persisted value', () => {
    localStorage.setItem(LocalStorageKeys.AUTO_SCROLL, JSON.stringify('legacy'));
    const atom = atomWithLocalStorage(LocalStorageKeys.AUTO_SCROLL, 'browser', (engine) =>
      engine === 'legacy' ? 'external' : engine,
    );

    expect(read(atom)).toBe('external');
  });

  /**
   * Unparseable storage falls back to the default too, and that fallback is
   * subject to the same stale-at-module-load problem as the missing-key one.
   */
  describe('when the persisted value cannot be parsed', () => {
    beforeEach(() => {
      jest.spyOn(console, 'error').mockImplementation(() => undefined);
      localStorage.setItem(LocalStorageKeys.SHOW_THINKING, '{not json');
    });

    it('falls back to the normalized default', () => {
      const atom = atomWithLocalStorage(LocalStorageKeys.SHOW_THINKING, 'legacy', (engine) =>
        engine === 'legacy' ? 'external' : engine,
      );

      expect(read(atom)).toBe('external');
    });

    it('persists the normalized default over the unusable value', () => {
      const atom = atomWithLocalStorage(LocalStorageKeys.SHOW_THINKING, 'legacy', (engine) =>
        engine === 'legacy' ? 'external' : engine,
      );
      read(atom);

      expect(localStorage.getItem(LocalStorageKeys.SHOW_THINKING)).toBe(JSON.stringify('external'));
    });
  });
});
