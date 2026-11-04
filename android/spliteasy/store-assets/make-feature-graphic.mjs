// Generates the Play Store feature graphic (1024x500) next to this script.
//   node android/spliteasy/store-assets/make-feature-graphic.mjs
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const svg = `
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="500" viewBox="0 0 1024 500">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#0f9d6b"/>
      <stop offset="1" stop-color="#0a7a53"/>
    </linearGradient>
  </defs>
  <rect width="1024" height="500" fill="url(#bg)"/>
  <circle cx="900" cy="70" r="190" fill="#fff" opacity=".06"/>
  <circle cx="960" cy="460" r="130" fill="#fff" opacity=".06"/>

  <g transform="translate(92 150) scale(3.1)">
    <rect width="64" height="64" rx="16" fill="#fff"/>
    <circle cx="32" cy="32" r="18" fill="none" stroke="#0f9d6b" stroke-width="5"/>
    <path d="M32 14v36" stroke="#0f9d6b" stroke-width="5"/>
    <path d="M32 32 47 22" stroke="#0f9d6b" stroke-width="5" stroke-linecap="round" opacity=".6"/>
  </g>

  <g font-family="Segoe UI, Inter, Arial, sans-serif" fill="#fff">
    <text x="346" y="232" font-size="84" font-weight="700">SplitEasy</text>
    <text x="348" y="296" font-size="38" font-weight="500">Split expenses.</text>
    <text x="348" y="344" font-size="38" font-weight="500">Settle up in a tap.</text>
  </g>
</svg>`;

const out = fileURLToPath(new URL('feature-graphic.png', import.meta.url));
await sharp(Buffer.from(svg)).flatten({ background: '#0f9d6b' }).png().toFile(out);
console.log('wrote', out);
