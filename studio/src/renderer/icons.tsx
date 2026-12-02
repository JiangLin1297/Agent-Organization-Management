import type { ReactNode } from 'react';

const paths: Record<string, ReactNode> = {
  key: <path d="M14 9a4 4 0 1 0-4 4l-5 5v2h3l2-2h2v-2l2-2a4 4 0 0 0 0-5Z"/>,
  usage: <path d="M4.5 18a9 9 0 1 1 15 0M12 15l4-5M7 15h.01m5-7h.01m5 7h.01"/>,
  sidebar: <><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/></>,
  person: <><circle cx="12" cy="8" r="3"/><path d="M5 20v-2a7 7 0 0 1 14 0v2"/></>,
  team: <><circle cx="9" cy="8" r="3"/><path d="M3 20v-2a6 6 0 0 1 12 0v2m1-15a3 3 0 0 1 0 6m1 3a5 5 0 0 1 4 5v1"/></>,
  settings: <><circle cx="12" cy="12" r="3"/><path d="M9.4 3h5.2l.6 2.7 2.2 1.3 2.6-.8 2.6 4.5-2 1.9v2.5l2 1.9-2.6 4.5-2.6-.8-2.2 1.3-.6 2.7H9.4l-.6-2.7-2.2-1.3-2.6.8L1.4 17l2-1.9v-2.5l-2-1.9L4 6.2l2.6.8 2.2-1.3z" transform="translate(2 0) scale(.84)"/></>,
  pin: <path d="m15 3 6 6-3 1-3 4v3l-2 2-4-4-5 5m5-5-4-4 2-2h3l4-3 1-3z"/>,
  archive: <><rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v11h14V9m-10 4h6"/></>,
  edit: <><path d="M11 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-6M10 14l1-4 7-7 3 3-7 7z"/></>,
  plus: <path d="M12 5v14M5 12h14"/>,
  folder: <path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>,
  send: <path d="M12 19V5m-6 6 6-6 6 6"/>,
  stop: <rect x="6" y="6" width="12" height="12" rx="2"/>,
  mic: <><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M6 11v1a6 6 0 0 0 12 0v-1m-6 7v3m-3 0h6"/></>,
  attach: <path d="M20 12l-7 7a5 5 0 0 1-7-7l8-8a3 3 0 0 1 4 4l-8 8a1 1 0 0 1-2-2l7-7"/>,
  close: <path d="m6 6 12 12M18 6 6 18"/>,
  moon: <path d="M21 14a9 9 0 1 1-11-11 7 7 0 0 0 11 11z"/>,
  sun: <><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M19 5l-1.5 1.5m-11 11L5 19"/></>,
  copy: <><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 4H6a2 2 0 0 0-2 2v10"/></>,
  check: <path d="m5 12 4 4L19 6"/>,
  arrow: <path d="M5 12h14m-6-6 6 6-6 6"/>,
  chat: <path d="M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-8l-5 3v-3H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"/>,
  download: <path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/>,
};
export function Icon({ name, size = 18 }: { name: string; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}
export function Mark() {
  return <svg width="26" height="26" viewBox="0 0 26 26" fill="none" aria-hidden="true">
    <path d="m13 3 9 15M13 3 4 18m0 0h18M13 12v11" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
    <circle cx="13" cy="12" r="2" fill="currentColor"/><circle cx="13" cy="3" r="2" fill="currentColor"/>
    <circle cx="4" cy="18" r="2" fill="currentColor"/><circle cx="22" cy="18" r="2" fill="currentColor"/>
  </svg>;
}
