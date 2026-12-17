import type { Poem, RecitationPhase, RecitationState } from './types';
import { normalizeJapaneseText } from './utils';

const PREFERRED_VOICE_PATTERNS = [
  'nanami',
  'keita',
  'google 日本語',
  'kyoko',
  'otoya',
];

const PHRASE_PAUSE_MS = 350;
const KAMI_SHIMO_PAUSE_MS = 850;
const CANCEL_SETTLE_MS = 220;
const RECITATION_RATE = 0.83;
const CLOSING_PHRASE_RATE = 0.80;
const RECITATION_PITCH = 0.95;

/**
 * 歴史的仮名遣いを自然な現代の読み（音声合成向けの表音かな）へ整える
 * - 事前に NFC 正規化・空白/全角半角正規化を適用
 */
export function normalizeHistoricalKana(rawPhrase: string): string {
  let s = normalizeJapaneseText(rawPhrase);

  // 1. 歴史的仮名遣いの代表的な音変化
  s = s
    .replace(/ゐ/g, 'い')
    .replace(/ゑ/g, 'え')
    .replace(/おほ/g, 'おお')
    .replace(/けふ/g, 'きょう')
    .replace(/てふ/g, 'ちょう')
    .replace(/あふ/g, 'おう')
    .replace(/おもは/g, 'おもわ')
    .replace(/おもひ/g, 'おもい')
    .replace(/かこちがほ/g, 'かこちがお')
    .replace(/がほ/g, 'がお')
    .replace(/ながらへ/g, 'ながらえ')
    .replace(/こひし/g, 'こいし')
    .replace(/よひ/g, 'よい')
    .replace(/よは/g, 'よわ')
    .replace(/あひ/g, 'あい')
    .replace(/やは/g, 'やわ')
    .replace(/には/g, 'にわ')
    // 助動詞「む」の現代読み「ん」（らむ→らん、ねむ→ねん、あらざらむ→あらざらん）
    .replace(/らむ/g, 'らん')
    .replace(/ねむ/g, 'ねん');

  // 2. 句末の助詞「は」「へ」および語中の助詞「へ」
  if (s.length > 1 && s.endsWith('は')) {
    s = `${s.slice(0, -1)}わ`;
  }
  if (s.length > 1 && s.endsWith('へ')) {
    s = `${s.slice(0, -1)}え`;
  }
  // 後読み正規表現は iOS 16.4 未満の Safari で構文エラーになるため使わない
  s = s.replace(/(.)へ(?=[のにもをば])/g, '$1え');

  // 3. 「尾の（をの）」など語中の「を」を滑らかに発音させる
  s = s.replace(/をの/g, 'おの');

  return s;
}

export interface RecitationCallbacks {
  onStateChange: (state: RecitationState) => void;
  onPhraseStart?: (phraseIndex: number, isShimo: boolean) => void;
  onComplete?: () => void;
}

/**
 * 百人一首の五・七・五・七・七を優美な間合いで朗詠するエンジン
 * - Web Speech API (ja-JP) で自然な日本語音声を優先選択して句ごとに朗詠
 * - cancel() 直後の無音化を防ぐディレイ制御、GC による onend 未発火対策（utterance 参照保持）
 * - playbackToken による多重発話完全防止、安全タイムアウト、タブ非表示時の安全な停止
 */
export class WakaRecitationEngine {
  private callbacks: RecitationCallbacks;
  private playbackToken = 0;
  private state: RecitationState = {
    isReciting: false,
    activePhraseIndex: -1,
    phase: 'idle',
    usingSpeech: false,
  };

  private phraseTimerId: number | null = null;
  private pauseTimerId: number | null = null;
  private fallbackTimerId: number | null = null;
  private speakDelayTimerId: number | null = null;

  // Chromium/Safari の GC で utterance が破棄され onend が未発火になる現象を防ぐ参照保持
  private activeUtterance: SpeechSynthesisUtterance | null = null;
  private preferredVoice: SpeechSynthesisVoice | null = null;
  private readonly onVoicesChangedBound: () => void;
  private usedOnVoicesChangedFallback = false;
  private lastCancelAtMs = 0;

  constructor(callbacks: RecitationCallbacks) {
    this.callbacks = callbacks;
    this.onVoicesChangedBound = () => this.refreshVoices();
    this.initVoices();
  }

  public getState(): RecitationState {
    return { ...this.state };
  }

  public isReciting(): boolean {
    return this.state.isReciting;
  }

  public start(poem: Poem, options?: { silent?: boolean }): void {
    const hadActiveSpeech = this.isSpeechSynthesisActive();
    this.stopInternal(false);

    const token = ++this.playbackToken;
    const rawPhrases = this.extractPhrases(poem);
    const speechAvailable = !options?.silent && this.isSpeechSynthesisAvailable();

    this.updateState({
      isReciting: true,
      activePhraseIndex: 0,
      phase: 'kami',
      usingSpeech: speechAvailable,
    });

    const sinceCancelMs = Date.now() - this.lastCancelAtMs;
    if (speechAvailable && (hadActiveSpeech || sinceCancelMs < CANCEL_SETTLE_MS)) {
      // cancel() 直後に同期で speak() を呼ぶと無音化するブラウザ不具合を回避
      this.speakDelayTimerId = window.setTimeout(() => {
        this.speakDelayTimerId = null;
        this.playPhrase(rawPhrases, 0, token, true);
      }, CANCEL_SETTLE_MS);
    } else {
      this.playPhrase(rawPhrases, 0, token, speechAvailable);
    }
  }

  public stop(): void {
    this.stopInternal(true);
  }

  /**
   * タブ非表示・画面オフ時に音声合成やタイマーが裏で暴走・ハングするのを防ぐ
   */
  public handleVisibilityChange(hidden: boolean): void {
    if (hidden && this.state.isReciting) {
      this.stopInternal(true);
    }
  }

  public dispose(): void {
    this.stopInternal(false);
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.removeEventListener('voiceschanged', this.onVoicesChangedBound);
      } catch {
        // Ignore browsers without EventTarget on speechSynthesis
      }
      if (this.usedOnVoicesChangedFallback) {
        try {
          if (window.speechSynthesis.onvoiceschanged === this.onVoicesChangedBound) {
            window.speechSynthesis.onvoiceschanged = null;
          }
        } catch {
          // Ignore
        }
      }
    }
  }

  private initVoices(): void {
    if (!this.isSpeechSynthesisAvailable()) return;
    this.refreshVoices();
    try {
      window.speechSynthesis.addEventListener('voiceschanged', this.onVoicesChangedBound);
    } catch {
      this.usedOnVoicesChangedFallback = true;
      window.speechSynthesis.onvoiceschanged = this.onVoicesChangedBound;
    }
  }

  private refreshVoices(): void {
    if (!this.isSpeechSynthesisAvailable()) return;
    try {
      const voices = window.speechSynthesis.getVoices();
      if (!voices || voices.length === 0) return;

      const japaneseVoices = voices.filter(
        (v) => v.lang && v.lang.toLowerCase().startsWith('ja'),
      );
      if (japaneseVoices.length === 0) return;

      for (const pattern of PREFERRED_VOICE_PATTERNS) {
        const match = japaneseVoices.find((v) =>
          v.name.toLowerCase().includes(pattern.toLowerCase()),
        );
        if (match) {
          this.preferredVoice = match;
          return;
        }
      }

      this.preferredVoice =
        japaneseVoices.find((v) => v.localService) ?? japaneseVoices[0];
    } catch {
      // Ignore voice enumeration errors
    }
  }

  private isSpeechSynthesisAvailable(): boolean {
    return (
      typeof window !== 'undefined' &&
      'speechSynthesis' in window &&
      typeof window.SpeechSynthesisUtterance === 'function'
    );
  }

  private isSpeechSynthesisActive(): boolean {
    if (!this.isSpeechSynthesisAvailable()) return false;
    try {
      return Boolean(window.speechSynthesis.speaking || window.speechSynthesis.pending);
    } catch {
      return false;
    }
  }

  private extractPhrases(poem: Poem): string[] {
    const normalizedKana = normalizeJapaneseText(poem.kana);
    const kanaParts = normalizedKana
      .split(' ')
      .map((p) => p.trim())
      .filter((p) => p.length > 0);
    if (kanaParts.length === 5) {
      return kanaParts;
    }
    return [...poem.kami, ...poem.shimo].map((p) => normalizeJapaneseText(p));
  }

  private playPhrase(
    phrases: string[],
    index: number,
    token: number,
    useSpeech: boolean,
  ): void {
    if (token !== this.playbackToken) return;

    if (index >= phrases.length) {
      this.finishPlayback(token);
      return;
    }

    const phase: RecitationPhase = index < 3 ? 'kami' : 'shimo';
    this.updateState({
      isReciting: true,
      activePhraseIndex: index,
      phase,
      usingSpeech: useSpeech,
    });
    this.callbacks.onPhraseStart?.(index, index >= 3);

    const normalized = normalizeHistoricalKana(phrases[index]);
    const estimatedMs = Math.max(1350, normalized.length * 265);

    if (!useSpeech || !this.isSpeechSynthesisAvailable()) {
      this.clearPhraseTimer();
      this.phraseTimerId = window.setTimeout(() => {
        this.phraseTimerId = null;
        this.scheduleNextAfterPhrase(phrases, index, token, false);
      }, estimatedMs);
      return;
    }

    let settled = false;
    let speechStarted = false;

    const advance = (continueWithSpeech: boolean) => {
      if (settled || token !== this.playbackToken) return;
      settled = true;
      this.activeUtterance = null;
      this.clearFallbackTimer();
      this.scheduleNextAfterPhrase(phrases, index, token, continueWithSpeech);
    };

    try {
      this.refreshVoices();

      // 一時停止状態のまま復帰しないブラウザ不具合への対策
      if (window.speechSynthesis.paused) {
        try {
          window.speechSynthesis.resume();
        } catch {
          // Ignore resume errors
        }
      }

      const utterance = new SpeechSynthesisUtterance(normalized);
      this.activeUtterance = utterance;
      utterance.lang = 'ja-JP';
      utterance.rate = index === 4 ? CLOSING_PHRASE_RATE : RECITATION_RATE;
      utterance.pitch = RECITATION_PITCH;
      utterance.volume = 0.92;
      if (this.preferredVoice) {
        utterance.voice = this.preferredVoice;
      }

      utterance.onstart = () => {
        if (token !== this.playbackToken) return;
        speechStarted = true;
      };

      utterance.onend = () => {
        advance(true);
      };

      utterance.onerror = (ev) => {
        if (settled || token !== this.playbackToken) return;
        const errCode = (ev as SpeechSynthesisErrorEvent | undefined)?.error;
        if (errCode === 'canceled' || errCode === 'interrupted') {
          // 外部要因の中断でも「朗詠中」表示のまま固まらないよう、
          // サイレントリズムで次句へ進める（停止操作時は token 不一致でここに来ない）
          this.activeUtterance = null;
          this.clearFallbackTimer();
          this.clearPhraseTimer();
          this.phraseTimerId = window.setTimeout(() => {
            this.phraseTimerId = null;
            advance(false);
          }, Math.max(700, Math.round(estimatedMs * 0.65)));
          return;
        }
        // 発話に失敗した場合は視覚的リズム再生へ静かにフォールバック
        this.activeUtterance = null;
        this.clearFallbackTimer();
        this.clearPhraseTimer();
        this.phraseTimerId = window.setTimeout(() => {
          this.phraseTimerId = null;
          advance(false);
        }, Math.max(700, Math.round(estimatedMs * 0.65)));
      };

      // onend が発火しない環境（ヘッドレスブラウザや一部OS）への安全タイムアウト
      const safetyTimeoutMs = Math.max(2500, normalized.length * 420 + 1700);
      this.clearFallbackTimer();
      this.fallbackTimerId = window.setTimeout(() => {
        this.fallbackTimerId = null;
        if (settled || token !== this.playbackToken) return;
        // 先に進行を確定させてから cancel する（onerror 同期発火環境でも止まらない）
        const wasStarted = speechStarted;
        advance(wasStarted);
        try {
          this.lastCancelAtMs = Date.now();
          window.speechSynthesis.cancel();
        } catch {
          // Ignore cancel error
        }
      }, safetyTimeoutMs);

      window.speechSynthesis.speak(utterance);
    } catch {
      this.activeUtterance = null;
      this.clearFallbackTimer();
      this.clearPhraseTimer();
      this.phraseTimerId = window.setTimeout(() => {
        this.phraseTimerId = null;
        advance(false);
      }, estimatedMs);
    }
  }

  private scheduleNextAfterPhrase(
    phrases: string[],
    completedIndex: number,
    token: number,
    useSpeech: boolean,
  ): void {
    if (token !== this.playbackToken) return;

    const nextIndex = completedIndex + 1;
    if (nextIndex >= phrases.length) {
      this.clearPauseTimer();
      this.pauseTimerId = window.setTimeout(() => {
        this.pauseTimerId = null;
        this.finishPlayback(token);
      }, 480);
      return;
    }

    const isKamiToShimo = completedIndex === 2;
    const pauseMs = isKamiToShimo ? KAMI_SHIMO_PAUSE_MS : PHRASE_PAUSE_MS;

    if (isKamiToShimo) {
      this.updateState({
        isReciting: true,
        activePhraseIndex: completedIndex,
        phase: 'pause',
        usingSpeech: useSpeech,
      });
    }

    this.clearPauseTimer();
    this.pauseTimerId = window.setTimeout(() => {
      this.pauseTimerId = null;
      this.playPhrase(phrases, nextIndex, token, useSpeech);
    }, pauseMs);
  }

  private finishPlayback(token: number): void {
    if (token !== this.playbackToken) return;
    this.clearTimers();
    this.activeUtterance = null;
    this.updateState({
      isReciting: false,
      activePhraseIndex: -1,
      phase: 'idle',
      usingSpeech: false,
    });
    this.callbacks.onComplete?.();
  }

  private stopInternal(notify: boolean): void {
    this.playbackToken++;
    this.clearTimers();
    this.activeUtterance = null;

    if (this.isSpeechSynthesisAvailable()) {
      try {
        if (window.speechSynthesis.speaking || window.speechSynthesis.pending || window.speechSynthesis.paused) {
          this.lastCancelAtMs = Date.now();
          window.speechSynthesis.cancel();
        }
      } catch {
        // Ignore cancel errors
      }
    }

    const wasReciting = this.state.isReciting;
    this.state = {
      isReciting: false,
      activePhraseIndex: -1,
      phase: 'idle',
      usingSpeech: false,
    };

    if (notify && wasReciting) {
      this.callbacks.onStateChange(this.getState());
    }
  }

  private clearFallbackTimer(): void {
    if (this.fallbackTimerId !== null) {
      window.clearTimeout(this.fallbackTimerId);
      this.fallbackTimerId = null;
    }
  }

  private clearPhraseTimer(): void {
    if (this.phraseTimerId !== null) {
      window.clearTimeout(this.phraseTimerId);
      this.phraseTimerId = null;
    }
  }

  private clearPauseTimer(): void {
    if (this.pauseTimerId !== null) {
      window.clearTimeout(this.pauseTimerId);
      this.pauseTimerId = null;
    }
  }

  private clearSpeakDelayTimer(): void {
    if (this.speakDelayTimerId !== null) {
      window.clearTimeout(this.speakDelayTimerId);
      this.speakDelayTimerId = null;
    }
  }

  private clearTimers(): void {
    this.clearFallbackTimer();
    this.clearPhraseTimer();
    this.clearPauseTimer();
    this.clearSpeakDelayTimer();
  }

  private updateState(next: RecitationState): void {
    this.state = next;
    this.callbacks.onStateChange(this.getState());
  }
}
