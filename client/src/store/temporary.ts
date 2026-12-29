import { LocalStorageKeys } from 'librechat-data-provider';
import { atomWithLocalStorage } from '~/store/utils';

const isTemporary = atomWithLocalStorage(LocalStorageKeys.IS_TEMPORARY, false);
const defaultTemporaryChat = atomWithLocalStorage(LocalStorageKeys.DEFAULT_TEMPORARY_CHAT, false);

export default {
  isTemporary,
  defaultTemporaryChat,
};
