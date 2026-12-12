import { describe, expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import { buildEpubZip, encodeSolidAndBandsPng, renderProcessedCoverImage, validateCoverSourceBytes } from '../src/lib/epub-engine';
import {
  applyEpubCoverUpdate,
  createSampleCoverArtworkPng,
  createSampleEpub2WithCover,
  createSampleEpub3NoCover,
  createSampleEpub3WithCover,
  parseEpubArchive,
} from '../src/lib/epub-cover';

const encoder = new TextEncoder();

function makeCustomEpub(entries: Array<{ path: string; data: Uint8Array | string; storeOnly?: boolean }>): Uint8Array {
  return buildEpubZip(
    entries.map((e) => ({
      path: e.path,
      data: typeof e.data === 'string' ? encoder.encode(e.data) : e.data,
      storeOnly: e.storeOnly,
    })),
    new Date('2026-11-26T10:00:00Z')
  );
}

describe('EPUB Cover Converter Engine — 11 Mandatory Scenarios', () => {
  it('1. replaces cover in EPUB 2.0 while preserving toc.ncx, chapters, and identifier', async () => {
    const sample = createSampleEpub2WithCover();
    const book = parseEpubArchive(sample.fileName, sample.bytes);
    expect(book.majorVersion).toBe(2);
    expect(book.coverCandidates[0]?.imageZipPath).toBe('OEBPS/images/cover-v2.png');

    const newPng = createSampleCoverArtworkPng(600, 960, 'emerald');
    const processed = await renderProcessedCoverImage('new.png', newPng, 'image/png', {
      targetWidth: 600,
      targetHeight: 960,
      outputFormat: 'image/png',
    });

    const result = applyEpubCoverUpdate({
      book,
      newCoverBytes: processed.bytes,
      newCoverMediaType: processed.mediaType,
      newCoverWidth: processed.width,
      newCoverHeight: processed.height,
    });

    expect(result.ok).toBe(true);
    expect(result.structuralChecks.every((c) => c.passed)).toBe(true);
    expect(result.downloadFileName).toBe('classic-almanac-epub2-sample-new-cover.epub');

    const outZip = unzipSync(result.epubBytes!);
    expect(outZip['OEBPS/images/cover-v2.png']).toBeUndefined();
    expect(outZip['OEBPS/toc.ncx']).toEqual(unzipSync(sample.bytes)['OEBPS/toc.ncx']);
    expect(outZip['OEBPS/text/chapter1.xhtml']).toEqual(unzipSync(sample.bytes)['OEBPS/text/chapter1.xhtml']);

    const outOpf = strFromU8(outZip['OEBPS/content.opf']!);
    expect(outOpf).toContain('urn:uuid:11111111-2222-4333-8444-555555555502');
    expect(outOpf).toContain('name="cover"');
    expect(outOpf).not.toContain('properties="cover-image"');
  });

  it('2. replaces cover in EPUB 3.0, updates dcterms:modified, and removes unused old cover', async () => {
    const sample = createSampleEpub3WithCover();
    const book = parseEpubArchive(sample.fileName, sample.bytes);
    expect(book.majorVersion).toBe(3);
    expect(book.coverCandidates[0]?.imageZipPath).toBe('EPUB/images/original-cover.png');

    const newPng = createSampleCoverArtworkPng(800, 1280, 'emerald');
    const result = applyEpubCoverUpdate({
      book,
      newCoverBytes: newPng,
      newCoverMediaType: 'image/png',
      newCoverWidth: 800,
      newCoverHeight: 1280,
      now: new Date('2026-11-26T21:00:00Z'),
    });

    expect(result.ok).toBe(true);
    expect(result.structuralChecks.every((c) => c.passed)).toBe(true);

    const outZip = unzipSync(result.epubBytes!);
    expect(outZip['EPUB/images/original-cover.png']).toBeUndefined();
    expect(outZip['EPUB/chapters/ch1.xhtml']).toEqual(unzipSync(sample.bytes)['EPUB/chapters/ch1.xhtml']);

    const outOpf = strFromU8(outZip['EPUB/package.opf']!);
    expect(outOpf).toContain('properties="cover-image"');
    // Dual declaration: EPUB 3 packages also carry the EPUB 2 <meta name="cover"> for Kindle
    expect(outOpf).toMatch(/<meta name="cover" content="chapterbind-cover-image[^"]*"\/>/);
    expect(outOpf).toContain('2026-11-26T21:00:00Z');
    expect(outOpf).toContain('urn:uuid:11111111-2222-4333-8444-555555555501');
  });

  it('3. adds a cover image, cover.xhtml, spine entry, and landmark to a coverless EPUB 3', () => {
    const sample = createSampleEpub3NoCover();
    const book = parseEpubArchive(sample.fileName, sample.bytes);
    expect(book.coverCandidates).toHaveLength(0);
    expect(book.issues.some((i) => i.code === 'NO_COVER_DETECTED')).toBe(true);

    const newPng = createSampleCoverArtworkPng(800, 1280, 'ocean');
    const result = applyEpubCoverUpdate({
      book,
      newCoverBytes: newPng,
      newCoverMediaType: 'image/png',
      newCoverWidth: 800,
      newCoverHeight: 1280,
    });

    expect(result.ok).toBe(true);
    expect(result.structuralChecks.every((c) => c.passed)).toBe(true);
    const outZip = unzipSync(result.epubBytes!);
    expect(outZip['EPUB/cover.xhtml']).toBeDefined();
    expect(strFromU8(outZip['EPUB/nav.xhtml']!)).toContain('epub:type="cover"');
    const outOpf = strFromU8(outZip['EPUB/package.opf']!);
    expect(outOpf.indexOf('chapterbind-cover-page')).toBeLessThan(outOpf.indexOf('idref="ch1"'));
  });

  it('4. supports OPF inside deeply nested directories', () => {
    const coverPng = createSampleCoverArtworkPng(400, 640, 'ocean');
    const epubBytes = makeCustomEpub([
      { path: 'mimetype', data: 'application/epub+zip', storeOnly: true },
      {
        path: 'META-INF/container.xml',
        data: `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="books/2026/vol-1/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
      },
      {
        path: 'books/2026/vol-1/package.opf',
        data: `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:nested-1</dc:identifier><dc:title>Nested OPF</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-11-26T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/><item id="oldc" href="art/old.png" media-type="image/png" properties="cover-image"/></manifest><spine><itemref idref="c1"/></spine></package>`,
      },
      {
        path: 'books/2026/vol-1/nav.xhtml',
        data: `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>TOC</title></head><body><nav epub:type="toc"><ol><li><a href="ch1.xhtml">Ch1</a></li></ol></nav></body></html>`,
      },
      {
        path: 'books/2026/vol-1/ch1.xhtml',
        data: `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Ch1</title></head><body><p>Hello nested</p></body></html>`,
      },
      { path: 'books/2026/vol-1/art/old.png', data: coverPng, storeOnly: true },
    ]);

    const book = parseEpubArchive('nested.epub', epubBytes);
    expect(book.opfZipPath).toBe('books/2026/vol-1/package.opf');
    const newPng = createSampleCoverArtworkPng(500, 800, 'emerald');
    const result = applyEpubCoverUpdate({
      book,
      newCoverBytes: newPng,
      newCoverMediaType: 'image/png',
      newCoverWidth: 500,
      newCoverHeight: 800,
    });
    expect(result.ok).toBe(true);
    expect(result.newCoverZipPath?.startsWith('books/2026/vol-1/images/')).toBe(true);
    expect(result.structuralChecks.every((c) => c.passed)).toBe(true);
  });

  it('5. handles paths containing Chinese characters and spaces safely', () => {
    const coverPng = createSampleCoverArtworkPng(400, 640, 'amber');
    const epubBytes = makeCustomEpub([
      { path: 'mimetype', data: 'application/epub+zip', storeOnly: true },
      {
        path: 'META-INF/container.xml',
        data: `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="中文 目录/book 1.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
      },
      {
        path: '中文 目录/book 1.opf',
        data: `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:cjk-1</dc:identifier><dc:title>中文测试书</dc:title><dc:language>zh-CN</dc:language><meta property="dcterms:modified">2026-11-26T00:00:00Z</meta></metadata><manifest><item id="nav" href="导航 目录.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="章节 1.xhtml" media-type="application/xhtml+xml"/><item id="oldc" href="图片 集/原 封面.png" media-type="image/png" properties="cover-image"/></manifest><spine><itemref idref="c1"/></spine></package>`,
      },
      {
        path: '中文 目录/导航 目录.xhtml',
        data: `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>目录</title></head><body><nav epub:type="toc"><ol><li><a href="章节 1.xhtml">第一章</a></li></ol></nav></body></html>`,
      },
      {
        path: '中文 目录/章节 1.xhtml',
        data: `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>第一章</title></head><body><p>正文保持不变</p></body></html>`,
      },
      { path: '中文 目录/图片 集/原 封面.png', data: coverPng, storeOnly: true },
    ]);

    const book = parseEpubArchive('中文 测试.epub', epubBytes);
    expect(book.coverCandidates[0]?.imageZipPath).toBe('中文 目录/图片 集/原 封面.png');
    const result = applyEpubCoverUpdate({
      book,
      newCoverBytes: createSampleCoverArtworkPng(600, 900, 'ocean'),
      newCoverMediaType: 'image/png',
      newCoverWidth: 600,
      newCoverHeight: 900,
    });
    expect(result.ok).toBe(true);
    expect(result.structuralChecks.every((c) => c.passed)).toBe(true);
  });

  it('6. preserves original cover image bytes when reused inside chapter body', () => {
    const sharedImg = createSampleCoverArtworkPng(400, 640, 'ocean');
    const epubBytes = makeCustomEpub([
      { path: 'mimetype', data: 'application/epub+zip', storeOnly: true },
      {
        path: 'META-INF/container.xml',
        data: `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
      },
      {
        path: 'EPUB/package.opf',
        data: `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:shared-1</dc:identifier><dc:title>Shared Img</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-11-26T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="shared" href="images/shared.png" media-type="image/png" properties="cover-image"/><item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>`,
      },
      {
        path: 'EPUB/nav.xhtml',
        data: `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>TOC</title></head><body><nav epub:type="toc"><ol><li><a href="ch1.xhtml">Ch1</a></li></ol></nav></body></html>`,
      },
      {
        path: 'EPUB/ch1.xhtml',
        data: `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Ch1</title></head><body><img src="images/shared.png" alt="Chapter figure" /></body></html>`,
      },
      { path: 'EPUB/images/shared.png', data: sharedImg, storeOnly: true },
    ]);

    const book = parseEpubArchive('shared.epub', epubBytes);
    expect(book.coverCandidates[0]?.reusedInBody).toBe(true);
    expect(book.issues.some((i) => i.code === 'COVER_REUSED_IN_BODY')).toBe(true);

    const result = applyEpubCoverUpdate({
      book,
      newCoverBytes: createSampleCoverArtworkPng(500, 800, 'emerald'),
      newCoverMediaType: 'image/png',
      newCoverWidth: 500,
      newCoverHeight: 800,
    });
    expect(result.ok).toBe(true);
    const outZip = unzipSync(result.epubBytes!);
    // Old shared image MUST remain intact for chapter 1!
    expect(outZip['EPUB/images/shared.png']).toEqual(sharedImg);
    expect(strFromU8(outZip['EPUB/ch1.xhtml']!)).toContain('images/shared.png');
  });

  it('7. detects multiple conflicting cover candidates and resolves cleanly on export', () => {
    const imgA = createSampleCoverArtworkPng(300, 480, 'ocean');
    const imgB = createSampleCoverArtworkPng(300, 480, 'amber');
    const epubBytes = makeCustomEpub([
      { path: 'mimetype', data: 'application/epub+zip', storeOnly: true },
      {
        path: 'META-INF/container.xml',
        data: `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
      },
      {
        path: 'EPUB/package.opf',
        data: `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:conflict-1</dc:identifier><dc:title>Conflicting</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-11-26T00:00:00Z</meta><meta name="cover" content="imgB"/></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="imgA" href="a.png" media-type="image/png" properties="cover-image"/><item id="imgB" href="b.png" media-type="image/png"/><item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>`,
      },
      {
        path: 'EPUB/nav.xhtml',
        data: `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>TOC</title></head><body><nav epub:type="toc"><ol><li><a href="ch1.xhtml">Ch1</a></li></ol></nav></body></html>`,
      },
      {
        path: 'EPUB/ch1.xhtml',
        data: `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Ch1</title></head><body><p>Body</p></body></html>`,
      },
      { path: 'EPUB/a.png', data: imgA, storeOnly: true },
      { path: 'EPUB/b.png', data: imgB, storeOnly: true },
    ]);

    const book = parseEpubArchive('conflict.epub', epubBytes);
    expect(book.hasConflictingDeclarations).toBe(true);
    expect(book.coverCandidates.length).toBeGreaterThanOrEqual(2);

    const result = applyEpubCoverUpdate({
      book,
      newCoverBytes: createSampleCoverArtworkPng(500, 800, 'emerald'),
      newCoverMediaType: 'image/png',
      newCoverWidth: 500,
      newCoverHeight: 800,
    });
    expect(result.ok).toBe(true);
    expect(result.structuralChecks.every((c) => c.passed)).toBe(true);
  });

  it('8. warns on missing declared cover resource and recovers cleanly when replaced', () => {
    const epubBytes = makeCustomEpub([
      { path: 'mimetype', data: 'application/epub+zip', storeOnly: true },
      {
        path: 'META-INF/container.xml',
        data: `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
      },
      {
        path: 'EPUB/package.opf',
        data: `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:missing-cov</dc:identifier><dc:title>Missing Cover</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-11-26T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="cov" href="images/ghost.png" media-type="image/png" properties="cover-image"/><item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>`,
      },
      {
        path: 'EPUB/nav.xhtml',
        data: `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>TOC</title></head><body><nav epub:type="toc"><ol><li><a href="ch1.xhtml">Ch1</a></li></ol></nav></body></html>`,
      },
      {
        path: 'EPUB/ch1.xhtml',
        data: `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Ch1</title></head><body><p>Text</p></body></html>`,
      },
    ]);

    const book = parseEpubArchive('missing.epub', epubBytes);
    expect(book.issues.some((i) => i.code === 'MISSING_COVER_RESOURCE')).toBe(true);

    const result = applyEpubCoverUpdate({
      book,
      newCoverBytes: createSampleCoverArtworkPng(500, 800, 'ocean'),
      newCoverMediaType: 'image/png',
      newCoverWidth: 500,
      newCoverHeight: 800,
    });
    expect(result.ok).toBe(true);
    expect(result.structuralChecks.every((c) => c.passed)).toBe(true);
  });

  it('9. handles malformed XML/corrupt ZIP, distinguishes font obfuscation from DRM, and blocks DRM', () => {
    // 9a. Corrupt ZIP
    expect(() => parseEpubArchive('bad.epub', encoder.encode('not-a-zip'))).toThrow();

    // 9b. Font obfuscation allowed & preserved
    const fontBytes = new Uint8Array([0, 1, 0, 0, 99, 88, 77]);
    const obfEpub = makeCustomEpub([
      { path: 'mimetype', data: 'application/epub+zip', storeOnly: true },
      {
        path: 'META-INF/container.xml',
        data: `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
      },
      {
        path: 'META-INF/encryption.xml',
        data: `<?xml version="1.0"?><encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#"><enc:EncryptedData><enc:EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/><enc:CipherData><enc:CipherReference URI="EPUB/fonts/serif.otf"/></enc:CipherData></enc:EncryptedData></encryption>`,
      },
      {
        path: 'EPUB/package.opf',
        data: `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:font-1</dc:identifier><dc:title>Obfuscated Font</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-11-26T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="f1" href="fonts/serif.otf" media-type="font/otf"/><item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>`,
      },
      {
        path: 'EPUB/nav.xhtml',
        data: `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>TOC</title></head><body><nav epub:type="toc"><ol><li><a href="ch1.xhtml">Ch1</a></li></ol></nav></body></html>`,
      },
      {
        path: 'EPUB/ch1.xhtml',
        data: `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Ch1</title></head><body><p>Text</p></body></html>`,
      },
      { path: 'EPUB/fonts/serif.otf', data: fontBytes, storeOnly: true },
    ]);

    const obfBook = parseEpubArchive('obf.epub', obfEpub);
    expect(obfBook.encryption.hasFontObfuscation).toBe(true);
    expect(obfBook.encryption.hasBlockingDrm).toBe(false);
    const obfRes = applyEpubCoverUpdate({
      book: obfBook,
      newCoverBytes: createSampleCoverArtworkPng(500, 800, 'emerald'),
      newCoverMediaType: 'image/png',
      newCoverWidth: 500,
      newCoverHeight: 800,
    });
    expect(obfRes.ok).toBe(true);
    expect(unzipSync(obfRes.epubBytes!)['EPUB/fonts/serif.otf']).toEqual(fontBytes);

    // 9c. Non-font DRM blocked
    const drmEpub = makeCustomEpub([
      { path: 'mimetype', data: 'application/epub+zip', storeOnly: true },
      {
        path: 'META-INF/container.xml',
        data: `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
      },
      {
        path: 'META-INF/encryption.xml',
        data: `<?xml version="1.0"?><encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#"><enc:EncryptedData><enc:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/><enc:CipherData><enc:CipherReference URI="EPUB/ch1.xhtml"/></enc:CipherData></enc:EncryptedData></encryption>`,
      },
      {
        path: 'EPUB/package.opf',
        data: `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:drm-1</dc:identifier><dc:title>DRM Book</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-11-26T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>`,
      },
      { path: 'EPUB/nav.xhtml', data: '<html xmlns="http://www.w3.org/1999/xhtml"><body/></html>' },
      { path: 'EPUB/ch1.xhtml', data: 'encrypted-bytes' },
    ]);

    const drmBook = parseEpubArchive('drm.epub', drmEpub);
    expect(drmBook.encryption.hasBlockingDrm).toBe(true);
    const drmRes = applyEpubCoverUpdate({
      book: drmBook,
      newCoverBytes: createSampleCoverArtworkPng(400, 640, 'ocean'),
      newCoverMediaType: 'image/png',
      newCoverWidth: 400,
      newCoverHeight: 640,
    });
    expect(drmRes.ok).toBe(false);
    expect(drmRes.issues.some((i) => i.code === 'DRM_PROTECTED')).toBe(true);
  });

  it('10. rejects invalid or oversized cover images clearly', () => {
    const badImg = validateCoverSourceBytes('not-image.jpg', encoder.encode('plain text'));
    expect(badImg.ok).toBe(false);
    if (!badImg.ok) expect(badImg.code).toBe('INVALID_COVER_IMAGE');

    // Oversized dimensions in PNG IHDR (> 25 MP: 6000x5000 = 30 MP)
    const tinyHeaderPng = encodeSolidAndBandsPng(10, 10, () => [0, 0, 0]);
    const spoofed = new Uint8Array(tinyHeaderPng);
    const dv = new DataView(spoofed.buffer);
    dv.setUint32(16, 6000, false);
    dv.setUint32(20, 5000, false);
    const pixelCheck = validateCoverSourceBytes('huge.png', spoofed, 'image/png');
    expect(pixelCheck.ok).toBe(false);
    if (!pixelCheck.ok) expect(pixelCheck.code).toBe('LIMIT_COVER_IMAGE_PIXELS');
  });

  it('11. supports repeated cover replacements cleanly and preserves all non-cover resources byte-for-byte', () => {
    const sample = createSampleEpub3WithCover();
    const book1 = parseEpubArchive(sample.fileName, sample.bytes);
    const res1 = applyEpubCoverUpdate({
      book: book1,
      newCoverBytes: createSampleCoverArtworkPng(600, 960, 'amber'),
      newCoverMediaType: 'image/png',
      newCoverWidth: 600,
      newCoverHeight: 960,
    });
    expect(res1.ok).toBe(true);

    // Re-open the already modified EPUB and replace its cover a second time
    const book2 = parseEpubArchive(res1.downloadFileName!, res1.epubBytes!);
    const res2 = applyEpubCoverUpdate({
      book: book2,
      newCoverBytes: createSampleCoverArtworkPng(700, 1120, 'emerald'),
      newCoverMediaType: 'image/png',
      newCoverWidth: 700,
      newCoverHeight: 1120,
    });
    expect(res2.ok).toBe(true);
    expect(res2.structuralChecks.every((c) => c.passed)).toBe(true);

    const origZip = unzipSync(sample.bytes);
    const finalZip = unzipSync(res2.epubBytes!);
    expect(finalZip['EPUB/chapters/ch1.xhtml']).toEqual(origZip['EPUB/chapters/ch1.xhtml']);
    expect(finalZip['EPUB/nav.xhtml']).toEqual(origZip['EPUB/nav.xhtml']);
  });
  it('12. refuses cover bytes whose real format does not match the declared media-type', () => {
    const sample = createSampleEpub3WithCover();
    const book = parseEpubArchive(sample.fileName, sample.bytes);
    const res = applyEpubCoverUpdate({
      book,
      newCoverBytes: createSampleCoverArtworkPng(400, 640, 'emerald'),
      newCoverMediaType: 'image/jpeg',
      newCoverWidth: 400,
      newCoverHeight: 640,
    });
    expect(res.ok).toBe(false);
    expect(res.issues.some((i) => i.code === 'COVER_FORMAT_MISMATCH')).toBe(true);
  });
});
