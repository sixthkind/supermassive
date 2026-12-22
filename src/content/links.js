// Every link on the page. Rendered into index.html at build time (see vite.config.js).
// `accent` is the hover/glow colour. `icon` (optional) is an image path from the project root.
// `hidden: true` keeps an entry without showing it.
// Note: nexus did not resolve on 2026-12-22, so it is hidden.

export const current = [
  { name: 'hipshot', href: 'https://github.com/sixthkind/hipshot', blurb: 'The quickest way to use AI on mac', accent: 'rgb(255, 160, 110)', icon: '/assets/icons/hipshot.webp' },
];

export const projects = [
  { name: 'anonacy.v2', href: 'https://github.com/anonacy/app', blurb: 'The next anonacy, open source', accent: 'rgb(179, 203, 255)' },
  { name: 'tansy', href: 'https://tansy.app', blurb: '', accent: 'rgb(255, 207, 179)' },
  { name: 'anonacy', href: 'https://anonacy.com', blurb: 'Email aliases that mask your identity', accent: 'rgb(202, 179, 255)' },
];

export const elsewhere = [
  { name: 'nexus', href: 'https://nexus.sixthkind.com', blurb: 'Posts and notes', accent: 'rgb(206, 179, 255)', hidden: true },
  { name: 'github', href: 'https://github.com/sixthkind', blurb: '', accent: 'rgb(179, 231, 255)', icon: '/assets/icons/github.svg' },
];
