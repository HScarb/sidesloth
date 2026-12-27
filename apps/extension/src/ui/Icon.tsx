import type { Component } from "solid-js";

// Local, monochrome paths in the prototype's 24px grid.
const paths = {
  thought: "M9 17c0-3-4-4-4-8a7 7 0 0 1 14 0c0 4-4 5-4 8ZM10 21h4M12 17v-6l-2-2m2 2 2-2",
  new: "M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6M18.4 2.6a2 2 0 0 1 2.9 2.9L12 14.8 8 16l1.2-4Z",
  history: "M3 12a9 9 0 1 0 3-6.7M3 4v5h5M12 7v5l3 2",
  settings:
    "M9 5 10 2h4l1 3 2 1 3-.5 2 3.5-2 2v2l2 2-2 3.5-3-.5-2 1-1 3h-4l-1-3-2-1-3 .5L2 15l2-2v-2L2 9l2-3.5 3 .5ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
  page: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8ZM14 3v5h5M9 13h6M9 17h4",
  close: "M18 6 6 18M6 6l12 12",
  down: "m6 9 6 6 6-6",
  send: "M12 19V5M5 12l7-7 7 7",
  stop: "M6 6h12v12H6z",
  qa: "M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z",
  agent:
    "M8 5a2 2 0 1 1-4 0 2 2 0 0 1 4 0h3a5 5 0 0 1 5 5M20 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0M16 14a5 5 0 0 1-5 5H8a2 2 0 1 1-4 0 2 2 0 0 1 4 0",
  tabs: "M3 5h18v15H3zM3 9h18M8 5v4",
  search: "M18 11a7 7 0 1 1-14 0 7 7 0 0 1 14 0m-2 5 5 5",
  lock: "M5 11h14v10H5zM8 11V8a4 4 0 0 1 8 0v3",
  check: "M20 6 9 17l-5-5",
  list: "M4 6h2M4 12h2M4 18h2M10 6h10M10 12h10M10 18h6",
  alert: "M12 3 2 20h20ZM12 10v4M12 17h.01",
  pause: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M10 9v6M14 9v6",
  copy: "M9 9h12v12H9zM5 15H3V3h12v2",
  trash: "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3",
  back: "M15 18l-6-6 6-6",
  plus: "M12 5v14M5 12h14",
  crop: "M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2",
  clip: "m20.5 11.5-8.6 8.6a5.4 5.4 0 0 1-7.6-7.6l8.6-8.6a3.6 3.6 0 0 1 5.1 5.1l-8.6 8.6a1.8 1.8 0 0 1-2.6-2.6l7.9-7.9",
  refresh: "M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7",
  play: "M8 5.5v13l10.5-6.5z",
  sliders:
    "M4 7h9M17 7h3M4 17h3M11 17h9M17 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0M11 17a2 2 0 1 1-4 0 2 2 0 0 1 4 0",
  right: "m9 6 6 6-6 6",
  models: "M4 7a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3ZM9 9h6v6H9z",
  probe: "M3 12h3l2.5-6 4 12 2.5-6H21",
  tools: "M14 4a6 6 0 0 0-4 8l-7 7 2 2 7-7a6 6 0 0 0 8-7l-4 4-3-3 4-4Z",
  image: "M4 4h16v16H4zM4 16l5-5 4 4 3-3 4 4M16 8h.01",
};

export const Icon: Component<{ name: keyof typeof paths; size?: number }> = (props) => (
  <svg
    aria-hidden="true"
    class="shrink-0"
    width={props.size ?? 16}
    height={props.size ?? 16}
    viewBox="0 0 24 24"
    fill={props.name === "stop" ? "currentColor" : "none"}
    stroke="currentColor"
    stroke-width="1.7"
    stroke-linecap="round"
    stroke-linejoin="round"
  >
    <path d={paths[props.name]} />
  </svg>
);
