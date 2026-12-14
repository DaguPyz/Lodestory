import type { ReactNode } from "react";

const shapes = {
  book: (
    <>
      <path d="M12 5.5C8.5 3 5 3 2 4v15c3-1 6.5-1 10 1.5C15.5 18 19 18 22 19V4c-3-1-6.5-1-10 1.5Z" />
      <path d="M12 5.5v15" />
    </>
  ),
  folder: <path d="M3 5a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z" />,
  plus: <path d="M12 5v14M5 12h14" />,
  download: <path d="M12 3v12m-5-5 5 5 5-5M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4" />,
  star: <path d="m12 3 2.8 5.7 6.3.9-4.55 4.45 1.07 6.25L12 17.35 6.38 20.3l1.07-6.25L2.9 9.6l6.3-.9Z" />,
  activity: <path d="M2 12h5l3-9 4 18 3-9h5" />,
  arrowUp: <path d="M12 19V5m-6 6 6-6 6 6" strokeWidth="1.25" />,
  stop: <rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor" stroke="none" />,
  copy: (
    <>
      <rect x="8" y="8" width="13" height="13" rx="2" />
      <path d="M15.5 5V4.5A1.5 1.5 0 0 0 14 3H5a2 2 0 0 0-2 2v9a1.5 1.5 0 0 0 1.5 1.5H5" />
    </>
  ),
  bookmarkPlus: <path d="M5 21V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16l-7-4-7 4ZM9 10h6m-3-3v6" />,
  refresh: <path d="M20 9a8.5 8.5 0 1 0 0 6M20 4v5h-5" />,
  pencil: <path d="M4 20l1-5L17 3l4 4L9 19l-5 1ZM14 6l4 4" />,
  minus: <path d="M5 12h14" />,
  arrowLeft: <path d="m10 5-7 7 7 7M3 12h18" />,
  file: (
    <>
      <path d="M14 3H5a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V9Z" />
      <path d="M14 3v6h6M8 13h8M8 17h6" />
    </>
  ),
  outline: (
    <>
      <rect x="3" y="3" width="5" height="4" rx="1" />
      <path d="M5.5 7v11M5.5 11h6M5.5 18h6" />
      <rect x="12" y="9" width="9" height="4" rx="1" />
      <rect x="12" y="16" width="9" height="4" rx="1" />
    </>
  ),
  assets: (
    <>
      <path d="m12 3 9 5v8l-9 5-9-5V8Z" />
      <path d="m3 8 9 5 9-5M12 13v8M7.5 5.5l9 5" />
    </>
  ),
  textColor: <path d="m5 20 7-16 7 16M8 13h8" />,
  highlight: (
    <>
      <path d="m4 16 12-12 4 4L8 20H4v-4Z" />
      <path d="m13 7 4 4M4 20h16" />
    </>
  ),
  alignLeft: <path d="M4 5h16M4 9h11M4 13h16M4 17h11" />,
  alignCenter: <path d="M4 5h16M7 9h10M4 13h16M7 17h10" />,
  alignRight: <path d="M4 5h16M9 9h11M4 13h16M9 17h11" />,
  alignJustify: <path d="M4 5h16M4 9h16M4 13h16M4 17h16" />,
  list: (
    <>
      <circle cx="5" cy="6" r="1" />
      <circle cx="5" cy="12" r="1" />
      <circle cx="5" cy="18" r="1" />
      <path d="M9 6h11M9 12h11M9 18h11" />
    </>
  ),
  grid: (
    <>
      <rect x="4" y="4" width="6" height="6" rx="1" />
      <rect x="14" y="4" width="6" height="6" rx="1" />
      <rect x="4" y="14" width="6" height="6" rx="1" />
      <rect x="14" y="14" width="6" height="6" rx="1" />
    </>
  ),
  layers: (
    <>
      <path d="M12 3 22 8 12 13 2 8Z" />
      <path d="M6 10l-4 2 10 5 10-5-4-2M6 14l-4 2 10 5 10-5-4-2" />
    </>
  ),
  slidersHorizontal: (
    <>
      <path d="M3 7h3M12 7h9M3 17h9M18 17h3" />
      <circle cx="9" cy="7" r="3" />
      <circle cx="15" cy="17" r="3" />
    </>
  ),
  chevronRight: <path d="m9 5 7 7-7 7" />,
  chevronDown: <path d="m5 9 7 7 7-7" />,
  chevronUp: <path d="m5 15 7-7 7 7" />,
  replace: <path d="M4 4h6v6H4zM14 14h6v6h-6zM7 13v4h4m-2-2 2 2-2 2" />,
  replaceAll: <path d="M3 4h5v5H3zM11 4h5v5h-5zM8 16h5v5H8zM16 16h5v5h-5zM4 12v6h2m11-8 3 2-3 2m-8-2h11" />,
  matchCase: <path d="m3 17 4.5-10L12 17m-7.5-3h6m10.5-3v6m0-3a3 3 0 1 0-6 0 3 3 0 0 0 6 0Z" />,
  regexp: <path d="M5 17h.01M15 6v10m-4.3-7.5 8.6 5m0-5-8.6 5" />,
  wholeWord: <path d="M3 8v11h18V8M7 14l2-5 2 5m-3.4-1.5h2.8M14 7v7m0-2.5c0-1.4.9-2.5 2-2.5s2 1.1 2 2.5-1 2.5-2 2.5-2-1.1-2-2.5Z" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  collapseLeft: <path d="M19 4v16M13 6l-6 6 6 6" />,
  collapseRight: <path d="M5 4v16M11 6l6 6-6 6" />,
  split: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="1" />
      <path d="M15 4v16" />
    </>
  ),
  layoutSingle: <rect x="2" y="5" width="20" height="14" rx="1.5" />,
  layoutLeft: (
    <>
      <rect x="2" y="5" width="20" height="14" rx="1.5" />
      <path d="M8 5v14" />
    </>
  ),
  timeline: (
    <>
      <path d="M3 12h18M6 10v2m6 0v2m6-4v2" />
      <circle cx="6" cy="8" r="2" />
      <circle cx="12" cy="16" r="2" />
      <circle cx="18" cy="8" r="2" />
    </>
  ),
  network: (
    <>
      <path d="m10 11-4-5m4 7-4 5m8-6h4" />
      <circle cx="12" cy="12" r="2.5" />
      <circle cx="5" cy="5" r="1.5" />
      <circle cx="5" cy="19" r="1.5" />
      <circle cx="20" cy="12" r="1.5" />
    </>
  ),
  tabs: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="1.5" />
      <path d="M3 10h18M10 5v5M16 5v5" />
    </>
  ),
  progress: (
    <>
      <rect x="3" y="9" width="18" height="6" rx="2" />
      <path d="M6 12h7" />
    </>
  ),
  focus: <path d="M8 3H3v5M16 3h5v5M21 16v5h-5M8 21H3v-5" />,
  history: (
    <>
      <path d="M3 11a9 9 0 1 1 2.6 7M3 5v6h6M12 7v5l3 2" />
    </>
  ),
  checkCircle: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="m7.5 12 3 3 6-6" />
    </>
  ),
  check: <path d="m5 12 4 4L19 6" />,
  monitor: (
    <>
      <rect x="3" y="4" width="18" height="13" rx="2" />
      <path d="M12 17v3M8 20h8" />
    </>
  ),
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m16 16 5 5" />
    </>
  ),
  trash: (
    <>
      <path d="M4 7h16" />
      <path d="M9 7V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V7" />
      <path d="m6.5 7 .75 11.5A1.5 1.5 0 0 0 8.75 20h6.5a1.5 1.5 0 0 0 1.5-1.5L17.5 7" />
      <path d="M10 11v5M14 11v5" />
    </>
  ),
  more: (
    <>
      <circle cx="5" cy="12" r="1" />
      <circle cx="12" cy="12" r="1" />
      <circle cx="19" cy="12" r="1" />
    </>
  ),
  settings: (
    <>
      <path d="m9.5 3-.6 2.2-1.4.8-2.2-.6-2.5 4.2 1.6 1.6v1.6l-1.6 1.6 2.5 4.2 2.2-.6 1.4.8.6 2.2h5l.6-2.2 1.4-.8 2.2.6 2.5-4.2-1.6-1.6v-1.6l1.6-1.6-2.5-4.2-2.2.6-1.4-.8-.6-2.2Z" />
      <circle cx="12" cy="12" r="3.5" />
    </>
  ),
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof shapes;
export type IconSize = "default" | "small" | "medium" | "large" | "brand";

export type IconProps = {
  name: IconName;
  size?: IconSize;
};

export function Icon({ name, size = "default" }: IconProps) {
  return (
    <svg
      className={`icon icon--${size}`}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {shapes[name]}
    </svg>
  );
}
