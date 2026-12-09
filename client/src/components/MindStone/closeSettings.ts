import { createContext } from 'react';

/**
 * Closes the Settings dialog, for a link inside it that leads to a page (console #153: Chat
 * attachments' "Open the knowledge base" in Settings > Data). Navigating doesn't close Settings by
 * itself, so without this the dialog stays open over the page. Undefined outside Settings.
 */
export const CloseSettingsContext = createContext<(() => void) | undefined>(undefined);
