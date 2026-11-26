import { encodeSolidAndBandsPng } from '../epub-engine/image-utils';
import { buildEpubZip, type ZipEntryInput } from '../epub-engine/zip-writer';

const textEncoder = new TextEncoder();

export function createSampleCoverArtworkPng(
  width = 800,
  height = 1280,
  palette: 'ocean' | 'amber' | 'emerald' = 'emerald'
): Uint8Array {
  const accent: [number, number, number] =
    palette === 'ocean'
      ? [10, 132, 255]
      : palette === 'amber'
        ? [217, 119, 6]
        : [16, 185, 129];
  const bg: [number, number, number] =
    palette === 'ocean'
      ? [15, 23, 42]
      : palette === 'amber'
        ? [38, 26, 20]
        : [17, 34, 30];

  return encodeSolidAndBandsPng(width, height, (x, y, w, h) => {
    // Left vertical accent spine
    if (x < Math.round(w * 0.04)) return accent;
    // Outer frame rule
    const margin = Math.round(w * 0.08);
    if (
      (x >= margin && x <= w - margin && (Math.abs(y - margin) <= 1 || Math.abs(y - (h - margin)) <= 1)) ||
      (y >= margin && y <= h - margin && (Math.abs(x - margin) <= 1 || Math.abs(x - (w - margin)) <= 1))
    ) {
      return [148, 163, 184];
    }
    // Geometric emblem rectangle
    if (
      x >= Math.round(w * 0.18) &&
      x <= Math.round(w * 0.82) &&
      y >= Math.round(h * 0.24) &&
      y <= Math.round(h * 0.46)
    ) {
      return accent;
    }
    // Title rule bars
    if (x >= Math.round(w * 0.18) && x <= Math.round(w * 0.72) && y >= Math.round(h * 0.56) && y <= Math.round(h * 0.59)) {
      return [248, 250, 252];
    }
    if (x >= Math.round(w * 0.18) && x <= Math.round(w * 0.54) && y >= Math.round(h * 0.62) && y <= Math.round(h * 0.64)) {
      return [203, 213, 225];
    }
    return bg;
  });
}

function buildZip(entries: ZipEntryInput[]): Uint8Array {
  return buildEpubZip(entries, new Date('2026-11-26T12:00:00Z'));
}

export function createSampleEpub3WithCover(): {
  fileName: string;
  bytes: Uint8Array;
} {
  const coverPng = createSampleCoverArtworkPng(800, 1280, 'ocean');
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml" />
  </rootfiles>
</container>`;

  const packageOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="en">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:11111111-2222-4333-8444-555555555501</dc:identifier>
    <dc:title>Field Notes on Digital Typography</dc:title>
    <dc:language>en</dc:language>
    <dc:creator>ChapterBind Press</dc:creator>
    <meta property="dcterms:modified">2026-11-26T12:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav" />
    <item id="cover-img" href="images/original-cover.png" media-type="image/png" properties="cover-image" />
    <item id="cover-page" href="cover.xhtml" media-type="application/xhtml+xml" />
    <item id="ch1" href="chapters/ch1.xhtml" media-type="application/xhtml+xml" />
  </manifest>
  <spine>
    <itemref idref="cover-page" />
    <itemref idref="ch1" />
  </spine>
</package>`;

  const navXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="en" lang="en">
<head><meta charset="UTF-8" /><title>Table of Contents</title></head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>Contents</h1>
    <ol>
      <li><a href="chapters/ch1.xhtml">Chapter 1: Reflowable Reading</a></li>
    </ol>
  </nav>
  <nav epub:type="landmarks" hidden="">
    <ol>
      <li><a epub:type="cover" href="cover.xhtml">Cover</a></li>
      <li><a epub:type="bodymatter" href="chapters/ch1.xhtml">Start</a></li>
    </ol>
  </nav>
</body>
</html>`;

  const coverXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="en" lang="en">
<head><meta charset="UTF-8" /><title>Cover</title></head>
<body>
  <section epub:type="cover">
    <img src="images/original-cover.png" alt="Field Notes on Digital Typography Cover" />
  </section>
</body>
</html>`;

  const ch1Xhtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="en" lang="en">
<head><meta charset="UTF-8" /><title>Chapter 1: Reflowable Reading</title></head>
<body>
  <h1>Chapter 1: Reflowable Reading</h1>
  <p>This original EPUB 3 sample includes a cover image, a cover wrapper page, and clean chapter text that remains untouched when replacing the cover.</p>
</body>
</html>`;

  return {
    fileName: 'field-notes-epub3-sample.epub',
    bytes: buildZip([
      { path: 'mimetype', data: textEncoder.encode('application/epub+zip'), storeOnly: true },
      { path: 'META-INF/container.xml', data: textEncoder.encode(containerXml) },
      { path: 'EPUB/package.opf', data: textEncoder.encode(packageOpf) },
      { path: 'EPUB/nav.xhtml', data: textEncoder.encode(navXhtml) },
      { path: 'EPUB/cover.xhtml', data: textEncoder.encode(coverXhtml) },
      { path: 'EPUB/images/original-cover.png', data: coverPng, storeOnly: true },
      { path: 'EPUB/chapters/ch1.xhtml', data: textEncoder.encode(ch1Xhtml) },
    ]),
  };
}

export function createSampleEpub2WithCover(): {
  fileName: string;
  bytes: Uint8Array;
} {
  const coverPng = createSampleCoverArtworkPng(800, 1280, 'amber');
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml" />
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="uid" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
    <dc:title>Classic Pocket Almanac (EPUB 2)</dc:title>
    <dc:creator opf:role="aut">Elena Vance</dc:creator>
    <dc:language>en</dc:language>
    <dc:identifier id="uid">urn:uuid:11111111-2222-4333-8444-555555555502</dc:identifier>
    <meta name="cover" content="cover-image-id" />
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml" />
    <item id="cover-image-id" href="images/cover-v2.png" media-type="image/png" />
    <item id="cover" href="cover.xhtml" media-type="application/xhtml+xml" />
    <item id="ch1" href="text/chapter1.xhtml" media-type="application/xhtml+xml" />
  </manifest>
  <spine toc="ncx">
    <itemref idref="cover" />
    <itemref idref="ch1" />
  </spine>
  <guide>
    <reference type="cover" title="Cover" href="cover.xhtml" />
  </guide>
</package>`;

  const tocNcx = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="urn:uuid:11111111-2222-4333-8444-555555555502" />
    <meta name="dtb:depth" content="1" />
    <meta name="dtb:totalPageCount" content="0" />
    <meta name="dtb:maxPageNumber" content="0" />
  </head>
  <docTitle><text>Classic Pocket Almanac (EPUB 2)</text></docTitle>
  <navMap>
    <navPoint id="navPoint-1" playOrder="1">
      <navLabel><text>Chapter 1</text></navLabel>
      <content src="text/chapter1.xhtml" />
    </navPoint>
  </navMap>
</ncx>`;

  const coverXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="en">
<head><title>Cover</title></head>
<body>
  <div><img src="images/cover-v2.png" alt="Classic Pocket Almanac Cover" /></div>
</body>
</html>`;

  const ch1Xhtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="en">
<head><title>Chapter 1</title></head>
<body>
  <h1>Chapter 1</h1>
  <p>This EPUB 2.0 sample uses meta name="cover", guide reference, and toc.ncx.</p>
</body>
</html>`;

  return {
    fileName: 'classic-almanac-epub2-sample.epub',
    bytes: buildZip([
      { path: 'mimetype', data: textEncoder.encode('application/epub+zip'), storeOnly: true },
      { path: 'META-INF/container.xml', data: textEncoder.encode(containerXml) },
      { path: 'OEBPS/content.opf', data: textEncoder.encode(contentOpf) },
      { path: 'OEBPS/toc.ncx', data: textEncoder.encode(tocNcx) },
      { path: 'OEBPS/cover.xhtml', data: textEncoder.encode(coverXhtml) },
      { path: 'OEBPS/images/cover-v2.png', data: coverPng, storeOnly: true },
      { path: 'OEBPS/text/chapter1.xhtml', data: textEncoder.encode(ch1Xhtml) },
    ]),
  };
}

export function createSampleEpub3NoCover(): {
  fileName: string;
  bytes: Uint8Array;
} {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml" />
  </rootfiles>
</container>`;

  const packageOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid" xml:lang="en">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:11111111-2222-4333-8444-555555555503</dc:identifier>
    <dc:title>Minimal Draft Without Cover</dc:title>
    <dc:language>en</dc:language>
    <dc:creator>ChapterBind Studio</dc:creator>
    <meta property="dcterms:modified">2026-11-26T12:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav" />
    <item id="ch1" href="chapters/ch1.xhtml" media-type="application/xhtml+xml" />
  </manifest>
  <spine>
    <itemref idref="ch1" />
  </spine>
</package>`;

  const navXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="en" lang="en">
<head><meta charset="UTF-8" /><title>Table of Contents</title></head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>Contents</h1>
    <ol>
      <li><a href="chapters/ch1.xhtml">Chapter 1: Coverless Manuscript</a></li>
    </ol>
  </nav>
  <nav epub:type="landmarks" hidden="">
    <ol>
      <li><a epub:type="bodymatter" href="chapters/ch1.xhtml">Start</a></li>
    </ol>
  </nav>
</body>
</html>`;

  const ch1Xhtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="en" lang="en">
<head><meta charset="UTF-8" /><title>Chapter 1: Coverless Manuscript</title></head>
<body>
  <h1>Chapter 1: Coverless Manuscript</h1>
  <p>This EPUB 3 sample has no cover image or cover XHTML page yet. Uploading a JPEG or PNG image adds both cleanly.</p>
</body>
</html>`;

  return {
    fileName: 'minimal-draft-no-cover.epub',
    bytes: buildZip([
      { path: 'mimetype', data: textEncoder.encode('application/epub+zip'), storeOnly: true },
      { path: 'META-INF/container.xml', data: textEncoder.encode(containerXml) },
      { path: 'EPUB/package.opf', data: textEncoder.encode(packageOpf) },
      { path: 'EPUB/nav.xhtml', data: textEncoder.encode(navXhtml) },
      { path: 'EPUB/chapters/ch1.xhtml', data: textEncoder.encode(ch1Xhtml) },
    ]),
  };
}
