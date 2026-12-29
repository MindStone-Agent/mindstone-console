/**
 * The MCP pin atom and the saved data a page load clears (console #268).
 *
 *   MP1 a new tab's MCP pin atom first reads its default, not the pin state saved before the page load's clear
 */
import { createStore } from 'jotai';
import { LocalStorageKeys } from 'librechat-data-provider';

describe('the MCP pin atom (console #268)', () => {
  it("MP1 a new tab's MCP pin atom first reads its default, not the pin state saved before the page load's clear", () => {
    // User one's pin state (off), saved in the browser when the app's modules load.
    localStorage.setItem(LocalStorageKeys.PIN_MCP_, JSON.stringify(false));
    let mcpPinnedAtom: unknown;
    jest.isolateModules(() => {
      mcpPinnedAtom = jest.requireActual('../mcp').mcpPinnedAtom;
    });
    // The page load's clear, before anything reads the atom.
    localStorage.clear();
    // What a component's first render reads, before the atom is mounted.
    const store = createStore();
    expect(store.get(mcpPinnedAtom as Parameters<typeof store.get>[0])).toBe(true);
  });
});
