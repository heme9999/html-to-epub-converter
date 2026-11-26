import { uint8ToBase64 } from '../epub-engine/image-utils';

const HANDOFF_DB_NAME = 'chapterbind_cover_handoff_db';
const HANDOFF_STORE = 'handoff';
const HANDOFF_KEY = 'pending_epub_v1';
const HANDOFF_LS_KEY = 'chapterbind_cover_handoff_v1';

export interface CoverHandoffPayload {
  fileName: string;
  bytes: Uint8Array;
  createdAt: number;
}

function base64ToUint8(base64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(base64, 'base64'));
  }
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function openHandoffDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(HANDOFF_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(HANDOFF_STORE)) {
        db.createObjectStore(HANDOFF_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open handoff DB'));
  });
}

export async function saveCoverHandoffEpub(fileName: string, bytes: Uint8Array): Promise<void> {
  const payload = {
    fileName,
    bytesBase64: uint8ToBase64(bytes),
    createdAt: Date.now(),
  };

  if (typeof sessionStorage !== 'undefined') {
    try {
      const json = JSON.stringify(payload);
      if (json.length < 3_500_000) {
        sessionStorage.setItem(HANDOFF_LS_KEY, json);
      }
    } catch {
      // Ignore quota exceeded
    }
  }

  if (typeof indexedDB !== 'undefined') {
    try {
      const db = await openHandoffDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(HANDOFF_STORE, 'readwrite');
        tx.objectStore(HANDOFF_STORE).put(payload, HANDOFF_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('Handoff write error'));
      });
      db.close();
    } catch {
      // sessionStorage covers typical sizes
    }
  }
}

export async function consumeCoverHandoffEpub(): Promise<CoverHandoffPayload | null> {
  let raw: { fileName: string; bytesBase64: string; createdAt: number } | null = null;

  if (typeof sessionStorage !== 'undefined') {
    try {
      const json = sessionStorage.getItem(HANDOFF_LS_KEY);
      if (json) {
        raw = JSON.parse(json) as { fileName: string; bytesBase64: string; createdAt: number };
        sessionStorage.removeItem(HANDOFF_LS_KEY);
      }
    } catch {
      raw = null;
    }
  }

  if (typeof indexedDB !== 'undefined') {
    try {
      const db = await openHandoffDb();
      const idbRaw = await new Promise<{ fileName: string; bytesBase64: string; createdAt: number } | undefined>(
        (resolve, reject) => {
          const tx = db.transaction(HANDOFF_STORE, 'readwrite');
          const store = tx.objectStore(HANDOFF_STORE);
          const req = store.get(HANDOFF_KEY);
          req.onsuccess = () => {
            const val = req.result as { fileName: string; bytesBase64: string; createdAt: number } | undefined;
            store.delete(HANDOFF_KEY);
            resolve(val);
          };
          req.onerror = () => reject(req.error ?? new Error('Handoff read error'));
        }
      );
      db.close();
      if (idbRaw && (!raw || idbRaw.createdAt >= raw.createdAt)) {
        raw = idbRaw;
      }
    } catch {
      // Ignore
    }
  }

  if (!raw || !raw.bytesBase64) return null;
  return {
    fileName: raw.fileName,
    bytes: base64ToUint8(raw.bytesBase64),
    createdAt: raw.createdAt,
  };
}
