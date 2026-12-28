/** The page's few symbols, drawn as SVG lines in the text colour. Built with the DOM: nothing to parse. */
const PATHS = {
  save: ["M7 4h10a1 1 0 0 1 1 1v15l-6-4.200L6 20V5a1 1 0 0 1 1-1z"],
  dots: ["M4 12a1.700 1.700 0 1 0 3.400 0a1.700 1.700 0 1 0-3.400 0M10.300 12a1.700 1.700 0 1 0 3.400 0a1.700 1.700 0 1 0-3.400 0M16.600 12a1.700 1.700 0 1 0 3.400 0a1.700 1.700 0 1 0-3.400 0"],
  check: ["M5 12.500l4.700 4.700L19 7.500"],
  down: ["M6 9.500l6 6 6-6"],
  right: ["M5 12h14M13 6l6 6-6 6"],
  back: ["M14.500 6l-6 6 6 6"],
  forth: ["M9.500 6l6 6-6 6"],
  out: ["M8 16L17 7M9.500 7H17v7.500"],
  play: ["M8 5.500l10.500 6.500L8 18.500z"],
  sliders: ["M4 8h9M19 8h1M4 16h1M11 16h9M13.500 8a2.500 2.500 0 1 0 5 0a2.500 2.500 0 1 0-5 0M5.500 16a2.500 2.500 0 1 0 5 0a2.500 2.500 0 1 0-5 0"],
  sources: ["M5 5h11v14H6a1 1 0 0 1-1-1zM16 9h3v9a1 1 0 0 1-2 1M8 9h5M8 12.500h5M8 16h3"],
  interests: ["M12 19s-7-4.300-7-9.300A3.700 3.700 0 0 1 12 8a3.700 3.700 0 0 1 7 1.700C19 14.700 12 19 12 19z"],
  close: ["M6 6l12 12M18 6L6 18"],
  plus: ["M12 6v12M6 12h12"],
  minus: ["M6 12h12"],
  full: ["M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"],
  next: ["M6 6l8.500 6L6 18z", "M18 6v12"],
  left: ["M19 12H5M11 6l-6 6 6 6"],
  menu: ["M4.500 7h15M4.500 12h15M4.500 17h15"],
  again: ["M19.500 12a7.500 7.500 0 1 1-2.300-5.400M19.500 4v4.500H15"],
  search: ["M4.500 10.500a6 6 0 1 0 12 0a6 6 0 1 0-12 0M15 15l5 5"],
  letters:["M2.500 18l3.200-8 3.200 8M3.600 15.300h4.200", "M11 18l5-12.500L21 18M12.600 14h6.800"],
  drop: ["M12 4.500c3 3.700 5 6.300 5 9a5 5 0 0 1-10 0c0-2.700 2-5.300 5-9z"],
} as const;

export type IconName = keyof typeof PATHS;
/** Filled instead of outlined. */
const SOLID: ReadonlySet<IconName> = new Set(["dots", "play", "next"]);
const SVG = "http://www.w3.org/2000/svg";

export function icon(name: IconName, small = false): SVGSVGElement {
  return drawing(PATHS[name], `i${small ? " i--s" : ""}${SOLID.has(name) ? " i--solid" : ""}`);
}

/** Paths on a field of 24 by 24; `classOf` a single one. */
export function drawing(paths: readonly string[], className: string, classOf: (d: string) => string | null = () => null): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", className);
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  for (const d of paths) {
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("d", d);
    const own = classOf(d);
    if (own) path.setAttribute("class", own);
    svg.append(path);
  }
  return svg;
}
