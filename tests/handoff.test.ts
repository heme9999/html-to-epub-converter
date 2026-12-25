import { describe, expect, it } from 'vitest';
import {
  clearAllHandoffData,
  consumeCoverHandoffEpub,
  consumeToolHandoffFile,
  saveCoverHandoffEpub,
  saveToolHandoffFile,
} from '../src/lib/epub-cover/handoff';

describe('cross-tool handoff storage', () => {
  it('clearAllHandoffData removes pending handoffs but leaves unrelated keys', async () => {
    sessionStorage.setItem('unrelated_key', 'keep');
    await saveCoverHandoffEpub('book.epub', new Uint8Array([1, 2, 3]));
    await saveToolHandoffFile('epub-to-mobi', 'book.epub', new Uint8Array([4, 5, 6]), 'application/epub+zip');

    expect(sessionStorage.getItem('chapterbind_cover_handoff_v1')).not.toBeNull();
    expect(sessionStorage.getItem('chapterbind_tool_handoff_v1_epub-to-mobi')).not.toBeNull();

    await clearAllHandoffData();

    expect(sessionStorage.getItem('chapterbind_cover_handoff_v1')).toBeNull();
    expect(sessionStorage.getItem('chapterbind_tool_handoff_v1_epub-to-mobi')).toBeNull();
    expect(sessionStorage.getItem('unrelated_key')).toBe('keep');
    expect(await consumeCoverHandoffEpub()).toBeNull();
    expect(await consumeToolHandoffFile('epub-to-mobi')).toBeNull();
  });

  it('a saved handoff is consumed exactly once', async () => {
    await saveToolHandoffFile('epub-cover', 'a.epub', new Uint8Array([9, 8, 7]));
    const first = await consumeToolHandoffFile('epub-cover');
    expect(first?.fileName).toBe('a.epub');
    expect(Array.from(first?.bytes ?? [])).toEqual([9, 8, 7]);
    expect(await consumeToolHandoffFile('epub-cover')).toBeNull();
  });
});
