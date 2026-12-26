import { LocalStorageKeys } from 'librechat-data-provider';
import type { TUserFavorite } from 'librechat-data-provider';
import { createTabIsolatedAtom } from './jotai-utils';

export type Favorite = TUserFavorite;

export type FavoriteModel = {
  model: string;
  endpoint: string;
};

export type FavoritesState = Favorite[];

/**
 * This atom stores the user's favorite models/agents. It reads its storage when it is first used, not when this
 * module loads, so it never holds what the storage held before a page load's clear (console #268).
 */
export const favoritesAtom = createTabIsolatedAtom<FavoritesState>(LocalStorageKeys.FAVORITES, [], {
  getOnInit: false,
});
