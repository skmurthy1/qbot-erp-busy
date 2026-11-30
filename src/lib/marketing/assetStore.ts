const DB_NAME = 'nexora-marketing';
const DB_VERSION = 1;
const STORE = 'blobs';

export type MediaErrorCode = 'unsupported' | 'quota' | 'unknown';

export class MediaStorageError extends Error {
  code: MediaErrorCode;

  constructor(message: string, code: MediaErrorCode = 'unknown') {
    super(message);
    this.name = 'MediaStorageError';
    this.code = code;
  }
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new MediaStorageError('This browser does not expose IndexedDB.', 'unsupported'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(new MediaStorageError('Could not open the local media library.', 'unknown'));
  });
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      const error = request.error;
      if (error?.name === 'QuotaExceededError') {
        reject(new MediaStorageError('The browser storage quota is full.', 'quota'));
      } else {
        reject(new MediaStorageError('Local media storage failed.', 'unknown'));
      }
    };
  });
}

async function withStore<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => Promise<T>,
): Promise<T> {
  const db = await openDatabase();
  try {
    const transaction = db.transaction(STORE, mode);
    const store = transaction.objectStore(STORE);
    return await work(store);
  } finally {
    db.close();
  }
}

export async function putMediaBlob(key: string, blob: Blob): Promise<void> {
  await withStore('readwrite', (store) => requestToPromise(store.put(blob, key)));
}

export async function getMediaBlob(key: string): Promise<Blob | null> {
  const value = await withStore('readonly', (store) => requestToPromise(store.get(key)));
  return value instanceof Blob ? value : null;
}

export async function deleteMediaBlob(key: string): Promise<void> {
  await withStore('readwrite', (store) => requestToPromise(store.delete(key)));
}

export async function clearMediaStore(): Promise<void> {
  await withStore('readwrite', (store) => requestToPromise(store.clear()));
}

export interface StorageEstimate {
  usage: number;
  quota: number;
}

export async function mediaStorageEstimate(): Promise<StorageEstimate | null> {
  if (!navigator.storage?.estimate) return null;
  try {
    const estimate = await navigator.storage.estimate();
    return { usage: estimate.usage ?? 0, quota: estimate.quota ?? 0 };
  } catch {
    return null;
  }
}
