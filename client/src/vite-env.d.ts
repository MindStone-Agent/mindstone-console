/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_ENABLE_LOGGER: string;
  readonly VITE_LOGGER_FILTER: string;
  readonly VITE_FLAT_THREAD: string;
  // Add other env variables here
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

/** The diagram frame's script, built from mermaid by `client/scripts/mermaid-frame-source.mjs`. */
declare module 'virtual:mermaid-frame-source' {
  const source: string;
  export default source;
}
