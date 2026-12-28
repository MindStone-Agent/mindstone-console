/**
 * The code editor's stylesheets live in its own folder, with its chunks and workers, so they load
 * only with the Code view and are left out of the offline cache with the rest of the editor.
 *
 * The check is fixed: it reads, from the build's own record of each chunk's stylesheets (Vite's
 * `viteMetadata.importedCss`, which its manifest is written from), the stylesheets every chunk in
 * the editor's folder imports, and lists each one that sits anywhere else.
 */
export function strayCodeEditorStylesheets(chunks, editorDir) {
  const folder = `${editorDir}/`;
  const stray = [...chunks]
    .filter((chunk) => chunk.fileName.startsWith(folder))
    .flatMap((chunk) => [...(chunk.viteMetadata?.importedCss ?? [])])
    .filter((css) => !css.startsWith(folder));
  return [...new Set(stray)];
}
