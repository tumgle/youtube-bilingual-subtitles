import { build } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.resolve(rootDir, 'dist');
const publicDir = path.resolve(rootDir, 'public');

function copyDir(src, dest) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

async function main() {
  // Clean dist
  fs.rmSync(distDir, { recursive: true, force: true });
  fs.mkdirSync(distDir, { recursive: true });

  // 1. Build HTML pages (options, popup, vocab)
  console.log('[build] Building options, popup & vocab pages...');
  await build({
    root: path.resolve(rootDir, 'src'),
    base: './',
    publicDir: false,
    logLevel: 'warn',
    build: {
      outDir: distDir,
      emptyOutDir: false,
      sourcemap: false,
      target: 'es2022',
      rollupOptions: {
        input: {
          options: path.resolve(rootDir, 'src/options/options.html'),
          popup: path.resolve(rootDir, 'src/popup/popup.html'),
          vocab: path.resolve(rootDir, 'src/vocab/vocab.html'),
        },
        output: {
          entryFileNames: 'assets/[name].js',
          chunkFileNames: 'assets/chunks/[name]-[hash].js',
          assetFileNames: 'assets/[name].[ext]',
        },
      },
    },
  });

  // Move HTML files from dist/<page>/<page>.html -> dist/<page>.html
  for (const page of ['options', 'popup', 'vocab']) {
    const nested = path.join(distDir, page, `${page}.html`);
    const target = path.join(distDir, `${page}.html`);
    if (fs.existsSync(nested)) {
      let html = fs.readFileSync(nested, 'utf8');
      // Fix relative paths from ../assets/ to ./assets/
      html = html.replace(/(href|src)="\.\.\/assets\//g, '$1="./assets/');
      fs.writeFileSync(target, html, 'utf8');
      fs.rmSync(path.join(distDir, page), { recursive: true, force: true });
    }
  }

  // 2. Build MAIN world page-hook (single-file IIFE, no external imports)
  console.log('[build] Building page-hook.js (MAIN world IIFE)...');
  await build({
    root: rootDir,
    publicDir: false,
    logLevel: 'warn',
    build: {
      outDir: path.join(distDir, 'assets'),
      emptyOutDir: false,
      sourcemap: false,
      target: 'es2022',
      lib: {
        entry: path.resolve(rootDir, 'src/page-hook/index.ts'),
        name: 'YTSubPageHook',
        formats: ['iife'],
        fileName: () => 'page-hook.js',
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
  });

  // 3. Build ISOLATED world content script (single-file IIFE)
  console.log('[build] Building content.js (ISOLATED world IIFE)...');
  await build({
    root: rootDir,
    publicDir: false,
    logLevel: 'warn',
    build: {
      outDir: path.join(distDir, 'assets'),
      emptyOutDir: false,
      sourcemap: false,
      target: 'es2022',
      lib: {
        entry: path.resolve(rootDir, 'src/content/index.ts'),
        name: 'YTSubContent',
        formats: ['iife'],
        fileName: () => 'content.js',
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
  });

  // 4. Build Background Service Worker (single-file ES module)
  console.log('[build] Building background.js (Service Worker ES)...');
  await build({
    root: rootDir,
    publicDir: false,
    logLevel: 'warn',
    build: {
      outDir: path.join(distDir, 'assets'),
      emptyOutDir: false,
      sourcemap: false,
      target: 'es2022',
      lib: {
        entry: path.resolve(rootDir, 'src/background/index.ts'),
        formats: ['es'],
        fileName: () => 'background.js',
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
  });

  // 5. Copy public/ (manifest.json, icons, assets/ecdict-common.json)
  console.log('[build] Copying public assets...');
  copyDir(publicDir, distDir);

  // 6. Copy LICENSE and THIRD_PARTY_NOTICES.md into dist/
  console.log('[build] Copying LICENSE and THIRD_PARTY_NOTICES.md...');
  for (const noticeFile of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) {
    const srcPath = path.join(rootDir, noticeFile);
    if (!fs.existsSync(srcPath)) {
      throw new Error(`Missing required notice file: ${noticeFile}`);
    }
    fs.copyFileSync(srcPath, path.join(distDir, noticeFile));
  }

  console.log('[build] Done! Unpacked extension is ready at:', distDir);
}

main().catch((err) => {
  console.error('[build] Failed:', err);
  process.exit(1);
});
