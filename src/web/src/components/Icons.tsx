import type { ReactNode } from "react";

export type IconName =
  | "check"
  | "eye"
  | "alert"
  | "arrow"
  | "archive"
  | "question"
  | "search"
  | "copy"
  | "link"
  | "close"
  | "menu"
  | "book"
  | "inbox"
  | "activity"
  | "file"
  | "error"
  | "note"
  | "layers"
  | "home"
  | "lock"
  | "chevron"
  | "pencil"
  | "remove"
  | "stop"
  | "pause"
  | "clock"
  | "send"
  | "terminal"
  | "list"
  | "todo"
  | "code"
  | "tested"
  | "tag"
  | "plus"
  | "board"
  | "plan";

const PATHS: Record<IconName, ReactNode> = {
  check: (
    <>
      <circle cx="10" cy="10" r="8" fill="currentColor" stroke="none" />
      <path d="M6.2 10.3l2.6 2.6 5-5.6" stroke="var(--icon-cut, #fff)" strokeWidth="2" />
    </>
  ),
  eye: (
    <>
      <path d="M1.8 10S4.8 4.5 10 4.5 18.2 10 18.2 10 15.2 15.5 10 15.5 1.8 10 1.8 10z" />
      <circle cx="10" cy="10" r="2.4" />
    </>
  ),
  alert: (
    <>
      <path d="M10 2.6l8 14H2l8-14z" />
      <path d="M10 8v4.2M10 14.6v.2" />
    </>
  ),
  arrow: <path d="M3.5 10h13M11.5 5l5 5-5 5" />,
  archive: (
    <>
      <path d="M2.5 4h15v3.5h-15zM4 7.5V16h12V7.5" />
      <path d="M8 11h4" />
    </>
  ),
  question: (
    <>
      <circle cx="10" cy="10" r="8" />
      <path d="M7.6 7.8a2.4 2.4 0 114 1.8c-.9.7-1.6 1.1-1.6 2.2M10 14.6v.2" />
    </>
  ),
  search: (
    <>
      <circle cx="8.8" cy="8.8" r="5.6" />
      <path d="M13 13l4.5 4.5" />
    </>
  ),
  copy: (
    <>
      <rect x="7" y="7" width="10" height="10" rx="2" />
      <path d="M13 7V5a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2" />
    </>
  ),
  link: <path d="M8.5 11.5a3.5 3.5 0 005 0l2.5-2.5a3.5 3.5 0 00-5-5L10 5M11.5 8.5a3.5 3.5 0 00-5 0L4 11a3.5 3.5 0 005 5l1-1" />,
  close: <path d="M5 5l10 10M15 5L5 15" />,
  menu: <path d="M3 5.5h14M3 10h14M3 14.5h14" />,
  book: (
    <>
      <path d="M3 4.5A1.5 1.5 0 014.5 3H10v14H4.5A1.5 1.5 0 013 15.5zM10 3h5.5A1.5 1.5 0 0117 4.5v11a1.5 1.5 0 01-1.5 1.5H10" />
      <path d="M5.8 7h1.8M5.8 10h1.8M12.4 7h1.8M12.4 10h1.8" />
    </>
  ),
  inbox: <path d="M3 11l2.2-7h9.6L17 11v5H3zM3 11h4l1 2.5h4l1-2.5h4" />,
  activity: <path d="M2 10h3.5l2.2-6 4.3 12 2.3-6H18" />,
  file: (
    <>
      <path d="M5 2.5h6.5L15 6v11.5H5z" />
      <path d="M11.5 2.5V6H15" />
    </>
  ),
  error: (
    <>
      <path d="M6.7 2.5h6.6l4.2 4.2v6.6l-4.2 4.2H6.7l-4.2-4.2V6.7z" />
      <path d="M10 6.5v4.2M10 13.4v.2" />
    </>
  ),
  note: (
    <>
      <circle cx="10" cy="10" r="8" />
      <path d="M10 9v5M10 6.2v.2" />
    </>
  ),
  layers: <path d="M10 2.5L2.5 6.5 10 10.5l7.5-4zM2.5 10.2L10 14.2l7.5-4M2.5 13.8L10 17.8l7.5-4" />,
  home: <path d="M3 9.5L10 3l7 6.5M5 8v9h10V8" />,
  lock: (
    <>
      <rect x="4" y="9" width="12" height="8.5" rx="1.5" />
      <path d="M6.8 9V6.5a3.2 3.2 0 016.4 0V9" />
    </>
  ),
  chevron: <path d="M7.5 4.5l5.5 5.5-5.5 5.5" />,
  pencil: <path d="M3.5 16.5l.8-3.6 8.6-8.6a1.6 1.6 0 012.3 0l.5.5a1.6 1.6 0 010 2.3l-8.6 8.6zM11.6 5.6l2.8 2.8" />,
  stop: (
    <>
      <circle cx="10" cy="10" r="8" />
      <rect x="7.2" y="7.2" width="5.6" height="5.6" rx="0.8" fill="currentColor" stroke="none" />
    </>
  ),
  pause: (
    <>
      <circle cx="10" cy="10" r="8" />
      <path d="M8 7v6M12 7v6" />
    </>
  ),
  clock: (
    <>
      <circle cx="10" cy="10" r="8" />
      <path d="M10 5.5V10l3 2" />
    </>
  ),
  send: <path d="M3 10h11M10 5l5 5-5 5M17 4v12" />,
  terminal: (
    <>
      <rect x="2.5" y="3.5" width="15" height="13" rx="2" />
      <path d="M6 8l2.5 2L6 12M10.5 12.5H14" />
    </>
  ),
  remove: (
    <>
      <circle cx="10" cy="10" r="8" />
      <path d="M6.5 10h7" />
    </>
  ),
  list: <path d="M3 5.2l1.4 1.4L7 4M3 10.2l1.4 1.4L7 9M3.2 15h3.3M10 5.5h7M10 10.5h7M10 15h7" />,
  todo: <circle cx="10" cy="10" r="7" strokeDasharray="2.6 2.6" />,
  code: <path d="M7 5.5L2.5 10 7 14.5M13 5.5l4.5 4.5-4.5 4.5M11.3 4l-2.6 12" />,
  tested: (
    <>
      <path d="M7.5 2.8h5M8.5 3v5.2L4 15.6a1.2 1.2 0 001 1.8h10a1.2 1.2 0 001-1.8l-4.5-7.4V3" />
      <path d="M7.4 13l1.8 1.7 3.4-3.6" />
    </>
  ),
  tag: (
    <>
      <path d="M2.8 10.6V3.8a1 1 0 011-1h6.8l6.6 6.6a1 1 0 010 1.4l-6.4 6.4a1 1 0 01-1.4 0z" />
      <circle cx="6.6" cy="6.6" r="1" />
    </>
  ),
  plus: <path d="M10 4v12M4 10h12" />,
  plan: <path d="M4.5 3.5h11v13.5h-11zM7.5 2.2h5v2.6h-5zM7.2 8.6l.9.9 1.5-1.7M11.5 8.8h1.8M7.2 12.7l.9.9 1.5-1.7M11.5 12.9h1.8" />,
  board: <path d="M3 3.5h4v13H3zM8.5 3.5h4v8h-4zM14 3.5h3.5v10.5H14z" />,
};

/** A decorative icon. Meaning is always carried by text beside it. */
export function Icon({ name, className = "size-4" }: { name: IconName; className?: string }): ReactNode {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`shrink-0 ${className}`}
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}
