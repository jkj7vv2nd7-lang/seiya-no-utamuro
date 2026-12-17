const memoryFallback = new Map<string, string>();

export type StorageErrorCode = 'quota_exceeded' | 'security_error' | 'unknown';

export interface SavePreferenceResult {
  ok: boolean;
  usedMemoryFallback: boolean;
  errorCode?: StorageErrorCode;
}

function classifyStorageError(err: unknown): StorageErrorCode {
  if (err && typeof err === 'object') {
    const e = err as { name?: string; code?: number };
    if (
      e.name === 'QuotaExceededError' ||
      e.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
      e.code === 22 ||
      e.code === 1014
    ) {
      return 'quota_exceeded';
    }
    if (e.name === 'SecurityError') {
      return 'security_error';
    }
  }
  return 'unknown';
}

export async function loadPreference(key: string): Promise<string | null> {
  try {
    const pfStorage = window.pillowfort?.storage;
    if (pfStorage?.getItem) {
      let timeoutId: number | null = null;
      try {
        const result = await Promise.race([
          pfStorage.getItem(key),
          new Promise<null>((resolve) => {
            timeoutId = window.setTimeout(() => {
              timeoutId = null;
              resolve(null);
            }, 400);
          }),
        ]);
        if (typeof result === 'string') return result;
      } finally {
        if (timeoutId !== null) {
          window.clearTimeout(timeoutId);
        }
      }
    }
  } catch {
    // Fall through to safe local fallback
  }

  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const value = window.localStorage.getItem(key);
      if (typeof value === 'string') return value;
    }
  } catch {
    // Sandboxed iframe without localStorage access
  }

  return memoryFallback.get(key) ?? null;
}

export async function savePreference(key: string, value: string): Promise<SavePreferenceResult> {
  memoryFallback.set(key, value);

  // Pillowfort 側に保存できても localStorage へも書く（二重書き）。
  // 後日 Pillowfort 無し環境で開いても栞などが消えないようにするため。
  // Pillowfort の setItem にはタイムアウトを付け、応答が返らなくても固まらない。
  let pfSaved = false;
  try {
    const pfStorage = window.pillowfort?.storage;
    if (pfStorage?.setItem) {
      let timeoutId: number | null = null;
      try {
        pfSaved = await Promise.race([
          pfStorage.setItem(key, value).then(() => true),
          new Promise<boolean>((resolve) => {
            timeoutId = window.setTimeout(() => {
              timeoutId = null;
              resolve(false);
            }, 600);
          }),
        ]);
      } finally {
        if (timeoutId !== null) {
          window.clearTimeout(timeoutId);
        }
      }
    }
  } catch {
    pfSaved = false;
  }

  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(key, value);
      return { ok: true, usedMemoryFallback: false };
    }
  } catch (err) {
    if (pfSaved) return { ok: true, usedMemoryFallback: false };
    return {
      ok: false,
      usedMemoryFallback: true,
      errorCode: classifyStorageError(err),
    };
  }

  return { ok: true, usedMemoryFallback: !pfSaved };
}

export function hideTouchGamepadIfPresent(): void {
  try {
    window.pillowfort?.gamepad?.hide?.();
  } catch {
    // Ignore when running standalone
  }
}
