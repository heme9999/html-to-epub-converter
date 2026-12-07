import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { imageToDataUri, LANGUAGE_OPTIONS } from '@/lib/epub-engine';
import {
  consumeCoverHandoffEpub,
  consumeToolHandoffFile,
  createSampleEpub2WithCover,
  createSampleEpub3NoCover,
  createSampleEpub3WithCover,
  parseEpubArchive,
  saveCoverHandoffEpub,
  type ParsedEpubBook,
} from '@/lib/epub-cover';
import { convertParsedEpubToMobi, type MobiBuildResult } from '@/lib/ebook-formats';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function EpubToMobiApp() {
  const [book, setBook] = useState<ParsedEpubBook | null>(null);
  const [bookBytes, setBookBytes] = useState<Uint8Array | null>(null);
  const [isLoadingEpub, setIsLoadingEpub] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [handoffNotice, setHandoffNotice] = useState<string | null>(null);

  const [titleInput, setTitleInput] = useState('');
  const [authorInput, setAuthorInput] = useState('');
  const [languageInput, setLanguageInput] = useState('en');
  const [includeToc, setIncludeToc] = useState(true);
  const [useCompression, setUseCompression] = useState(true);

  const [isConverting, setIsConverting] = useState(false);
  const [convertError, setConvertError] = useState<string | null>(null);
  const [result, setResult] = useState<MobiBuildResult | null>(null);
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const [announceText, setAnnounceText] = useState('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const exportCardRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  const authorId = useId();
  const langId = useId();

  const clearOutput = useCallback(() => {
    setResult(null);
    setConvertError(null);
    setDownloadUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
  }, []);

  useEffect(() => {
    return () => {
      if (downloadUrl) URL.revokeObjectURL(downloadUrl);
    };
  }, [downloadUrl]);

  const loadEpubBytes = useCallback(
    (fileName: string, bytes: Uint8Array, notice?: string) => {
      setIsLoadingEpub(true);
      setLoadError(null);
      setHandoffNotice(notice ?? null);
      clearOutput();
      try {
        const parsed = parseEpubArchive(fileName, bytes);
        setBook(parsed);
        setBookBytes(bytes);
        setTitleInput(parsed.title || 'Untitled Book');
        setAuthorInput(parsed.author || 'Unknown Author');
        setLanguageInput(parsed.language || 'en');
        setAnnounceText(`Loaded EPUB "${parsed.title}" (${parsed.epubVersion}).`);
      } catch (err) {
        setBook(null);
        setBookBytes(null);
        setLoadError(err instanceof Error ? err.message : 'Could not read the selected EPUB file.');
      } finally {
        setIsLoadingEpub(false);
      }
    },
    [clearOutput]
  );

  // Consume incoming handoff from /html-to-epub/ (?from=converter) or / Hub (?from=hub)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const from = params.get('from');
    if (from !== 'converter' && from !== 'hub') return;

    let active = true;
    void (async () => {
      const toolPayload = await consumeToolHandoffFile('epub-to-mobi');
      if (!active) return;
      if (toolPayload) {
        loadEpubBytes(
          toolPayload.fileName,
          toolPayload.bytes,
          from === 'converter'
            ? `Loaded "${toolPayload.fileName}" directly from the HTML to EPUB Converter.`
            : `Loaded "${toolPayload.fileName}" from ChapterBind EPUB Studio.`
        );
        return;
      }
      const coverPayload = await consumeCoverHandoffEpub();
      if (!active || !coverPayload) return;
      loadEpubBytes(
        coverPayload.fileName,
        coverPayload.bytes,
        `Loaded "${coverPayload.fileName}" directly from ChapterBind.`
      );
    })();
    return () => {
      active = false;
    };
  }, [loadEpubBytes]);

  const handleFileChange = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const file = files[0]!;
    if (!file.name.toLowerCase().endsWith('.epub')) {
      setLoadError(`"${file.name}" does not have an .epub extension. Please upload an EPUB file.`);
      return;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    loadEpubBytes(file.name, bytes);
  };

  const handleLoadSample = (kind: 'epub3' | 'epub2' | 'nocover') => {
    const sample =
      kind === 'epub3'
        ? createSampleEpub3WithCover()
        : kind === 'epub2'
          ? createSampleEpub2WithCover()
          : createSampleEpub3NoCover();
    loadEpubBytes(sample.fileName, sample.bytes);
  };

  const handleResetAll = () => {
    clearOutput();
    setBook(null);
    setBookBytes(null);
    setLoadError(null);
    setHandoffNotice(null);
    setTitleInput('');
    setAuthorInput('');
    setLanguageInput('en');
    setAnnounceText('Cleared EPUB to MOBI workspace.');
  };

  const primaryCover = useMemo(() => {
    if (!book) return null;
    return (
      book.coverCandidates.find((c) => c.id === book.selectedCandidateId) ??
      book.coverCandidates.find((c) => c.authoritative && c.existsInZip) ??
      book.coverCandidates[0] ??
      null
    );
  }, [book]);

  const coverPreviewSrc = useMemo(() => {
    if (!primaryCover?.bytes || !primaryCover.mediaType) return null;
    if (primaryCover.mediaType !== 'image/jpeg' && primaryCover.mediaType !== 'image/png') {
      return null;
    }
    return imageToDataUri(primaryCover.bytes, primaryCover.mediaType);
  }, [primaryCover]);

  const spineChapterSummaries = useMemo(() => {
    if (!book) return [];
    const byId = new Map(book.manifest.map((m) => [m.id, m]));
    const coverPages = new Set(
      book.coverCandidates
        .map((c) => c.coverPageZipPath)
        .filter((p): p is string => Boolean(p))
    );
    return book.spine
      .filter((s) => s.linear !== 'no')
      .map((s) => byId.get(s.idref))
      .filter((m): m is NonNullable<typeof m> => {
        if (!m) return false;
        return (
          (m.mediaType === 'application/xhtml+xml' || m.mediaType === 'text/html') &&
          !m.properties.includes('nav') &&
          !coverPages.has(m.zipPath)
        );
      });
  }, [book]);

  const handleConvert = async (e?: React.SyntheticEvent) => {
    e?.preventDefault();
    if (!book) return;
    setIsConverting(true);
    setConvertError(null);
    try {
      const built = await convertParsedEpubToMobi(book, {
        titleOverride: titleInput,
        authorOverride: authorInput,
        languageOverride: languageInput,
        includeToc,
        useCompression,
      });
      if (!built.ok || !built.mobiBytes) {
        setConvertError(built.error || 'Could not generate MOBI file.');
        return;
      }
      const blob = new Blob([built.mobiBytes.slice().buffer], {
        type: 'application/x-mobipocket-ebook',
      });
      const url = URL.createObjectURL(blob);
      setDownloadUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return url;
      });
      setResult(built);
      setAnnounceText(
        `MOBI ready: ${built.fileName} (${formatBytes(built.report.totalBytes)}).`
      );
      setTimeout(() => {
        exportCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }, 60);
    } catch (err) {
      setConvertError(err instanceof Error ? err.message : 'Unexpected conversion error.');
    } finally {
      setIsConverting(false);
    }
  };

  return (
    <div className="space-y-4">
      <input
        ref={fileInputRef}
        type="file"
        accept=".epub,application/epub+zip"
        hidden
        aria-hidden="true"
        tabIndex={-1}
        className="hidden"
        onChange={(e) => {
          void handleFileChange(e.target.files);
          e.target.value = '';
        }}
      />

      <div className="sr-only" aria-live="polite" role="status">
        {announceText}
      </div>

      {/* Top Toolbar */}
      <div className="rounded-2xl border border-black/10 bg-white p-4 shadow-xs sm:p-5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={isLoadingEpub || isConverting}
              onClick={() => fileInputRef.current?.click()}
              className="btn-tactile inline-flex min-h-[42px] items-center rounded-xl bg-[#0a84ff] px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-[#0070e0] disabled:opacity-60"
            >
              Upload EPUB
            </button>
            <button
              type="button"
              disabled={isLoadingEpub || isConverting}
              onClick={() => handleLoadSample('epub3')}
              className="btn-tactile inline-flex min-h-[42px] items-center rounded-xl border border-[#0a84ff]/30 bg-[#0a84ff]/[0.08] px-3.5 py-2 text-xs font-semibold text-[#005bb5] hover:bg-[#0a84ff]/15 sm:text-sm"
            >
              EPUB 3 Sample
            </button>
            <button
              type="button"
              disabled={isLoadingEpub || isConverting}
              onClick={() => handleLoadSample('epub2')}
              className="btn-tactile inline-flex min-h-[42px] items-center rounded-xl border border-black/15 bg-white px-3 py-2 text-xs font-semibold text-[#1d1d1f] hover:bg-black/[0.04]"
            >
              EPUB 2 Sample
            </button>
            <button
              type="button"
              disabled={isLoadingEpub || isConverting}
              onClick={() => handleLoadSample('nocover')}
              className="btn-tactile inline-flex min-h-[42px] items-center rounded-xl border border-black/15 bg-white px-3 py-2 text-xs font-semibold text-[#1d1d1f] hover:bg-black/[0.04]"
            >
              No-Cover Sample
            </button>
            {book && (
              <button
                type="button"
                onClick={handleResetAll}
                className="btn-tactile inline-flex min-h-[42px] items-center rounded-xl px-3 py-2 text-xs font-semibold text-[#b91c1c] hover:bg-red-50"
              >
                Clear &amp; Start Over
              </button>
            )}
          </div>

          {book && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="rounded-lg bg-[#1d1d1f] px-2.5 py-1 font-bold text-white">
                EPUB {book.epubVersion}
              </span>
              <span className="rounded-lg bg-[#f5f5f7] px-2.5 py-1 font-medium text-[#1d1d1f]">
                {formatBytes(book.epubSize)}
              </span>
              <span className="rounded-lg bg-[#f5f5f7] px-2.5 py-1 font-medium text-[#515154]">
                {spineChapterSummaries.length} section{spineChapterSummaries.length === 1 ? '' : 's'}
              </span>
            </div>
          )}
        </div>

        {handoffNotice && (
          <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-medium text-emerald-950">
            {handoffNotice}
          </div>
        )}

        {loadError && (
          <div role="alert" className="mt-3 rounded-xl border border-red-300 bg-red-50 p-3.5 text-xs text-red-900">
            <strong>Could not open EPUB:</strong> {loadError}
          </div>
        )}

        {!book && (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              void handleFileChange(e.dataTransfer.files);
            }}
            className={`mt-4 flex flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-10 text-center transition-colors ${
              isDragging
                ? 'border-[#0a84ff] bg-[#0a84ff]/[0.06]'
                : 'border-black/15 bg-[#f5f5f7]/60'
            }`}
          >
            <div className="mx-auto max-w-xl space-y-2.5">
              <div className="text-base font-bold text-[#1d1d1f] sm:text-lg">
                Drop a DRM-free EPUB 2 or EPUB 3 file here to convert to MOBI
              </div>
              <p className="text-sm leading-relaxed text-[#515154]">
                Unpacks chapters, Table of Contents, metadata, cover artwork, and chapter images locally in your browser and packages a standard PalmDOC/MOBI 6 file.
              </p>
              <div className="flex flex-wrap justify-center gap-2 pt-1 text-xs text-[#6e6e73]">
                <span>Max 50 MB EPUB</span>
                <span>·</span>
                <span>Max 150 MB unpacked</span>
                <span>·</span>
                <span>PalmDOC LZ77 compression</span>
                <span>·</span>
                <span>DRM-free only</span>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Main Loaded Workspace */}
      {book && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[350px_minmax(0,1fr)] lg:items-start">
          {/* Left Panel: Loaded Book Preview & Cover */}
          <section
            aria-label="Loaded EPUB Summary"
            className="rounded-2xl border border-black/10 bg-white p-4 shadow-xs sm:p-5"
          >
            <div className="text-xs font-bold tracking-wide text-[#0a84ff] uppercase">
              Source EPUB · v{book.epubVersion}
            </div>
            <h2 className="mt-1 text-base font-bold text-[#1d1d1f] break-words">
              {book.title}
            </h2>
            <p className="text-xs text-[#515154]">{book.author}</p>

            {book.encryption.hasBlockingDrm && (
              <div role="alert" className="mt-3 rounded-xl border border-red-300 bg-red-50 p-3 text-xs text-red-900">
                <strong>DRM Detected:</strong> This EPUB contains encrypted content and cannot be converted.
              </div>
            )}

            <div className="mt-4 border-t border-black/8 pt-4">
              <div className="text-xs font-bold tracking-wide text-[#515154] uppercase">
                Book Cover
              </div>
              <div className="mt-2.5 flex justify-center rounded-xl border border-black/8 bg-[#f5f5f7]/70 p-3">
                {coverPreviewSrc ? (
                  <img
                    src={coverPreviewSrc}
                    alt={`${book.title} cover preview`}
                    className="max-h-56 w-auto rounded-md border border-black/10 shadow-xs"
                  />
                ) : (
                  <div className="py-8 text-center text-xs text-[#6e6e73]">
                    No cover image embedded in this EPUB.
                  </div>
                )}
              </div>
              {bookBytes && (
                <button
                  type="button"
                  onClick={async () => {
                    await saveCoverHandoffEpub(book.fileName, bookBytes);
                    window.location.assign('/epub-cover-converter/?from=converter');
                  }}
                  className="mt-2.5 w-full rounded-xl border border-black/15 bg-white px-3 py-2 text-xs font-semibold text-[#1d1d1f] hover:border-[#0a84ff] hover:text-[#0a84ff]"
                >
                  Want to replace cover first? Open Cover Converter →
                </button>
              )}
            </div>

            <div className="mt-4 border-t border-black/8 pt-4">
              <div className="text-xs font-bold tracking-wide text-[#515154] uppercase">
                Spine Sections ({spineChapterSummaries.length})
              </div>
              <ul className="mt-2 max-h-48 space-y-1.5 overflow-y-auto text-xs text-[#515154]">
                {spineChapterSummaries.map((item, idx) => (
                  <li
                    key={item.id}
                    className="flex items-center justify-between gap-2 rounded-lg bg-[#f5f5f7] px-2.5 py-1.5"
                  >
                    <span className="min-w-0 truncate" title={item.zipPath}>
                      {idx + 1}. {item.zipPath}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </section>

          {/* Right Panel: MOBI Output Settings & Export */}
          <section aria-label="MOBI Output Settings and Export" className="space-y-4">
            <form
              onSubmit={(e) => void handleConvert(e)}
              className="rounded-2xl border border-black/10 bg-white p-4 shadow-xs sm:p-5"
            >
              <h2 className="text-base font-bold text-[#1d1d1f]">MOBI Output Settings</h2>
              <p className="mt-1 text-xs text-[#515154]">
                Review book metadata and packaging options before exporting your <code>.mobi</code> file.
              </p>

              <div className="mt-4 grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <div>
                  <label htmlFor={titleId} className="mb-1 block text-xs font-semibold text-[#515154]">
                    Book Title
                  </label>
                  <input
                    id={titleId}
                    type="text"
                    value={titleInput}
                    onChange={(e) => {
                      clearOutput();
                      setTitleInput(e.target.value);
                    }}
                    className="w-full rounded-xl border border-black/15 bg-white px-3 py-2 text-sm text-[#1d1d1f] focus:border-[#0a84ff] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor={authorId} className="mb-1 block text-xs font-semibold text-[#515154]">
                    Author
                  </label>
                  <input
                    id={authorId}
                    type="text"
                    value={authorInput}
                    onChange={(e) => {
                      clearOutput();
                      setAuthorInput(e.target.value);
                    }}
                    className="w-full rounded-xl border border-black/15 bg-white px-3 py-2 text-sm text-[#1d1d1f] focus:border-[#0a84ff] focus:outline-none"
                  />
                </div>
              </div>

              <div className="mt-3.5 max-w-xs">
                <label htmlFor={langId} className="mb-1 block text-xs font-semibold text-[#515154]">
                  Language Locale
                </label>
                <select
                  id={langId}
                  value={languageInput}
                  onChange={(e) => {
                    clearOutput();
                    setLanguageInput(e.target.value);
                  }}
                  className="w-full rounded-xl border border-black/15 bg-white px-3 py-2 text-sm text-[#1d1d1f] focus:border-[#0a84ff] focus:outline-none"
                >
                  {LANGUAGE_OPTIONS.map((opt) => (
                    <option key={opt.code} value={opt.code}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="mt-4 space-y-2">
                <label className="flex items-center gap-2 text-xs text-[#515154]">
                  <input
                    type="checkbox"
                    checked={includeToc}
                    onChange={(e) => {
                      clearOutput();
                      setIncludeToc(e.target.checked);
                    }}
                    className="accent-[#0a84ff]"
                  />
                  Include inline clickable Table of Contents (exact byte-offset links)
                </label>
                <label className="flex items-center gap-2 text-xs text-[#515154]">
                  <input
                    type="checkbox"
                    checked={useCompression}
                    onChange={(e) => {
                      clearOutput();
                      setUseCompression(e.target.checked);
                    }}
                    className="accent-[#0a84ff]"
                  />
                  Enable PalmDOC LZ77 compression (smaller file size, standard Kindle format)
                </label>
              </div>

              <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50/75 px-3.5 py-2.5 text-xs leading-relaxed text-amber-950">
                <strong>Kindle Note:</strong> Amazon’s online <em>Send to Kindle</em> now prefers <strong>EPUB</strong> files. Use <strong>MOBI</strong> mainly for USB sideloading onto older Kindle devices, PocketBook, or archival compatibility.
              </div>

              <div className="mt-4">
                <button
                  type="submit"
                  disabled={isConverting || book.encryption.hasBlockingDrm}
                  className="btn-tactile flex min-h-[46px] w-full items-center justify-center rounded-xl bg-[#0a84ff] px-4 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-[#0070e0] disabled:opacity-60"
                >
                  {isConverting ? 'Building MOBI…' : 'Convert to MOBI'}
                </button>
              </div>
            </form>

            {convertError && (
              <div role="alert" className="rounded-2xl border border-red-300 bg-red-50 p-4 text-xs text-red-900">
                <strong>Conversion paused:</strong> {convertError}
              </div>
            )}

            {result?.ok && downloadUrl && (
              <div
                ref={exportCardRef}
                className="rounded-2xl border border-emerald-300 bg-emerald-50/90 p-5 shadow-xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-sm font-bold text-emerald-950">MOBI Ready</div>
                    <p className="mt-0.5 text-xs text-emerald-900">
                      {result.fileName} · {formatBytes(result.report.totalBytes)}
                    </p>
                  </div>
                  <span className="rounded-full bg-emerald-200/80 px-2.5 py-0.5 text-[10px] font-bold text-emerald-950">
                    MOBI 6
                  </span>
                </div>

                <a
                  href={downloadUrl}
                  download={result.fileName}
                  className="btn-tactile mt-3 flex min-h-[44px] w-full items-center justify-center rounded-xl bg-emerald-700 px-4 py-2 text-sm font-bold text-white shadow-xs hover:bg-emerald-800"
                >
                  Download MOBI File
                </a>

                <dl className="mt-3 grid grid-cols-2 gap-2 border-t border-emerald-200 pt-3 text-[11px] text-emerald-950 sm:grid-cols-4">
                  <div>
                    <dt className="text-emerald-800">Chapters</dt>
                    <dd className="font-bold">{result.report.chapterCount}</dd>
                  </div>
                  <div>
                    <dt className="text-emerald-800">Embedded Images</dt>
                    <dd className="font-bold">
                      {result.report.imageCount}
                      {result.report.hasCover ? ' (incl. cover)' : ''}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-emerald-800">Text Records</dt>
                    <dd className="font-bold">{result.report.textRecordCount}</dd>
                  </div>
                  <div>
                    <dt className="text-emerald-800">Compression</dt>
                    <dd className="font-bold">
                      {result.report.compressionMode === 'palmdoc-lz77' ? 'PalmDOC LZ77' : 'None'}
                    </dd>
                  </div>
                </dl>

                {/* Lightweight Binary Structural Checks */}
                <div className="mt-3 rounded-xl border border-emerald-200 bg-white/90 p-3">
                  <div className="text-xs font-bold text-emerald-950">
                    In-Browser Binary Check (PalmDB / MOBI / EXTH / Round-Trip)
                  </div>
                  <ul className="mt-2 space-y-1.5 text-[11px]">
                    {result.report.structuralChecks.map((check) => (
                      <li key={check.id} className="flex items-start gap-2 text-[#1d1d1f]">
                        <span
                          className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold ${
                            check.passed
                              ? 'bg-emerald-100 text-emerald-900'
                              : 'bg-red-100 text-red-900'
                          }`}
                        >
                          {check.passed ? 'PASS' : 'FAIL'}
                        </span>
                        <div>
                          <span className="font-semibold">{check.label}:</span>{' '}
                          <span className="text-[#515154]">{check.detail}</span>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>

                {result.report.warnings.length > 0 && (
                  <div className="mt-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
                    <div className="font-bold">Notes &amp; Warnings</div>
                    <ul className="mt-1 list-disc space-y-1 pl-4 text-[11px]">
                      {result.report.warnings.map((w, i) => (
                        <li key={i}>{w}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      )}

      {/* Opaque Mobile Sticky Action Bar */}
      {book && (
        <div className="sticky bottom-0 z-30 -mx-4 mt-4 border-t border-black/15 bg-white px-4 pt-2.5 pb-[calc(0.65rem+env(safe-area-inset-bottom,0px))] shadow-[0_-4px_14px_rgba(0,0,0,0.08)] lg:hidden">
          <div className="mx-auto flex max-w-xl items-center justify-between gap-3">
            <div className="min-w-0 text-xs">
              <div className="truncate font-bold text-[#1d1d1f]">{titleInput || book.title}</div>
              <div className="text-[11px] text-[#515154]">
                EPUB {book.epubVersion} → MOBI
              </div>
            </div>
            <button
              type="button"
              disabled={isConverting || book.encryption.hasBlockingDrm}
              onClick={() => void handleConvert()}
              className="btn-tactile shrink-0 rounded-xl bg-[#0a84ff] px-4 py-2 text-xs font-bold text-white shadow-xs hover:bg-[#0070e0] disabled:opacity-60"
            >
              {isConverting ? 'Building…' : 'Convert to MOBI'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
