/* WHAT IS ON TOP (2026-10-02, found by explore_ui.js). Every sheet, menu and Focus listened for Escape on its own, so
   one press closed them all: Escape on a passport row's menu closed the passport too, a sheet over a sheet closed both,
   and a sheet over Focus left Focus. Focus's Space and B fired under an open sheet as well (Space on a button in the
   sheet paused the timer instead of pressing the button).

   One stack of open layers, in the order they opened: Escape goes to the top one only, once. A layer asks isTop() before
   it acts on any other key. */

type Layer = { close: () => void };
const stack: Layer[] = [];
let installed = false;

function onKey(e: KeyboardEvent): void {
  if (e.key !== 'Escape' || !stack.length) return;
  e.stopPropagation();
  e.preventDefault();
  stack[stack.length - 1].close();
}

/** Open a layer; Escape calls `close` while it is on top. Returns the function that removes it. */
export function pushLayer(close: () => void): { remove: () => void; isTop: () => boolean } {
  if (!installed && typeof window !== 'undefined') {
    // capture on window: before any other key handler on the page
    window.addEventListener('keydown', onKey, true);
    installed = true;
  }
  const layer: Layer = { close };
  stack.push(layer);
  return {
    remove: () => { const i = stack.lastIndexOf(layer); if (i >= 0) stack.splice(i, 1); },
    isTop: () => stack[stack.length - 1] === layer,
  };
}

/** Is anything open on top of the page (a sheet, a menu, the palette)? Single-key shortcuts wait while one is (Q60). */
export function anyLayerOpen(): boolean {
  return stack.length > 0;
}
