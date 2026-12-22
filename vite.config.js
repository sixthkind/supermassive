import { defineConfig } from 'vite';
import { current, projects, elsewhere } from './src/content/links.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function card({ name, href, blurb, accent, icon }, i) {
  return `<li class="card${icon ? ' has-icon' : ''}" style="--accent:${esc(accent)};--i:${i}">
  <a href="${esc(href)}" target="_blank" rel="noopener">
    ${icon ? `<img class="card-icon${icon.endsWith('.svg') ? ' glyph' : ''}" src="${esc(icon)}" alt="" width="44" height="44" loading="lazy" decoding="async" />` : ''}
    <span class="card-name"><span class="us">_</span>${esc(name)}</span>
    ${blurb ? `<span class="card-blurb">${esc(blurb)}</span>` : `<span class="card-blurb card-host">${esc(new URL(href).host)}</span>`}
    <span class="card-arrow" aria-hidden="true">↗</span>
  </a>
</li>`;
}

const list = (items) => items.filter((l) => !l.hidden).map(card).join('\n');

// Renders src/content/links.js into the <!--links:...--> markers in index.html,
// so the page ships real HTML links (crawlable, works before JS) from one data file.
const linksPlugin = {
  name: 'supermassive-links',
  // 'pre' so Vite then processes the injected <img> src like any other asset (hashing, bundling)
  transformIndexHtml: {
    order: 'pre',
    handler: (html) => html
      .replace('<!--links:current-->', list(current))
      .replace('<!--links:projects-->', list(projects))
      .replace('<!--links:elsewhere-->', list(elsewhere)),
  },
};

export default defineConfig({
  plugins: [linksPlugin],
  build: { target: 'es2022', chunkSizeWarningLimit: 700 },
});
