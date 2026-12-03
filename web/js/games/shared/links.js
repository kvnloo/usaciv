// Hash links work on both plain static hosts (including subpaths) and the optional Worker.
export function playLink(param) {
  return `${location.origin}${location.pathname}#play=${param}`;
}

// Image credit points back to the copy on which the game was actually played.
export function playSite() {
  return `${location.host}${location.pathname}`.replace(/\/$/, "");
}
