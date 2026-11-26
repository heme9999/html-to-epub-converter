import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { JSDOM } from 'jsdom';
import {
  applyEpubCoverUpdate,
  createSampleCoverArtworkPng,
  createSampleEpub2WithCover,
  createSampleEpub3NoCover,
  createSampleEpub3WithCover,
  parseEpubArchive,
} from '../src/lib/epub-cover/index.ts';

const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>');
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  DOMParser: dom.window.DOMParser,
  XMLSerializer: dom.window.XMLSerializer,
  Node: dom.window.Node,
  Element: dom.window.Element,
  HTMLElement: dom.window.HTMLElement,
});

const verifyDir = path.resolve('/tmp/verify-cover-epubs');
const publicSampleDir = path.resolve('public/samples');
fs.mkdirSync(verifyDir, { recursive: true });
fs.mkdirSync(publicSampleDir, { recursive: true });

function main() {
  const newArt = createSampleCoverArtworkPng(800, 1280, 'emerald');

  // 1. EPUB 3 sample: save original + modified
  const s3 = createSampleEpub3WithCover();
  fs.writeFileSync(path.join(verifyDir, '01-epub3-orig.epub'), s3.bytes);
  fs.writeFileSync(path.join(publicSampleDir, 'chapterbind-sample-epub3.epub'), s3.bytes);
  const b3 = parseEpubArchive(s3.fileName, s3.bytes);
  const r3 = applyEpubCoverUpdate({
    book: b3,
    newCoverBytes: newArt,
    newCoverMediaType: 'image/png',
    newCoverWidth: 800,
    newCoverHeight: 1280,
    now: new Date('2026-11-26T12:00:00Z'),
  });
  if (!r3.ok || !r3.epubBytes) throw new Error('EPUB 3 cover update failed');
  fs.writeFileSync(path.join(verifyDir, '02-epub3-updated.epub'), r3.epubBytes);

  // 2. EPUB 2 sample: save original + modified
  const s2 = createSampleEpub2WithCover();
  fs.writeFileSync(path.join(verifyDir, '03-epub2-orig.epub'), s2.bytes);
  fs.writeFileSync(path.join(publicSampleDir, 'chapterbind-sample-epub2.epub'), s2.bytes);
  const b2 = parseEpubArchive(s2.fileName, s2.bytes);
  const r2 = applyEpubCoverUpdate({
    book: b2,
    newCoverBytes: newArt,
    newCoverMediaType: 'image/png',
    newCoverWidth: 800,
    newCoverHeight: 1280,
    now: new Date('2026-11-26T12:00:00Z'),
  });
  if (!r2.ok || !r2.epubBytes) throw new Error('EPUB 2 cover update failed');
  fs.writeFileSync(path.join(verifyDir, '04-epub2-updated.epub'), r2.epubBytes);

  // 3. No-cover EPUB 3 sample: save original + modified
  const sn = createSampleEpub3NoCover();
  fs.writeFileSync(path.join(verifyDir, '05-nocover-orig.epub'), sn.bytes);
  fs.writeFileSync(path.join(publicSampleDir, 'chapterbind-sample-nocover.epub'), sn.bytes);
  const bn = parseEpubArchive(sn.fileName, sn.bytes);
  const rn = applyEpubCoverUpdate({
    book: bn,
    newCoverBytes: newArt,
    newCoverMediaType: 'image/png',
    newCoverWidth: 800,
    newCoverHeight: 1280,
    now: new Date('2026-11-26T12:00:00Z'),
  });
  if (!rn.ok || !rn.epubBytes) throw new Error('No-cover EPUB update failed');
  fs.writeFileSync(path.join(verifyDir, '06-nocover-updated.epub'), rn.epubBytes);

  // 4. Generate 1600x2560 real JPEG artwork via macOS sips and verify all 3 paths with image/jpeg
  const tmpPng = path.join(verifyDir, 'cover-1600x2560-src.png');
  const tmpJpg = path.join(verifyDir, 'cover-1600x2560.jpg');
  fs.writeFileSync(tmpPng, createSampleCoverArtworkPng(1600, 2560, 'emerald'));
  execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '90', tmpPng, '--out', tmpJpg], {
    stdio: 'pipe',
  });
  const jpgBytes = new Uint8Array(fs.readFileSync(tmpJpg));

  const j3 = applyEpubCoverUpdate({
    book: parseEpubArchive(s3.fileName, s3.bytes),
    newCoverBytes: jpgBytes,
    newCoverMediaType: 'image/jpeg',
    newCoverWidth: 1600,
    newCoverHeight: 2560,
    now: new Date('2026-11-26T12:00:00Z'),
  });
  if (!j3.ok || !j3.epubBytes) throw new Error('EPUB 3 JPEG 1600x2560 update failed');
  fs.writeFileSync(path.join(verifyDir, '07-epub3-jpeg-1600x2560.epub'), j3.epubBytes);

  const j2 = applyEpubCoverUpdate({
    book: parseEpubArchive(s2.fileName, s2.bytes),
    newCoverBytes: jpgBytes,
    newCoverMediaType: 'image/jpeg',
    newCoverWidth: 1600,
    newCoverHeight: 2560,
    now: new Date('2026-11-26T12:00:00Z'),
  });
  if (!j2.ok || !j2.epubBytes) throw new Error('EPUB 2 JPEG 1600x2560 update failed');
  fs.writeFileSync(path.join(verifyDir, '08-epub2-jpeg-1600x2560.epub'), j2.epubBytes);

  const jn = applyEpubCoverUpdate({
    book: parseEpubArchive(sn.fileName, sn.bytes),
    newCoverBytes: jpgBytes,
    newCoverMediaType: 'image/jpeg',
    newCoverWidth: 1600,
    newCoverHeight: 2560,
    now: new Date('2026-11-26T12:00:00Z'),
  });
  if (!jn.ok || !jn.epubBytes) throw new Error('No-cover JPEG 1600x2560 update failed');
  fs.writeFileSync(path.join(verifyDir, '09-nocover-jpeg-1600x2560.epub'), jn.epubBytes);

  console.log('Generated PNG & JPEG (1600x2560) cover verification EPUBs in', verifyDir);
}

main();
