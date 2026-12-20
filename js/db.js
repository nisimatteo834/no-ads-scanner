// Salvataggio locale delle pagine (IndexedDB), così la scansione non si perde se il browser ricarica la pagina.

const DB_NAME = 'no-ads-scanner';
const STORE = 'pages';
let dbPromise;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

async function tx(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const store = t.objectStore(STORE);
    const result = fn(store);
    t.oncomplete = () => resolve(result && 'result' in result ? result.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export const savePage = page => tx('readwrite', s => s.put(page));
export const deletePage = id => tx('readwrite', s => s.delete(id));
export const clearPages = () => tx('readwrite', s => s.clear());
export async function loadPages() {
  const all = (await tx('readonly', s => s.getAll())) || [];
  return all.sort((a, b) => a.order - b.order);
}
