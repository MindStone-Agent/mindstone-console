import { LocalStorageKeys, LOCAL_STORAGE_KEYS_NOT_PER_USER } from 'librechat-data-provider';
import { clearAllConversationStorage, clearLocalStorage, storageOwnedBy } from '../localStorage';

describe('clearAllConversationStorage', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('wipes the selection and conversation state but keeps unrelated keys', () => {
    localStorage.setItem(LocalStorageKeys.LAST_SPEC, 'some-spec');
    localStorage.setItem(LocalStorageKeys.LAST_MODEL, JSON.stringify({ openAI: 'gpt-4o' }));
    localStorage.setItem(LocalStorageKeys.LAST_TOOLS, JSON.stringify(['web_search']));
    localStorage.setItem(
      `${LocalStorageKeys.LAST_CONVO_SETUP}_0`,
      JSON.stringify({ spec: 'some-spec' }),
    );
    localStorage.setItem(`${LocalStorageKeys.AGENT_ID_PREFIX}0`, 'agent_1');
    localStorage.setItem('unrelated-key', 'keep-me');

    clearAllConversationStorage();

    expect(localStorage.getItem(LocalStorageKeys.LAST_SPEC)).toBeNull();
    expect(localStorage.getItem(LocalStorageKeys.LAST_MODEL)).toBeNull();
    expect(localStorage.getItem(LocalStorageKeys.LAST_TOOLS)).toBeNull();
    expect(localStorage.getItem(`${LocalStorageKeys.LAST_CONVO_SETUP}_0`)).toBeNull();
    expect(localStorage.getItem(`${LocalStorageKeys.AGENT_ID_PREFIX}0`)).toBeNull();
    expect(localStorage.getItem('unrelated-key')).toBe('keep-me');
  });
});

describe('clearLocalStorage', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('drops composer drafts so an account change cannot restore the last user text', () => {
    /** A files draft carries the whole text of a paste held as a file, and the browser tab keeps
     * its identity across an in-app account switch, so leaving these behind let the next account
     * be handed the previous one's writing by the ordinary draft restore. */
    localStorage.setItem(
      `${LocalStorageKeys.FILES_DRAFT}new`,
      JSON.stringify({ fileIds: [], pendingPastes: { 'paste-1': { encodedText: 'c2VjcmV0' } } }),
    );
    localStorage.setItem(`${LocalStorageKeys.TEXT_DRAFT}new`, 'half-written message');
    localStorage.setItem('unrelated-key', 'keep-me');

    clearLocalStorage();

    expect(localStorage.getItem(`${LocalStorageKeys.FILES_DRAFT}new`)).toBeNull();
    expect(localStorage.getItem(`${LocalStorageKeys.TEXT_DRAFT}new`)).toBeNull();
    expect(localStorage.getItem('unrelated-key')).toBe('keep-me');
  });

  it('clears every key kept for one account, read from LocalStorageKeys, and keeps the rest', () => {
    const perUser = (Object.values(LocalStorageKeys) as string[]).filter(
      (key) => !(key in LOCAL_STORAGE_KEYS_NOT_PER_USER),
    );
    const kept = Object.keys(LOCAL_STORAGE_KEYS_NOT_PER_USER);
    expect(perUser.length).toBeGreaterThan(0);
    for (const key of perUser) {
      localStorage.setItem(key, 'ONE');
      localStorage.setItem(`${key}conv-1`, 'ONE');
    }
    for (const key of kept) {
      localStorage.setItem(key, 'kept');
    }
    localStorage.setItem('unrelated-key', 'keep-me');

    clearLocalStorage();

    expect(Object.keys(localStorage).filter((k) => perUser.some((p) => k.startsWith(p)))).toEqual(
      [],
    );
    expect(kept.map((key) => localStorage.getItem(key))).toEqual(kept.map(() => 'kept'));
    expect(localStorage.getItem('unrelated-key')).toBe('keep-me');
  });

  it('clears the speech settings that choose a voice or speak or send on their own', () => {
    const speech = [
      'cloudBrowserVoices',
      'voice',
      'automaticPlayback',
      'conversationMode',
      'autoSendText',
      'autoTranscribeAudio',
    ];
    for (const key of speech) {
      localStorage.setItem(key, 'true');
    }

    clearLocalStorage();

    expect(speech.filter((key) => localStorage.getItem(key) != null)).toEqual([]);
  });

  it('drops them even for the pane skipFirst would otherwise spare', () => {
    localStorage.setItem(`${LocalStorageKeys.FILES_DRAFT}new:0`, JSON.stringify({ fileIds: [] }));
    localStorage.setItem(`${LocalStorageKeys.TEXT_DRAFT}new:0`, 'first pane text');

    clearLocalStorage(true);

    expect(localStorage.getItem(`${LocalStorageKeys.FILES_DRAFT}new:0`)).toBeNull();
    expect(localStorage.getItem(`${LocalStorageKeys.TEXT_DRAFT}new:0`)).toBeNull();
  });
});

describe('storageOwnedBy', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('is true only when the owner recorded is that account', () => {
    localStorage.setItem(LocalStorageKeys.STORAGE_OWNER, 'user-two');

    expect(storageOwnedBy('user-two')).toBe(true);
    expect(storageOwnedBy('user-one')).toBe(false);
    expect(storageOwnedBy('')).toBe(false);
    expect(storageOwnedBy(undefined)).toBe(false);
  });

  it('is false with no owner recorded, or an empty one', () => {
    expect(storageOwnedBy('user-two')).toBe(false);
    localStorage.setItem(LocalStorageKeys.STORAGE_OWNER, '');
    expect(storageOwnedBy('')).toBe(false);
    expect(storageOwnedBy('user-two')).toBe(false);
  });

  it('is false when storage throws on access', () => {
    const getItem = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage is off');
    });
    try {
      expect(storageOwnedBy('user-two')).toBe(false);
    } finally {
      getItem.mockRestore();
    }
  });
});
