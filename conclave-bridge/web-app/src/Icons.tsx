import type { ReactNode } from 'react'

const workflow = (
  <>
    <rect x="2" y="9" width="6" height="6" rx="1.5" />
    <rect x="16" y="3" width="6" height="6" rx="1.5" />
    <rect x="16" y="15" width="6" height="6" rx="1.5" />
    <path d="M8 12h4l4-6m-4 6 4 6" />
  </>
)
const down = <path d="m6 9 6 6 6-6" />
const clock = (
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 6v6l4 2" />
  </>
)
const shapes = {
  brand: <path d="m9 3-2 18M17 3l-2 18M3 9h18M3 15h18" />,
  board: (
    <>
      <rect x="3" y="4" width="4" height="16" rx="1" />
      <rect x="10" y="4" width="4" height="10" rx="1" />
      <rect x="17" y="4" width="4" height="13" rx="1" />
    </>
  ),
  inbox: (
    <>
      <path d="m3 12 3-7h12l3 7v7H3z" />
      <path d="M3 12h5l2 3h4l2-3h5" />
    </>
  ),
  book: (
    <>
      <path d="M6.5 3H20v18H6.5A2.5 2.5 0 0 1 4 18.5v-13A2.5 2.5 0 0 1 6.5 3ZM4 18.5A2.5 2.5 0 0 1 6.5 16H20" />
    </>
  ),
  stats: (
    <>
      <path d="M3 3v18h18M7 15l4-5 4 3 5-7" />
    </>
  ),
  clock,
  search: (
    <>
      <circle cx="10" cy="10" r="6.5" />
      <path d="m15 15 5 5" />
    </>
  ),
  collapse: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16m7-11-3 3 3 3" />
    </>
  ),
  expand: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16m4-11 3 3-3 3" />
    </>
  ),
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" />
    </>
  ),
  moon: <path d="M20.5 14A8.7 8.7 0 0 1 10 3.5 8.8 8.8 0 1 0 20.5 14Z" />,
  logout: (
    <>
      <path d="M10 4H5v16h5m4-12 4 4-4 4M9 12h10" />
    </>
  ),
  list: <path d="M8 6h13M8 12h13M8 18h13M3 6h.2M3 12h.2M3 18h.2" />,
  filter: <path d="M3 6h18M6 12h12m-9 6h6" />,
  plus: <path d="M12 5v14M5 12h14" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  previous: <path d="m14 6-6 6 6 6" />,
  next: <path d="m10 6 6 6-6 6" />,
  'arrow-right': <path d="M3 12h17m-6-6 6 6-6 6" />,
  dag: workflow,
  workflow,
  chevronDown: down,
  'chevron-down': down,
  chevronUp: <path d="m6 15 6-6 6 6" />,
  layout: (
    <>
      <rect x="2" y="9" width="5" height="6" rx="1" />
      <rect x="16" y="3" width="6" height="6" rx="1" />
      <rect x="16" y="15" width="6" height="6" rx="1" />
      <path d="M7 12h4V6h5m-5 6v6h5" />
    </>
  ),
  layers: (
    <>
      <path d="m3 7 9-4 9 4-9 4zM3 12l9 4 9-4M3 17l9 4 9-4" />
    </>
  ),
  grip: <path d="M9 5h.1M15 5h.1M9 12h.1m5.9 0h.1M9 19h.1m5.9 0h.1" />,
  save: (
    <>
      <path d="M4 3h13l4 4v14H3V3Zm3 0v6h9V3m-9 18v-7h10v7" />
    </>
  ),
  external: (
    <>
      <path d="M14 3h7v7m0-7L10 14m0-10H4v16h16v-6" />
    </>
  ),
  play: <path d="m7 4 13 8-13 8z" />,
  edit: (
    <>
      <path d="m4 16-1 5 5-1L20 8l-4-4zM14 6l4 4" />
    </>
  ),
  'git-commit': (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M2 12h6m8 0h6" />
    </>
  ),
  check: <path d="m4 12 5 5L20 6" />,
  archive: (
    <>
      <rect x="3" y="4" width="18" height="4" rx="1" />
      <path d="M5 8v12h14V8m-10 4h6" />
    </>
  ),
  cpu: (
    <>
      <rect x="6" y="6" width="12" height="12" rx="2" />
      <path d="M9 3v3m6-3v3M9 18v3m6-3v3M3 9h3m-3 6h3m12-6h3m-3 6h3" />
    </>
  ),
  file: (
    <>
      <path d="M5 3h9l5 5v13H5zM14 3v6h5M8 13h8m-8 4h5" />
    </>
  ),
  folder: <path d="M3 7V5h7l2 3h9v12H3z" />,
  terminal: (
    <>
      <rect x="2" y="4" width="20" height="16" rx="2" />
      <path d="m5 9 3 3-3 3m6 0h5" />
    </>
  ),
  settings: (
    <>
      <path d="M3 7h6m4 0h8M3 17h10m4 0h4" />
      <circle cx="11" cy="7" r="2" />
      <circle cx="15" cy="17" r="2" />
    </>
  ),
} satisfies Record<string, ReactNode>
export type IconName = keyof typeof shapes

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {shapes[name]}
    </svg>
  )
}
