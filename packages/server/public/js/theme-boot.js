// Runs before the page is first drawn (a plain script in <head>, not a module, so it is not deferred):
// puts the chosen theme on <html> so a light theme never shows a dark first frame. Same key as ui/theme.js.
try {
  var t = localStorage.getItem('crTheme');
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
} catch (e) {}
// The rail's saved width and compact state must be in place before the first frame too.
// crRailW = 48 is the compact rail; crRailExpandedW keeps the width to restore (see ui/rail-resize.js).
try {
  var railWidth = Number(localStorage.getItem('crRailW'));
  var railExpandedWidth = railWidth === 48 ? Number(localStorage.getItem('crRailExpandedW')) : railWidth;
  if (railWidth === 48) document.documentElement.dataset.railCollapsed = '';
  if (Number.isFinite(railExpandedWidth) && railExpandedWidth >= 200) {
    document.documentElement.style.setProperty('--rail-expanded-w', `${Math.min(520, railExpandedWidth)}px`);
  }
} catch (e) {}
