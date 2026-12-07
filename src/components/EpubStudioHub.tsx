import { useRef, useState } from 'react';
import { saveCoverHandoffEpub, saveToolHandoffFile } from '@/lib/epub-cover';

interface DetectedDropFile {
  fileName: string;
  size: number;
  kind: 'html' | 'epub' | 'kindle' | 'unsupported';
  bytes: Uint8Array;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function classifyFile(fileName: string): DetectedDropFile['kind'] {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.html') || lower.endsWith('.htm') || lower.endsWith('.xhtml')) {
    return 'html';
  }
  if (lower.endsWith('.epub')) {
    return 'epub';
  }
  if (
    lower.endsWith('.azw3') ||
    lower.endsWith('.kf8') ||
    lower.endsWith('.mobi') ||
    lower.endsWith('.prc') ||
    lower.endsWith('.azw')
  ) {
    return 'kindle';
  }
  return 'unsupported';
}

export default function EpubStudioHub() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [pendingFile, setPendingFile] = useState<DetectedDropFile | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isRouting, setIsRouting] = useState(false);

  const openInTool = async (
    target: 'html-to-epub' | 'epub-to-mobi' | 'epub-cover' | 'azw3-converter',
    file: DetectedDropFile
  ) => {
    setIsRouting(true);
    setStatusMessage(`Opening "${file.fileName}"…`);
    try {
      if (target === 'epub-cover') {
        await saveCoverHandoffEpub(file.fileName, file.bytes);
        window.location.assign('/epub-cover-converter/?from=converter');
        return;
      }
      if (target === 'epub-to-mobi') {
        await saveToolHandoffFile('epub-to-mobi', file.fileName, file.bytes, 'application/epub+zip');
        window.location.assign('/epub-to-mobi/?from=hub');
        return;
      }
      if (target === 'azw3-converter') {
        await saveToolHandoffFile(
          'azw3-converter',
          file.fileName,
          file.bytes,
          'application/octet-stream'
        );
        window.location.assign('/azw3-converter/?from=hub');
        return;
      }
      await saveToolHandoffFile('html-to-epub', file.fileName, file.bytes, 'text/html');
      window.location.assign('/html-to-epub/?from=hub');
    } catch (err) {
      setIsRouting(false);
      setStatusMessage(null);
      setErrorMessage(err instanceof Error ? err.message : 'Could not transfer file to tool.');
    }
  };

  const handleSelectedFiles = async (files: FileList | File[] | null) => {
    if (!files || files.length === 0) return;
    setErrorMessage(null);
    setStatusMessage(null);
    const first = files[0]!;
    if (first.size > 50 * 1024 * 1024) {
      setErrorMessage(
        `"${first.name}" (${formatBytes(first.size)}) exceeds the 50 MB in-browser processing limit.`
      );
      return;
    }

    const kind = classifyFile(first.name);
    if (kind === 'unsupported') {
      setErrorMessage(
        `"${first.name}" is not a supported file type here. Select an .html, .epub, .azw3, .kf8, or .mobi file.`
      );
      return;
    }

    const bytes = new Uint8Array(await first.arrayBuffer());
    const detected: DetectedDropFile = {
      fileName: first.name,
      size: bytes.length,
      kind,
      bytes,
    };

    if (kind === 'html') {
      await openInTool('html-to-epub', detected);
      return;
    }
    if (kind === 'kindle') {
      await openInTool('azw3-converter', detected);
      return;
    }

    // For .epub files, let the user choose between EPUB to MOBI or EPUB Cover Converter
    setPendingFile(detected);
  };

  return (
    <div className="rounded-2xl border border-black/10 bg-white p-4 shadow-xs sm:p-6">
      <input
        ref={fileInputRef}
        type="file"
        accept=".html,.htm,.xhtml,.epub,.azw3,.kf8,.mobi,.prc,.azw"
        hidden
        aria-hidden="true"
        tabIndex={-1}
        className="hidden"
        onChange={(e) => {
          void handleSelectedFiles(e.target.files);
          e.target.value = '';
        }}
      />

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          void handleSelectedFiles(e.dataTransfer.files);
        }}
        className={`flex flex-col items-center justify-between gap-4 rounded-2xl border-2 border-dashed px-5 py-6 text-center transition-colors sm:flex-row sm:text-left ${
          isDragging
            ? 'border-[#0a84ff] bg-[#0a84ff]/[0.06]'
            : 'border-black/15 bg-[#f5f5f7]/65'
        }`}
      >
        <div className="space-y-1">
          <div className="text-sm font-bold text-[#1d1d1f] sm:text-base">
            Quick Start: Drop an HTML, EPUB, AZW3, or MOBI file here
          </div>
          <p className="text-xs leading-relaxed text-[#515154]">
            ChapterBind automatically detects your file format and opens the right browser-local tool with your file preloaded.
          </p>
        </div>

        <button
          type="button"
          disabled={isRouting}
          onClick={() => fileInputRef.current?.click()}
          className="btn-tactile inline-flex min-h-[42px] shrink-0 items-center rounded-xl bg-[#0a84ff] px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-[#0070e0] disabled:opacity-60"
        >
          {isRouting ? 'Opening Tool…' : 'Choose Ebook or HTML File'}
        </button>
      </div>

      {statusMessage && (
        <p role="status" className="mt-3 text-xs font-medium text-[#005bb5]">
          {statusMessage}
        </p>
      )}

      {errorMessage && (
        <div role="alert" className="mt-3 rounded-xl border border-red-300 bg-red-50 px-3.5 py-2.5 text-xs text-red-900">
          {errorMessage}
        </div>
      )}

      {pendingFile && pendingFile.kind === 'epub' && (
        <div className="mt-4 flex flex-col gap-3 rounded-xl border border-[#0a84ff]/25 bg-[#0a84ff]/[0.05] p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 text-xs">
            <div className="truncate font-bold text-[#1d1d1f]" title={pendingFile.fileName}>
              EPUB Ready: {pendingFile.fileName} ({formatBytes(pendingFile.size)})
            </div>
            <p className="mt-0.5 text-[#515154]">Choose which EPUB tool to open this file in:</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isRouting}
              onClick={() => void openInTool('epub-to-mobi', pendingFile)}
              className="btn-tactile rounded-xl bg-[#1d1d1f] px-3.5 py-2 text-xs font-semibold text-white hover:bg-black disabled:opacity-60"
            >
              Convert to MOBI →
            </button>
            <button
              type="button"
              disabled={isRouting}
              onClick={() => void openInTool('epub-cover', pendingFile)}
              className="btn-tactile rounded-xl border border-black/15 bg-white px-3.5 py-2 text-xs font-semibold text-[#1d1d1f] hover:bg-[#f5f5f7] disabled:opacity-60"
            >
              Replace or Add Cover →
            </button>
            <button
              type="button"
              onClick={() => setPendingFile(null)}
              className="rounded-xl px-2.5 py-2 text-xs font-medium text-[#6e6e73] hover:text-[#1d1d1f]"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
