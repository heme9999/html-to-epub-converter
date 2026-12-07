/**
 * Spec-compliant PalmDOC (LZ77) compressor, decompressor, and UTF-8-safe 4096-byte record splitter
 * used for Mobipocket (.mobi) binary packaging and structural verification.
 */

export const PALMDOC_MAX_RECORD_SIZE = 4096;

/**
 * Splits a UTF-8 byte buffer into chunks of at most `maxRecordSize` bytes (default 4096)
 * without ever splitting inside a multi-byte UTF-8 character sequence.
 */
export function splitUtf8IntoPalmDocRecords(
  bytes: Uint8Array,
  maxRecordSize = PALMDOC_MAX_RECORD_SIZE
): Uint8Array[] {
  if (bytes.length === 0) {
    return [new Uint8Array(0)];
  }
  const chunks: Uint8Array[] = [];
  let offset = 0;

  while (offset < bytes.length) {
    let end = Math.min(offset + maxRecordSize, bytes.length);
    if (end < bytes.length) {
      // Walk back past any UTF-8 continuation bytes (10xxxxxx)
      let safeEnd = end;
      while (safeEnd > offset && (bytes[safeEnd]! & 0xc0) === 0x80) {
        safeEnd -= 1;
      }
      if (safeEnd > offset) {
        end = safeEnd;
      }
    }
    chunks.push(bytes.subarray(offset, end));
    offset = end;
  }

  return chunks;
}

/**
 * Compresses a single PalmDOC text record using standard PalmDOC LZ77 encoding (compression = 2).
 */
export function compressPalmDoc(input: Uint8Array): Uint8Array {
  const len = input.length;
  if (len === 0) return new Uint8Array(0);

  const out: number[] = [];
  let i = 0;

  while (i < len) {
    // 1. Search backward window (up to 2047 bytes) for longest LZ77 match (length 3..10)
    if (i > 0 && i + 3 <= len) {
      const maxDist = Math.min(i, 2047);
      const maxMatchLen = Math.min(10, len - i);
      let bestLen = 0;
      let bestDist = 0;

      // Scan backward for a 3-byte prefix match
      const b0 = input[i]!;
      const b1 = input[i + 1]!;
      const b2 = input[i + 2]!;

      for (let dist = 1; dist <= maxDist; dist += 1) {
        const start = i - dist;
        if (input[start] !== b0 || input[start + 1] !== b1 || input[start + 2] !== b2) {
          continue;
        }
        let matchLen = 3;
        while (matchLen < maxMatchLen && input[start + matchLen] === input[i + matchLen]) {
          matchLen += 1;
        }
        if (matchLen > bestLen) {
          bestLen = matchLen;
          bestDist = dist;
          if (bestLen === maxMatchLen) break;
        }
      }

      if (bestLen >= 3) {
        const pair = 0x8000 | (bestDist << 3) | (bestLen - 3);
        out.push((pair >> 8) & 0xff, pair & 0xff);
        i += bestLen;
        continue;
      }
    }

    const byte = input[i]!;

    // 2. Space + printable ASCII 0x40..0x7E compressed into 1 byte (0xC0..0xFE)
    if (byte === 0x20 && i + 1 < len) {
      const next = input[i + 1]!;
      if (next >= 0x40 && next <= 0x7e) {
        out.push(next ^ 0x80);
        i += 2;
        continue;
      }
    }

    // 3. Single literal 0x00 or 0x09..0x7F
    if (byte === 0x00 || (byte >= 0x09 && byte <= 0x7f)) {
      out.push(byte);
      i += 1;
      continue;
    }

    // 4. Bytes requiring explicit 1..8 raw-literal run prefix (0x01..0x08 or 0x80..0xFF)
    const runStart = i;
    let runLen = 0;
    while (runLen < 8 && i + runLen < len) {
      const c = input[i + runLen]!;
      if (c === 0x00 || (c >= 0x09 && c <= 0x7f)) {
        break;
      }
      runLen += 1;
    }
    out.push(runLen);
    for (let k = 0; k < runLen; k += 1) {
      out.push(input[runStart + k]!);
    }
    i += runLen;
  }

  return new Uint8Array(out);
}

/**
 * Decompresses a PalmDOC LZ77 compressed record back into exact raw UTF-8 bytes.
 */
export function decompressPalmDoc(compressed: Uint8Array): Uint8Array {
  const out: number[] = [];
  let i = 0;
  const len = compressed.length;

  while (i < len) {
    const c = compressed[i++]!;
    if (c === 0x00) {
      out.push(0x00);
    } else if (c >= 0x01 && c <= 0x08) {
      for (let k = 0; k < c && i < len; k += 1) {
        out.push(compressed[i++]!);
      }
    } else if (c >= 0x09 && c <= 0x7f) {
      out.push(c);
    } else if (c >= 0x80 && c <= 0xbf) {
      if (i >= len) break;
      const next = compressed[i++]!;
      const pair = ((c << 8) | next) & 0x3fff;
      const dist = pair >> 3;
      const copyLen = (pair & 0x07) + 3;
      if (dist <= 0 || dist > out.length) {
        throw new Error(`Invalid PalmDOC back-reference distance ${dist} at output offset ${out.length}.`);
      }
      for (let k = 0; k < copyLen; k += 1) {
        out.push(out[out.length - dist]!);
      }
    } else {
      // 0xC0..0xFF => space + (c ^ 0x80)
      out.push(0x20, c ^ 0x80);
    }
  }

  return new Uint8Array(out);
}
