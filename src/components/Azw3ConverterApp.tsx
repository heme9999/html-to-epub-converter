import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { imageToDataUri } from '@/lib/epub-engine';
import { consumeToolHandoffFile, saveCoverHandoffEpub } from '@/lib/epub-cover';
import {
  convertParsedKindleBook,
  createSampleKindleBook,
  parseKindleBook,
  type Azw3ConversionResult,
  type Azw3OutputFormat,
  type ParsedKindleBook,
} from '@/lib/ebook-formats';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function Azw3ConverterApp() {
  const [book, setBook] = useState<ParsedKindleBook | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [handoffNotice, setHandoffNotice] = useState<string | null>(null);

  const [outputFormat, setOutputFormat] = useState<Azw3OutputFormat>('epub');
  const [titleInput, setTitleInput] = useState('');
  const [authorInput, setAuthorInput] = useState('');
  const [activeChapterIdx, setActiveChapterIdx] = useState(0);

  const [isConverting, setIsConverting] = useState(false);
  const [convertError, setConvertError] = useState<string | null>(null);
  const [result, setResult] = useState<Azw3ConversionResult | null>(null);
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const [announceText, setAnnounceText] = useState('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const exportCardRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  const authorId = useId();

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

  const loadKindleBytes = useCallback(
    async (fileName: string, bytes: Uint8Array, notice?: string) => {
      setIsLoading(true);
      setLoadError(null);
      setHandoffNotice(notice ?? null);
      clearOutput();
      try {
        const parsed = await parseKindleBook(fileName, bytes);
        setBook(parsed);
        setTitleInput(parsed.title);
        setAuthorInput(parsed.author);
        setActiveChapterIdx(0);
        setAnnounceText(
          `Loaded "${parsed.title}" (${parsed.chapters.length} chapter(s)).`
        );
      } catch (err) {
        setBook(null);
        setLoadError(err instanceof Error ? err.message : 'Could not parse the selected file.');
      } finally {
        setIsLoading(false);
      }
    },
    [clearOutput]
  );

  // Consume incoming handoff from / Hub (?from=hub)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('from') !== 'hub') return;

    let active = true;
    void consumeToolHandoffFile('azw3-converter').then((payload) => {
      if (!active || !payload) return;
      void loadKindleBytes(
        payload.fileName,
        payload.bytes,
        `Loaded "${payload.fileName}" from ChapterBind EPUB Studio.`
      );
    });
    return () => {
      active = false;
    };
  }, [loadKindleBytes]);

  const handleFileChange = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const file = files[0]!;
    const bytes = new Uint8Array(await file.arrayBuffer());
    await loadKindleBytes(file.name, bytes);
  };

  const handleLoadSample = async () => {
    const sample = createSampleKindleBook();
    await loadKindleBytes(
      sample.fileName,
      sample.bytes,
      'Loaded original DRM-free Kindle sample book.'
    );
  };

  const handleReset = () => {
    clearOutput();
    setBook(null);
    setLoadError(null);
    setHandoffNotice(null);
    setTitleInput('');
    setAuthorInput('');
    setActiveChapterIdx(0);
    setAnnounceText('Cleared AZW3 Converter workspace.');
  };

  const coverSrc = useMemo(() => {
    if (!book?.coverImage) return null;
    return imageToDataUri(book.coverImage.bytes, book.coverImage.mediaType);
  }, [book]);

  const activeChapterPreviewText = useMemo(() => {
    if (!book || !book.chapters[activeChapterIdx]) return '';
    return book.chapters[activeChapterIdx]!.html
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 700);
  }, [book, activeChapterIdx]);

  const handleConvert = async (e?: React.SyntheticEvent) => {
    e?.preventDefault();
    if (!book) return;
    setIsConverting(true);
    setConvertError(null);
    try {
      const converted = await convertParsedKindleBook({
        book,
        outputFormat,
        titleOverride: titleInput,
        authorOverride: authorInput,
      });
      if (!converted.ok || !converted.bytes) {
        setConvertError(converted.error || 'Conversion failed.');
        return;
      }
      const blob = new Blob([converted.bytes.slice().buffer], {
        type: converted.mimeType || 'application/octet-stream',
      });
      const url = URL.createObjectURL(blob);
      setDownloadUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return url;
      });
      setResult(converted);
      setAnnounceText(
        `Converted to ${outputFormat.toUpperCase()}: ${converted.fileName} (${formatBytes(converted.report.outputBytes)}).`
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
        accept=".azw3,.kf8,.mobi,.prc,.azw"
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
              disabled={isLoading || isConverting}
              onClick={() => fileInputRef.current?.click()}
              className="btn-tactile inline-flex min-h-[42px] items-center rounded-xl bg-[#0a84ff] px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-[#0070e0] disabled:opacity-60"
            >
              Upload AZW3 / KF8 / MOBI
            </button>
            <button
              type="button"
              disabled={isLoading || isConverting}
              onClick={() => void handleLoadSample()}
              className="btn-tactile inline-flex min-h-[42px] items-center rounded-xl border border-[#0a84ff]/30 bg-[#0a84ff]/[0.08] px-3.5 py-2 text-xs font-semibold text-[#005bb5] hover:bg-[#0a84ff]/15 sm:text-sm"
            >
              Try Sample Book
            </button>
            {book && (
              <button
                type="button"
                onClick={handleReset}
                className="btn-tactile inline-flex min-h-[42px] items-center rounded-xl px-3 py-2 text-xs font-semibold text-[#b91c1c] hover:bg-red-50"
              >
                Clear &amp; Start Over
              </button>
            )}
          </div>

          {book && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="rounded-lg bg-[#1d1d1f] px-2.5 py-1 font-bold text-white uppercase">
                {book.format === 'azw3-kf8' ? 'AZW3 / KF8' : 'MOBI / PalmDB'}
              </span>
              <span className="rounded-lg bg-[#f5f5f7] px-2.5 py-1 font-medium text-[#1d1d1f]">
                {formatBytes(book.sourceSize)}
              </span>
              <span className="rounded-lg bg-[#f5f5f7] px-2.5 py-1 font-medium text-[#515154]">
                {book.chapters.length} chapter{book.chapters.length === 1 ? '' : 's'}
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
            <strong>Could not open book:</strong> {loadError}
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
                Drop a DRM-free AZW3, KF8, or MOBI file here to convert
              </div>
              <p className="text-sm leading-relaxed text-[#515154]">
                Extract chapters, metadata, cover artwork, and embedded images in your browser and export to standards-compliant <strong>EPUB 3</strong>, legacy <strong>MOBI</strong>, or standalone <strong>HTML</strong>.
              </p>
              <div className="flex flex-wrap justify-center gap-2 pt-1 text-xs text-[#6e6e73]">
                <span>Max 50 MB</span>
                <span>·</span>
                <span>AZW3 / KF8 / MOBI input</span>
                <span>·</span>
                <span>DRM-free files only</span>
                <span>·</span>
                <span>Zero server uploads</span>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Main Loaded Workspace */}
      {book && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[350px_minmax(0,1fr)] lg:items-start">
          {/* Left Panel: Cover & Chapters */}
          <section
            aria-label="Loaded Kindle Book Contents"
            className="rounded-2xl border border-black/10 bg-white p-4 shadow-xs sm:p-5"
          >
            <div className="text-xs font-bold tracking-wide text-[#0a84ff] uppercase">
              Parsed Book · {book.format === 'azw3-kf8' ? 'AZW3 / KF8' : 'MOBI Stream'}
            </div>
            <h2 className="mt-1 text-base font-bold text-[#1d1d1f] break-words">
              {book.title}
            </h2>
            <p className="text-xs text-[#515154]">{book.author}</p>

            <div className="mt-4 border-t border-black/8 pt-4">
              <div className="text-xs font-bold tracking-wide text-[#515154] uppercase">
                Extracted Cover
              </div>
              <div className="mt-2.5 flex justify-center rounded-xl border border-black/8 bg-[#f5f5f7]/70 p-3">
                {coverSrc ? (
                  <img
                    src={coverSrc}
                    alt={`${book.title} extracted cover`}
                    className="max-h-52 w-auto rounded-md border border-black/10 shadow-xs"
                  />
                ) : (
                  <div className="py-8 text-center text-xs text-[#6e6e73]">
                    No cover image embedded.
                  </div>
                )}
              </div>
            </div>

            <div className="mt-4 border-t border-black/8 pt-4">
              <div className="text-xs font-bold tracking-wide text-[#515154] uppercase">
                Chapters ({book.chapters.length})
              </div>
              <ul className="mt-2 max-h-52 space-y-1.5 overflow-y-auto text-xs">
                {book.chapters.map((ch, idx) => (
                  <li key={ch.id}>
                    <button
                      type="button"
                      onClick={() => setActiveChapterIdx(idx)}
                      className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-colors ${
                        activeChapterIdx === idx
                          ? 'bg-[#0a84ff]/10 font-semibold text-[#005bb5]'
                          : 'bg-[#f5f5f7] text-[#1d1d1f] hover:bg-black/[0.06]'
                      }`}
                    >
                      <span className="min-w-0 truncate" title={ch.title}>
                        {idx + 1}. {ch.title}
                      </span>
                      <span className="shrink-0 text-[11px] text-[#6e6e73]">{ch.wordCount}w</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          </section>

          {/* Right Panel: Format Picker, Excerpt & Export */}
          <section aria-label="AZW3 Conversion Settings and Export" className="space-y-4">
            <form
              onSubmit={(e) => void handleConvert(e)}
              className="rounded-2xl border border-black/10 bg-white p-4 shadow-xs sm:p-5"
            >
              <h2 className="text-base font-bold text-[#1d1d1f]">Choose Output Format</h2>

              <fieldset className="mt-3">
                <legend className="sr-only">Target output format</legend>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  {(
                    [
                      {
                        id: 'epub',
                        title: 'EPUB 3 (Recommended)',
                        desc: 'Apple Books, Kobo, Send to Kindle, Calibre',
                      },
                      {
                        id: 'mobi',
                        title: 'MOBI (Legacy)',
                        desc: 'Older Kindle USB sideloading',
                      },
                      {
                        id: 'html',
                        title: 'Clean HTML',
                        desc: 'Single self-contained webpage file',
                      },
                    ] as const
                  ).map((opt) => (
                    <label
                      key={opt.id}
                      className={`cursor-pointer rounded-xl border p-3 transition-colors ${
                        outputFormat === opt.id
                          ? 'border-[#0a84ff] bg-[#0a84ff]/[0.06]'
                          : 'border-black/10 bg-[#f5f5f7]/60 hover:bg-[#f5f5f7]'
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <input
                          type="radio"
                          name="azw3OutputFormat"
                          value={opt.id}
                          checked={outputFormat === opt.id}
                          onChange={() => {
                            clearOutput();
                            setOutputFormat(opt.id);
                          }}
                          className="accent-[#0a84ff]"
                        />
                        <span className="text-xs font-bold text-[#1d1d1f]">{opt.title}</span>
                      </div>
                      <p className="mt-1 pl-5 text-[11px] text-[#515154]">{opt.desc}</p>
                    </label>
                  ))}
                </div>
              </fieldset>

              <div className="mt-4 grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <div>
                  <label htmlFor={titleId} className="mb-1 block text-xs font-semibold text-[#515154]">
                    Output Title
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

              {activeChapterPreviewText && (
                <div className="mt-4 rounded-xl border border-black/8 bg-[#f5f5f7]/70 p-3.5">
                  <div className="text-[11px] font-bold tracking-wide text-[#515154] uppercase">
                    Chapter Preview: {book.chapters[activeChapterIdx]?.title}
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-[#1d1d1f]">
                    {activeChapterPreviewText}
                    {activeChapterPreviewText.length >= 700 ? '…' : ''}
                  </p>
                </div>
              )}

              <div className="mt-4">
                <button
                  type="submit"
                  disabled={isConverting}
                  className="btn-tactile flex min-h-[46px] w-full items-center justify-center rounded-xl bg-[#0a84ff] px-4 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-[#0070e0] disabled:opacity-60"
                >
                  {isConverting
                    ? `Converting to ${outputFormat.toUpperCase()}…`
                    : `Convert to ${outputFormat.toUpperCase()}`}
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
                    <div className="text-sm font-bold text-emerald-950">
                      {result.outputFormat.toUpperCase()} Ready
                    </div>
                    <p className="mt-0.5 text-xs text-emerald-900">
                      {result.fileName} · {formatBytes(result.report.outputBytes)}
                    </p>
                  </div>
                  <span className="rounded-full bg-emerald-200/80 px-2.5 py-0.5 text-[10px] font-bold text-emerald-950 uppercase">
                    {result.outputFormat}
                  </span>
                </div>

                <a
                  href={downloadUrl}
                  download={result.fileName}
                  className="btn-tactile mt-3 flex min-h-[44px] w-full items-center justify-center rounded-xl bg-emerald-700 px-4 py-2 text-sm font-bold text-white shadow-xs hover:bg-emerald-800"
                >
                  Download {result.outputFormat.toUpperCase()} File
                </a>

                {result.outputFormat === 'epub' && result.bytes && (
                  <button
                    type="button"
                    onClick={async () => {
                      await saveCoverHandoffEpub(result.fileName || 'book.epub', result.bytes!);
                      window.location.assign('/epub-cover-changer/?from=converter');
                    }}
                    className="btn-tactile mt-2 flex min-h-[40px] w-full items-center justify-center rounded-xl border border-emerald-700/30 bg-white px-4 py-2 text-xs font-semibold text-emerald-950 shadow-2xs hover:border-[#0a84ff] hover:text-[#0a84ff]"
                  >
                    Change EPUB Cover →
                  </button>
                )}

                <dl className="mt-3 grid grid-cols-3 gap-2 border-t border-emerald-200 pt-3 text-[11px] text-emerald-950">
                  <div>
                    <dt className="text-emerald-800">Chapters</dt>
                    <dd className="font-bold">{result.report.chapterCount}</dd>
                  </div>
                  <div>
                    <dt className="text-emerald-800">Images</dt>
                    <dd className="font-bold">{result.report.imageCount}</dd>
                  </div>
                  <div>
                    <dt className="text-emerald-800">Cover</dt>
                    <dd className="font-bold">{result.report.hasCover ? 'Included' : 'None'}</dd>
                  </div>
                </dl>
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
                Export as {outputFormat.toUpperCase()}
              </div>
            </div>
            <button
              type="button"
              disabled={isConverting}
              onClick={() => void handleConvert()}
              className="btn-tactile shrink-0 rounded-xl bg-[#0a84ff] px-4 py-2 text-xs font-bold text-white shadow-xs hover:bg-[#0070e0] disabled:opacity-60"
            >
              {isConverting ? 'Converting…' : `Convert to ${outputFormat.toUpperCase()}`}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
