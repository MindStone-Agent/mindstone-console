import { atom } from 'recoil';
import { SettingsViews, LocalStorageKeys } from 'librechat-data-provider';
import type { TOptionSettings } from '~/common';
import { atomWithLocalStorage } from '~/store/utils';
import { STTEndpoints } from '~/common';

const VALID_SPEECH_ENGINES = new Set<string>(Object.values(STTEndpoints));
const LEGACY_EXTERNAL_STT_ENGINES = new Set<string>(['openai', 'azureOpenAI']);
const LEGACY_EXTERNAL_TTS_ENGINES = new Set<string>([
  'openai',
  'azureOpenAI',
  'elevenlabs',
  'localai',
]);

const normalizeSavedSpeechEngine = (
  engine: string,
  legacyExternalEngines: ReadonlySet<string>,
): string => {
  if (VALID_SPEECH_ENGINES.has(engine)) return engine;
  return legacyExternalEngines.has(engine) ? STTEndpoints.external : STTEndpoints.browser;
};

// Static atoms without localStorage
const staticAtoms = {
  abortScroll: atom<boolean>({ key: 'abortScroll', default: false }),
  optionSettings: atom<TOptionSettings>({ key: 'optionSettings', default: {} }),
  currentSettingsView: atom<SettingsViews>({
    key: 'currentSettingsView',
    default: SettingsViews.default,
  }),
  showPopover: atom<boolean>({ key: 'showPopover', default: false }),
  speechSettingsInitialized: atom<boolean>({ key: 'speechSettingsInitialized', default: false }),
};

/** Read synchronously: `useMediaQuery` only resolves after the first paint. */
function isSmallViewport(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(max-width: 768px)').matches;
}

const localStorageAtoms = {
  // General settings
  sidebarExpanded: atomWithLocalStorage(
    LocalStorageKeys.SIDEBAR_EXPANDED,
    !isSmallViewport(),
    /**
     * The mobile drawer covers the viewport, so a persisted open state would
     * launch the app into the navigation instead of the conversation.
     * Normalized during atom initialization so the closed state reaches the
     * first paint rather than animating shut after it.
     */
    (saved) => (isSmallViewport() ? false : saved),
  ),
  enableUserMsgMarkdown: atomWithLocalStorage<boolean>(
    LocalStorageKeys.ENABLE_USER_MSG_MARKDOWN,
    true,
  ),
  keepScreenAwake: atomWithLocalStorage(LocalStorageKeys.KEEP_SCREEN_AWAKE, true),
  newChatSwitchToHistory: atomWithLocalStorage(LocalStorageKeys.NEW_CHAT_SWITCH_TO_HISTORY, true),
  chatTitleInTab: atomWithLocalStorage(LocalStorageKeys.CHAT_TITLE_IN_TAB, true),

  // Chat settings
  enterToSend: atomWithLocalStorage(LocalStorageKeys.ENTER_TO_SEND, true),
  /** What Enter does while a run is generating: steer (inject mid-run) or queue (send after). */
  duringRunDefaultAction: atomWithLocalStorage<'steer' | 'queue'>(
    LocalStorageKeys.DURING_RUN_DEFAULT_ACTION,
    'steer',
  ),
  /**
   * Whether a steer interrupts generation at the next safe boundary instead of
   * waiting for the run's next tool step. Orthogonal to
   * `duringRunDefaultAction`: that chooses steer-vs-queue, this chooses how
   * soon a steer lands. The composer's interrupt button always interrupts
   * regardless — this only governs the default Enter/steer route.
   */
  steerInterruptsByDefault: atomWithLocalStorage(
    LocalStorageKeys.STEER_INTERRUPTS_BY_DEFAULT,
    false,
  ),
  maximizeChatSpace: atomWithLocalStorage(LocalStorageKeys.MAXIMIZE_CHAT_SPACE, false),
  chatDirection: atomWithLocalStorage(LocalStorageKeys.CHAT_DIRECTION, 'LTR'),
  autoExpandTools: atomWithLocalStorage(LocalStorageKeys.AUTO_EXPAND_TOOLS, false),
  saveDrafts: atomWithLocalStorage(LocalStorageKeys.SAVE_DRAFTS, true),
  /**
   * Whether long user messages render collapsed to a preview with a
   * "Show more" toggle. The clamp is visual only; the full text stays in
   * the DOM, copyable and searchable.
   */
  collapseLongUserMessages: atomWithLocalStorage(
    LocalStorageKeys.COLLAPSE_LONG_USER_MESSAGES,
    false,
  ),
  /**
   * Whether pasting a large block of text attaches it as a `.txt` file instead of
   * flooding the composer. The text still reaches the model in full.
   */
  pasteLongTextAsFile: atomWithLocalStorage(LocalStorageKeys.PASTE_LONG_TEXT_AS_FILE, true),
  showScrollButton: atomWithLocalStorage(LocalStorageKeys.SHOW_SCROLL_BUTTON, true),
  forkSetting: atomWithLocalStorage(LocalStorageKeys.FORK_SETTING, ''),
  splitAtTarget: atomWithLocalStorage(LocalStorageKeys.FORK_SPLIT_AT_TARGET, false),
  rememberDefaultFork: atomWithLocalStorage(LocalStorageKeys.REMEMBER_FORK_OPTION, false),
  saveBadgesState: atomWithLocalStorage(LocalStorageKeys.SAVE_BADGES_STATE, false),
  /** User preference for downscaling images before upload; ignored when the admin config sets it */
  clientImageResize: atomWithLocalStorage(LocalStorageKeys.CLIENT_IMAGE_RESIZE, false),
  /**
   * Whether copying a message also puts a rendered HTML version on the
   * clipboard, so apps that ignore Markdown (Teams, Outlook, Word) paste the
   * formatting instead of the raw syntax.
   */
  copyRichText: atomWithLocalStorage(LocalStorageKeys.COPY_RICH_TEXT, false),

  // Beta features settings
  modularChat: atomWithLocalStorage(LocalStorageKeys.MODULAR_CHAT, true),
  LaTeXParsing: atomWithLocalStorage(LocalStorageKeys.LATEX_PARSING, true),
  centerFormOnLanding: atomWithLocalStorage(LocalStorageKeys.CENTER_FORM_ON_LANDING, true),
  /**
   * Whether the mobile drawer stops short of the edge, leaving a strip of the
   * conversation visible that also closes it when tapped. Off by default: the
   * drawer covers the screen and the swipe closes it.
   */
  mobileDrawerStrip: atomWithLocalStorage(LocalStorageKeys.MOBILE_DRAWER_STRIP, false),
  showFooter: atomWithLocalStorage(LocalStorageKeys.SHOW_FOOTER, true),

  // Commands settings
  atCommand: atomWithLocalStorage(LocalStorageKeys.AT_COMMAND, true),
  plusCommand: atomWithLocalStorage(LocalStorageKeys.PLUS_COMMAND, true),
  slashCommand: atomWithLocalStorage(LocalStorageKeys.SLASH_COMMAND, true),
  dollarCommand: atomWithLocalStorage(LocalStorageKeys.DOLLAR_COMMAND, true),

  // Speech settings
  conversationMode: atomWithLocalStorage(LocalStorageKeys.CONVERSATION_MODE, false),
  advancedMode: atomWithLocalStorage(LocalStorageKeys.ADVANCED_MODE, false),

  speechToText: atomWithLocalStorage(LocalStorageKeys.SPEECH_TO_TEXT, true),
  engineSTT: atomWithLocalStorage(LocalStorageKeys.ENGINE_STT, 'browser', (engine) =>
    normalizeSavedSpeechEngine(engine, LEGACY_EXTERNAL_STT_ENGINES),
  ),
  languageSTT: atomWithLocalStorage(LocalStorageKeys.LANGUAGE_STT, ''),
  autoTranscribeAudio: atomWithLocalStorage(LocalStorageKeys.AUTO_TRANSCRIBE_AUDIO, false),
  decibelValue: atomWithLocalStorage(LocalStorageKeys.DECIBEL_VALUE, -45),
  autoSendText: atomWithLocalStorage(LocalStorageKeys.AUTO_SEND_TEXT, -1),

  textToSpeech: atomWithLocalStorage(LocalStorageKeys.TEXT_TO_SPEECH, true),
  engineTTS: atomWithLocalStorage(LocalStorageKeys.ENGINE_TTS, 'browser', (engine) =>
    normalizeSavedSpeechEngine(engine, LEGACY_EXTERNAL_TTS_ENGINES),
  ),
  voice: atomWithLocalStorage<string | undefined>(LocalStorageKeys.VOICE, undefined),
  cloudBrowserVoices: atomWithLocalStorage(LocalStorageKeys.CLOUD_BROWSER_VOICES, false),
  languageTTS: atomWithLocalStorage(LocalStorageKeys.LANGUAGE_TTS, ''),
  automaticPlayback: atomWithLocalStorage(LocalStorageKeys.AUTOMATIC_PLAYBACK, false),
  playbackRate: atomWithLocalStorage<number | null>(LocalStorageKeys.PLAYBACK_RATE, null),
  cacheTTS: atomWithLocalStorage(LocalStorageKeys.CACHE_TTS, true),

  // Account settings
  UsernameDisplay: atomWithLocalStorage(LocalStorageKeys.USERNAME_DISPLAY, true),
};

export default { ...staticAtoms, ...localStorageAtoms };
