import { LocalStorageKeys } from 'librechat-data-provider';
import { saveLocalStorageItem } from '~/utils/localStorage';

export default function useSetFilesToDelete() {
  const setFilesToDelete = (files: Record<string, unknown>) =>
    saveLocalStorageItem(LocalStorageKeys.FILES_TO_DELETE, JSON.stringify(files));
  return setFilesToDelete;
}
