import { unzipSync } from 'fflate';
import { getDirName } from '../epub-engine/file-map';
import { detectImageFormat, inspectImageDimensions } from '../epub-engine/image-utils';
import { parseXmlStrict, resolveEpubZipPath } from './epub-reader';
import type { ParsedEpubBook, StructuralCheckItem } from './types';

const textDecoder = new TextDecoder('utf-8', { fatal: false });

function getLocalElements(root: Document | Element, localName: string): Element[] {
  const out: Element[] = [];
  const all = root.getElementsByTagName('*');
  for (let i = 0; i < all.length; i += 1) {
    const el = all.item(i);
    if (el && (el.localName || el.nodeName.split(':').pop()) === localName) {
      out.push(el);
    }
  }
  return out;
}

/**
 * Runs lightweight structural checks on the output EPUB archive.
 * Note: This is an in-browser structural check, not a full W3C EPUBCheck or bookstore certification.
 */
export function runInBrowserStructuralCheck(params: {
  originalBook: ParsedEpubBook;
  outputBytes: Uint8Array;
  newCoverZipPath: string;
  newCoverMediaType: 'image/jpeg' | 'image/png';
  newCoverManifestId: string;
  coverPageZipPath: string;
  touchedZipPaths: Set<string>;
  removedZipPaths: Set<string>;
}): StructuralCheckItem[] {
  const {
    originalBook,
    outputBytes,
    newCoverZipPath,
    newCoverMediaType,
    newCoverManifestId,
    coverPageZipPath,
    touchedZipPaths,
    removedZipPaths,
  } = params;

  const checks: StructuralCheckItem[] = [];

  // 1. Check first ZIP entry is exact uncompressed mimetype
  let mimetypeOk = false;
  let mimetypeDetail = 'mimetype entry missing or compressed';
  if (outputBytes.length >= 58) {
    const view = new DataView(outputBytes.buffer, outputBytes.byteOffset, outputBytes.byteLength);
    const sig = view.getUint32(0, true);
    const method = view.getUint16(8, true);
    const nameLen = view.getUint16(26, true);
    const extraLen = view.getUint16(28, true);
    const firstName = textDecoder.decode(outputBytes.subarray(30, 30 + nameLen));
    const content = textDecoder.decode(outputBytes.subarray(30 + nameLen, 30 + nameLen + 20));
    if (
      sig === 0x04034b50 &&
      firstName === 'mimetype' &&
      method === 0 &&
      extraLen === 0 &&
      content === 'application/epub+zip'
    ) {
      mimetypeOk = true;
      mimetypeDetail = 'First ZIP entry is uncompressed "application/epub+zip" (extra length 0).';
    }
  }
  checks.push({
    id: 'chk-mimetype',
    label: 'OCF mimetype entry',
    passed: mimetypeOk,
    detail: mimetypeDetail,
  });

  // Unzip output to inspect internal structure
  const outEntries = new Map<string, Uint8Array>();
  try {
    const rawMap = unzipSync(outputBytes);
    for (const [k, v] of Object.entries(rawMap)) {
      if (!k.endsWith('/')) outEntries.set(k, v);
    }
  } catch (err) {
    checks.push({
      id: 'chk-unzip',
      label: 'ZIP archive readable',
      passed: false,
      detail: err instanceof Error ? err.message : 'Failed to unzip generated EPUB.',
    });
    return checks;
  }

  // 2. container.xml & OPF readable
  const containerBytes = outEntries.get('META-INF/container.xml');
  const containerParse = containerBytes ? parseXmlStrict(textDecoder.decode(containerBytes)) : null;
  const opfBytes = outEntries.get(originalBook.opfZipPath);
  const opfParse = opfBytes ? parseXmlStrict(textDecoder.decode(opfBytes)) : null;
  const containerAndOpfOk = Boolean(
    containerParse?.doc && !containerParse.error && opfParse?.doc && !opfParse.error
  );
  checks.push({
    id: 'chk-container-opf',
    label: 'Container & OPF XML readable',
    passed: containerAndOpfOk,
    detail: containerAndOpfOk
      ? `Valid XML in META-INF/container.xml and ${originalBook.opfZipPath}.`
      : 'XML parse error in container.xml or OPF package document.',
  });

  if (!opfParse?.doc) return checks;
  const opfDoc = opfParse.doc;

  // 3. Manifest IDs unique & no newly introduced missing manifest references
  const manifestItems = getLocalElements(opfDoc, 'item');
  const idCounts = new Map<string, number>();
  const opfDir = getDirName(originalBook.opfZipPath);
  const origMissingSet = new Set(
    originalBook.manifest.filter((m) => !m.existsInZip).map((m) => m.zipPath)
  );
  const newMissingHrefs: string[] = [];

  for (const item of manifestItems) {
    const id = item.getAttribute('id')?.trim() ?? '';
    const href = item.getAttribute('href')?.trim() ?? '';
    if (id) idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
    if (href) {
      const resolved = resolveEpubZipPath(opfDir, href, outEntries);
      if (!resolved.exists && !origMissingSet.has(resolved.zipPath)) {
        newMissingHrefs.push(href);
      }
    }
  }

  const duplicateIds = Array.from(idCounts.entries())
    .filter(([, count]) => count > 1)
    .map(([id]) => id);

  checks.push({
    id: 'chk-manifest-refs',
    label: 'Manifest IDs & resource references',
    passed: duplicateIds.length === 0 && newMissingHrefs.length === 0,
    detail:
      duplicateIds.length === 0 && newMissingHrefs.length === 0
        ? `All ${manifestItems.length} manifest IDs are unique with zero dangling references introduced.`
        : `Duplicate IDs: [${duplicateIds.join(', ')}]; New missing hrefs: [${newMissingHrefs.join(', ')}].`,
  });

  // 4. Spine references valid (excluding any pre-existing dangling spine idrefs)
  const origDanglingSpine = new Set(
    originalBook.spine
      .filter((s) => !originalBook.manifest.some((m) => m.id === s.idref))
      .map((s) => s.idref)
  );
  const newDanglingSpine: string[] = [];
  for (const ref of getLocalElements(opfDoc, 'itemref')) {
    const idref = ref.getAttribute('idref')?.trim() ?? '';
    if (idref && !idCounts.has(idref) && !origDanglingSpine.has(idref)) {
      newDanglingSpine.push(idref);
    }
  }
  checks.push({
    id: 'chk-spine',
    label: 'Spine references valid',
    passed: newDanglingSpine.length === 0,
    detail:
      newDanglingSpine.length === 0
        ? 'Every spine itemref maps to an existing manifest item.'
        : `New dangling spine itemrefs: ${newDanglingSpine.join(', ')}`,
  });

  // 5. New cover binary decodable & matches declared media-type
  const coverBytes = outEntries.get(newCoverZipPath);
  const detectedFmt = coverBytes
    ? detectImageFormat(newCoverZipPath, coverBytes, newCoverMediaType)
    : 'unknown';
  const expectedFmt = newCoverMediaType === 'image/jpeg' ? 'jpeg' : 'png';
  const dims = coverBytes ? inspectImageDimensions(coverBytes, newCoverMediaType) : null;
  const coverBinaryOk = Boolean(coverBytes && detectedFmt === expectedFmt && dims && dims.width > 0);
  checks.push({
    id: 'chk-new-cover-binary',
    label: 'New cover resource valid',
    passed: coverBinaryOk,
    detail: coverBinaryOk
      ? `${newCoverZipPath} (${newCoverMediaType}, ${dims?.width}×${dims?.height} px) stored cleanly.`
      : `Cover file ${newCoverZipPath} is missing or failed header validation.`,
  });

  // 6. Cover declaration matches EPUB version & has no conflicting declarations
  const coverPropItems = manifestItems.filter((el) =>
    (el.getAttribute('properties') ?? '').split(/\s+/).includes('cover-image')
  );
  const metaCoverEls = getLocalElements(opfDoc, 'meta').filter(
    (m) => m.getAttribute('name')?.trim().toLowerCase() === 'cover'
  );
  let declOk = false;
  let declDetail = '';
  if (originalBook.majorVersion === 3) {
    declOk =
      coverPropItems.length === 1 &&
      coverPropItems[0]?.getAttribute('id') === newCoverManifestId &&
      metaCoverEls.length <= 1 &&
      (metaCoverEls.length === 0 || metaCoverEls[0]?.getAttribute('content') === newCoverManifestId);
    declDetail = declOk
      ? `EPUB 3 manifest item "${newCoverManifestId}" holds sole cover-image property.`
      : `Unexpected EPUB 3 cover declaration state (cover-image items: ${coverPropItems.length}).`;
  } else {
    declOk =
      metaCoverEls.length === 1 &&
      metaCoverEls[0]?.getAttribute('content') === newCoverManifestId &&
      coverPropItems.length === 0;
    declDetail = declOk
      ? `EPUB 2 <meta name="cover" content="${newCoverManifestId}"/> points cleanly to manifest item.`
      : `Unexpected EPUB 2 cover declaration state (meta tags: ${metaCoverEls.length}).`;
  }
  checks.push({
    id: 'chk-cover-declaration',
    label: `EPUB ${originalBook.majorVersion} cover declaration`,
    passed: declOk,
    detail: declDetail,
  });

  // 7. Cover XHTML image link valid
  const coverXhtmlBytes = outEntries.get(coverPageZipPath);
  let coverPageOk = false;
  if (coverXhtmlBytes) {
    const xhtmlParse = parseXmlStrict(textDecoder.decode(coverXhtmlBytes));
    if (xhtmlParse.doc && !xhtmlParse.error) {
      const pageDir = getDirName(coverPageZipPath);
      const imgs = [
        ...getLocalElements(xhtmlParse.doc, 'img'),
        ...getLocalElements(xhtmlParse.doc, 'image'),
      ];
      coverPageOk = imgs.some((img) => {
        const ref =
          img.getAttribute('src') ||
          img.getAttribute('href') ||
          img.getAttribute('xlink:href') ||
          '';
        return ref ? resolveEpubZipPath(pageDir, ref, outEntries).zipPath === newCoverZipPath : false;
      });
    }
  }
  checks.push({
    id: 'chk-cover-page',
    label: 'Cover XHTML page link',
    passed: coverPageOk,
    detail: coverPageOk
      ? `${coverPageZipPath} is well-formed XML referencing ${newCoverZipPath}.`
      : `Cover XHTML page ${coverPageZipPath} failed XML validation or image href check.`,
  });

  // 8. Non-cover entries preserved byte-for-byte
  let preservedOk = true;
  let mismatchPath = '';
  for (const [origPath, origData] of originalBook.entries.entries()) {
    if (touchedZipPaths.has(origPath) || removedZipPaths.has(origPath)) continue;
    const outData = outEntries.get(origPath);
    if (!outData || outData.length !== origData.length) {
      preservedOk = false;
      mismatchPath = origPath;
      break;
    }
    for (let i = 0; i < origData.length; i += 1) {
      if (origData[i] !== outData[i]) {
        preservedOk = false;
        mismatchPath = origPath;
        break;
      }
    }
    if (!preservedOk) break;
  }
  checks.push({
    id: 'chk-noncover-preserved',
    label: 'Non-cover content untouched',
    passed: preservedOk,
    detail: preservedOk
      ? 'All chapters, stylesheets, fonts, and other images retained exact original bytes.'
      : `Unexpected modification detected on "${mismatchPath}".`,
  });

  return checks;
}
