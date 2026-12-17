import type { Poem } from './types';

/**
 * 日本語テキストの検索・比較・読み解析用の前処理
 * - macOS/iOS 由来の NFD（濁点・半濁点分離）を NFC へ統一
 * - 全角英数・記号を半角へ統一（かな・漢字は維持）
 * - 全角スペース・連続空白を単一の半角スペースへ正規化
 */
export function normalizeJapaneseText(input: string): string {
  if (typeof input !== 'string') return '';
  return input
    .normalize('NFC')
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[\u3000\s]+/g, ' ')
    .trim();
}

/**
 * ローカルタイムゾーン基準の YYYY-MM-DD 文字列を返す（UTC ずれ防止）
 */
export function getLocalDateKey(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * 偏りのない Fisher-Yates シャッフル
 * - 配列長が 2 以上で previousFirst が指定された場合、先頭が直前と同じにならないよう調整
 */
export function fisherYatesShuffle<T>(
  items: readonly T[],
  previousFirst?: T,
  rng: () => number = Math.random,
): T[] {
  const result = items.slice();
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = result[i];
    result[i] = result[j];
    result[j] = tmp;
  }

  if (
    result.length > 1 &&
    previousFirst !== undefined &&
    Object.is(result[0], previousFirst)
  ) {
    const swapIdx = 1 + Math.floor(rng() * (result.length - 1));
    const tmp = result[0];
    result[0] = result[swapIdx];
    result[swapIdx] = tmp;
  }

  return result;
}

const HIRAGANA_ONLY_RE = /^[\u3041-\u3096\u309D-\u309Fー]+$/;

/**
 * 収録されている百人一首データの整合性を検証し、問題点のリストを返す（0件が正常）
 */
export function validatePoems(poems: readonly Poem[]): string[] {
  const errors: string[] = [];
  const seenNumbers = new Set<number>();

  poems.forEach((poem, idx) => {
    const label = `Poem[${idx}] (#${poem.number})`;
    if (!Number.isInteger(poem.number) || poem.number < 1 || poem.number > 100) {
      errors.push(`${label}: invalid poem number ${poem.number}`);
    }
    if (seenNumbers.has(poem.number)) {
      errors.push(`${label}: duplicate poem number ${poem.number}`);
    }
    seenNumbers.add(poem.number);

    if (!poem.numberKanji.trim()) {
      errors.push(`${label}: empty numberKanji`);
    }
    if (poem.kami.length !== 3 || poem.kami.some((p) => p.trim().length === 0)) {
      errors.push(`${label}: kami must have 3 non-empty phrases`);
    }
    if (poem.shimo.length !== 2 || poem.shimo.some((p) => p.trim().length === 0)) {
      errors.push(`${label}: shimo must have 2 non-empty phrases`);
    }

    const normalizedKana = normalizeJapaneseText(poem.kana);
    const kanaParts = normalizedKana.split(' ').filter(Boolean);
    if (kanaParts.length !== 5) {
      errors.push(`${label}: kana must have 5 phrases, found ${kanaParts.length}`);
    }
    for (const part of kanaParts) {
      if (!HIRAGANA_ONLY_RE.test(part)) {
        errors.push(`${label}: non-hiragana character in kana phrase "${part}"`);
      }
    }

    if (poem.kana !== poem.kana.normalize('NFC')) {
      errors.push(`${label}: kana is not NFC normalized`);
    }
    if (!poem.author.trim() || !poem.season.trim() || !poem.noteHeading.trim() || !poem.note.trim()) {
      errors.push(`${label}: missing metadata (author/season/noteHeading/note)`);
    }
  });

  return errors;
}
