// Our own stand-ins for images built into the hardware remote, which no
// controller serves and which are not ours to redistribute. SVG data URIs, so
// one asset covers every size. Nothing imitates Control4 branding: the C4 badge
// becomes a menu mark. Filenames with no entry draw as a neutral box.

const svg = (body: string, viewBox = "0 0 100 100") =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">${body}</svg>`,
  )}`;

/** List-thumbnail placeholder: three faint rings on the list row's ground colour. */
const disc = svg(
  `<rect width="100" height="100" fill="#141414"/>`
  + `<g fill="none" stroke="#3c3c3c" stroke-width="3">`
  + `<circle cx="50" cy="50" r="14"/>`
  + `<circle cx="50" cy="50" r="20"/>`
  + `<circle cx="50" cy="50" r="26"/>`
  + `</g>`,
);

/**
 * The header's main-menu button: a menu mark in the original's 92x100
 * footprint. The dot is kept because the layout uses withBadge/withoutBadge to
 * signal something new.
 */
const menuMark = (badge: boolean) => svg(
  `<g fill="#ffffff">`
  + `<rect x="22" y="34" width="48" height="6" rx="3"/>`
  + `<rect x="22" y="47" width="48" height="6" rx="3"/>`
  + `<rect x="22" y="60" width="48" height="6" rx="3"/>`
  + `</g>`
  + (badge ? `<circle cx="70" cy="28" r="9" fill="#00b0f0"/>` : ""),
  "0 0 92 100",
);

/** Built-in filename -> a substitute of our own, or nothing. */
export const BUILTIN_ASSETS: Record<string, string> = {
  "list-placeholder-small.png": disc,
  "list-placeholder-medium.png": disc,
  "list-placeholder-big.png": disc,
  "mainMenu_withBadge.png": menuMark(true),
  "mainMenu_withoutBadge.png": menuMark(false),
};
