const NS = "http://www.w3.org/2000/svg";
type Shape = [tag: string, attributes: Record<string, string>];

function svg(viewBox: string, className: string, shapes: readonly Shape[]) {
  const root = document.createElementNS(NS, "svg");
  root.setAttribute("viewBox", viewBox);
  root.setAttribute("aria-hidden", "true");
  if (className) root.setAttribute("class", className);
  for (const [tag, attributes] of shapes) {
    const node = document.createElementNS(NS, tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    root.append(node);
  }
  return root;
}

const PATHS = {
  stop: "M5 5h6v6H5z",
  redo: "M13 8a5 5 0 1 1-1.6-3.7M13 2v3h-3",
  more: "M8 3.5v.01M8 8v.01M8 12.5v.01",
  fold: "M4 10l4-4 4 4",
  unfold: "M4 6l4 4 4-4",
};
export const icon = (name: keyof typeof PATHS) =>
  svg("0 0 16 16", "", [
    ["path", { d: PATHS[name], ...(name === "more" && { "stroke-width": "2.6" }) }],
  ]);

// public/brand/mark.svg, drawn here because a page may not load extension files.
const FACE = "translate(117 134) rotate(-15) scale(1.17)";
const PATCH =
  "M-80 1C-80 17 -71 32 -56 42C-47 45 -26 24 -22 12C-15 -11 -30 -30 -52 -20Q-74 -11 -80 1Z";
export const mark = () =>
  svg("0 0 256 256", "mark", [
    [
      "path",
      {
        d: "M248 83C248 38 232 22 188 22H129C57 22 8 70 8 137C8 200 54 234 128 234H188C232 234 248 218 248 174Z",
        fill: "#827269",
        stroke: "#2A282D",
        "stroke-width": "8",
      },
    ],
    ["path", { transform: FACE, fill: "#BCBBBD", d: PATCH }],
    ["path", { transform: `${FACE} scale(-1 1)`, fill: "#BCBBBD", d: PATCH }],
    [
      "path",
      {
        transform: FACE,
        fill: "#FFFDF9",
        d: "M0 -42C-38 -63 -80 -37 -80 1C-68 -5 -62 -16 -48 -18C-30 -21 -17 1 -29 15C-36 24 -49 31 -56 42C-41 52 -22 58 0 58C22 58 41 52 56 42C49 31 36 24 29 15C17 1 30 -21 48 -18C62 -16 68 -5 80 1C80 -37 38 -63 0 -42Z",
      },
    ],
    ["ellipse", { transform: FACE, fill: "#222027", cx: "-36", cy: "5", rx: "6.3", ry: "7.1" }],
    ["ellipse", { transform: FACE, fill: "#222027", cx: "36", cy: "5", rx: "6.3", ry: "7.1" }],
    [
      "path",
      {
        transform: FACE,
        fill: "#222027",
        d: "M-7.5 6.3C-7.5 1.5 7.5 1.5 7.5 6.3C7.5 9.2 2.9 12 0 12C-2.9 12 -7.5 9.2 -7.5 6.3Z",
      },
    ],
    [
      "path",
      {
        transform: FACE,
        fill: "none",
        stroke: "#222027",
        "stroke-width": "4.25",
        "stroke-linecap": "round",
        d: "M-19 18C-16 26 -6 27 0 20C6 27 16 26 19 18",
      },
    ],
  ]);
