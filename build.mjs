import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const rootDir = process.cwd();
const args = new Set(process.argv.slice(2));
const buildAll = args.has('--all');
const buildWebOnly = args.has('--web') && !buildAll;
const shouldBuildExtension = buildAll || !buildWebOnly;
const shouldBuildWeb = buildAll || buildWebOnly;

// Pure Node PNG generator for valid extension & PWA icons (purple #9147ff badge + white play/rewind glyph)
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  const combined = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([lenBuf, combined, crcBuf]);
}

function createIconPng(size) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;
  const radius = size * 0.22;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (1 + size * 4);
    raw[rowStart] = 0; // filter type 0
    for (let x = 0; x < size; x++) {
      const px = rowStart + 1 + x * 4;
      // Rounded rectangle SDF
      const dx = Math.max(Math.abs(x - cx) - (size * 0.48 - radius), 0);
      const dy = Math.max(Math.abs(y - cy) - (size * 0.48 - radius), 0);
      const dist = Math.hypot(dx, dy) - radius;

      if (dist > 0.75) {
        raw[px] = 0;
        raw[px + 1] = 0;
        raw[px + 2] = 0;
        raw[px + 3] = 0;
        continue;
      }

      const alpha = dist > -0.75 ? Math.round(255 * Math.max(0, Math.min(1, 0.75 - dist) / 1.5)) : 255;
      // Normalized coords [-1, 1]
      const nx = (x - cx) / (size * 0.5);
      const ny = (y - cy) / (size * 0.5);

      // Draw a stylized double-arrow / rewind+play glyph in white
      const inLeftBar = nx >= -0.42 && nx <= -0.28 && Math.abs(ny) <= 0.36;
      const inPlayTriangle =
        nx >= -0.15 &&
        nx <= 0.45 &&
        Math.abs(ny) <= (0.45 - nx) * 0.68;

      if (inLeftBar || inPlayTriangle) {
        raw[px] = 255;
        raw[px + 1] = 255;
        raw[px + 2] = 255;
        raw[px + 3] = alpha;
      } else {
        // Twitch purple gradient (#9147ff -> #772ce8)
        const t = (y / size) * 0.35;
        raw[px] = Math.round(145 * (1 - t) + 100 * t);
        raw[px + 1] = Math.round(71 * (1 - t) + 40 * t);
        raw[px + 2] = Math.round(255 * (1 - t) + 230 * t);
        raw[px + 3] = alpha;
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const compressed = zlib.deflateSync(raw);

  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

async function buildExtension() {
  const distDir = path.join(rootDir, 'dist');
  const iconsDir = path.join(distDir, 'icons');

  fs.rmSync(distDir, { recursive: true, force: true });
  fs.mkdirSync(iconsDir, { recursive: true });

  // Build extension entry points as self-contained IIFE bundles for MV3 compatibility
  await Promise.all([
    esbuild.build({
      entryPoints: [path.join(rootDir, 'src/background/index.ts')],
      outfile: path.join(distDir, 'background.js'),
      bundle: true,
      format: 'iife',
      platform: 'browser',
      target: 'chrome116',
      minify: true,
      sourcemap: false,
    }),
    esbuild.build({
      entryPoints: [path.join(rootDir, 'src/content/index.ts')],
      outfile: path.join(distDir, 'content.js'),
      bundle: true,
      format: 'iife',
      platform: 'browser',
      target: 'chrome116',
      minify: true,
      sourcemap: false,
    }),
    esbuild.build({
      entryPoints: [path.join(rootDir, 'src/popup/popup.ts')],
      outfile: path.join(distDir, 'popup.js'),
      bundle: true,
      format: 'iife',
      platform: 'browser',
      target: 'chrome116',
      minify: true,
      sourcemap: false,
    }),
  ]);

  // Copy static manifest & popup assets
  fs.copyFileSync(
    path.join(rootDir, 'public/manifest.json'),
    path.join(distDir, 'manifest.json')
  );
  fs.copyFileSync(
    path.join(rootDir, 'src/popup/popup.html'),
    path.join(distDir, 'popup.html')
  );
  fs.copyFileSync(
    path.join(rootDir, 'src/popup/popup.css'),
    path.join(distDir, 'popup.css')
  );

  for (const size of [16, 48, 128]) {
    fs.writeFileSync(path.join(iconsDir, `icon${size}.png`), createIconPng(size));
  }

  console.log('Built Better Twitch Player extension to dist/');
}

async function buildWebApp() {
  const distWebDir = path.join(rootDir, 'dist-web');
  const webIconsDir = path.join(distWebDir, 'icons');
  const webSrcDir = path.join(rootDir, 'src/web');

  fs.rmSync(distWebDir, { recursive: true, force: true });
  fs.mkdirSync(webIconsDir, { recursive: true });

  await esbuild.build({
    entryPoints: [path.join(webSrcDir, 'main.ts')],
    outfile: path.join(distWebDir, 'app.js'),
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    sourcemap: false,
  });

  for (const asset of ['index.html', 'web.css', 'manifest.webmanifest', 'sw.js']) {
    fs.copyFileSync(path.join(webSrcDir, asset), path.join(distWebDir, asset));
  }

  fs.writeFileSync(path.join(webIconsDir, 'icon192.png'), createIconPng(192));
  fs.writeFileSync(path.join(webIconsDir, 'icon512.png'), createIconPng(512));
  fs.writeFileSync(path.join(webIconsDir, 'apple-touch-icon.png'), createIconPng(180));

  console.log('Built Better Twitch Player Web App (PWA) to dist-web/');
}

if (shouldBuildExtension) {
  await buildExtension();
}
if (shouldBuildWeb) {
  await buildWebApp();
}
