/**
 * The favorites atom and the saved data a page load clears (console #268).
 *
 *   FV1 the favorites atom holds nothing of what its storage held when the app loaded, once a page load cleared it
 */
import { createStore } from 'jotai';
import { LocalStorageKeys } from 'librechat-data-provider';

describe('the favorites atom (console #268)', () => {
  it('FV1 the favorites atom holds nothing of what its storage held when the app loaded, once a page load cleared it', () => {
    // User one's favorites, saved in the browser when the app's modules load.
    localStorage.setItem(
      LocalStorageKeys.FAVORITES,
      JSON.stringify([{ model: 'mindstone/analyst', endpoint: 'MindStone' }]),
    );
    let favoritesAtom: unknown;
    jest.isolateModules(() => {
      favoritesAtom = jest.requireActual('../favorites').favoritesAtom;
    });
    // The page load's clear, before anything reads the atom.
    localStorage.clear();
    const store = createStore();
    expect(store.get(favoritesAtom as Parameters<typeof store.get>[0])).toEqual([]);
  });
});
