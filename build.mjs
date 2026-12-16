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

// Pure Node PNG generator for valid extension & PWA icons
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

  // One 100-unit drawing for the toolbar, favicon and installed app.
  const violet = [145, 70, 255], white = [255, 255, 255], ink = [10, 10, 16];
  function pixel(x, y) {
    const tail = x >= 18 && x < 40 && y < (x < 27 ? 115 - x : x < 32 ? 88 : 82);
    if (y < 3 || x + y < 25 || (y > 76 && !tail) || x > 98 || x + y > 156 || x < 2)
      return size >= 180 ? ink : null;
    const d = Math.abs(x - 50);
    if (d > 40 || y < 14 || y > 65 || d - y > 13 || d + y > 98 ||
        y < Math.min(20, 28 - d) || y > Math.max(54, 41 + d)) return violet;

    const dx = Math.abs(x - 30), dy = Math.abs(y - 37);
    if (Math.max(dx, dy) <= 12 && Math.min(dx, dy) <= 4) return ink;
    if ((Math.abs(x - 65) <= 5 && Math.abs(y - 42) <= 5) ||
        (Math.abs(x - 76) <= 5 && Math.abs(y - 30) <= 5)) return violet;
    const scale = size <= 48 ? 1.48 : 1;
    const u = (x - 50) / scale, v = (y - 38) / scale;
    if (u * u + v * v <= 26) return u >= -1.6 && Math.abs(v) < (3 - u) * .59 ? white : violet;
    return white;
  }

  const samples = 4;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = y * (1 + size * 4) + 1 + x * 4;
      const rgb = [0, 0, 0];
      let count = 0;
      for (let i = 0; i < samples * samples; i++) {
        const unit = (size >= 180 ? 124 : 100) / size;
        const color = pixel(
          50 + (x + (i % samples + .5) / samples - size / 2) * unit,
          50 + (y + (Math.floor(i / samples) + .5) / samples - size / 2) * unit
        );
        if (!color) continue;
        count++;
        for (let k = 0; k < 3; k++) rgb[k] += color[k];
      }
      if (count) {
        for (let k = 0; k < 3; k++) raw[px + k] = Math.round(rgb[k] / count);
        raw[px + 3] = Math.round(255 * count / (samples * samples));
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
    // Retain IRC metadata for the sidebar only. The extension's parser drops
    // these tags. Keep using its connection, parsing and reconnection logic.
    plugins: [{
      name: 'web-chat-badges',
      setup(build) {
        build.onLoad({filter: /[\\/]twitch-irc-chat\.ts$/}, ({path}) => {
          const source = fs.readFileSync(path, 'utf8');
          const marker = 'badges: [],';
          if (source.split(marker).length !== 2) throw Error('Check web badge adapter against IRC parser');
          return {
            loader: 'ts',
            contents: source.replace(marker, marker + " webBadgeKeys: tags.badges?.split(',') ?? [],"),
          };
        });
      },
    }],
    entryPoints: [path.join(webSrcDir, 'main.ts')],
    outfile: path.join(distWebDir, 'app.js'),
    define: { __HLS_PROXY_URL__: JSON.stringify(process.env.HLS_PROXY_URL ?? '') },
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    sourcemap: false,
  });

  const styles = ['web.css', 'profile.css', 'categories.css', 'design-system.css']
    .map(file => fs.readFileSync(path.join(webSrcDir, file), 'utf8'));
  fs.writeFileSync(path.join(distWebDir, 'web.css'), styles.join('\n'));

  for (const asset of ['index.html', 'manifest.webmanifest', 'sw.js']) {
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
