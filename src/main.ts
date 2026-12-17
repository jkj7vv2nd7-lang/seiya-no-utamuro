import { StudyAtmosphereRenderer } from './atmosphere';
import { MidnightAudioEngine } from './audio';
import { hideTouchGamepadIfPresent, loadPreference, savePreference } from './platform';
import { MIDNIGHT_POEMS, toKanjiIndex } from './poems';
import { WakaRecitationEngine } from './recitation';
import { CardSweepEffectRenderer } from './sweepEffect';
import type { AppScreen, GameHandle, GameStateSnapshot, RecitationState } from './types';
import { UTAMAKURA_SPOTS } from './utamakura';
import { getLocalDateKey, normalizeJapaneseText } from './utils';

const STORAGE_KEY_LAST_POEM = 'seiya_last_poem_index';
const STORAGE_KEY_BOOKMARKS = 'seiya_bookmarked_poems';
const STORAGE_KEY_LAST_VISIT = 'seiya_last_visit_date';

type ActiveDialog = 'note' | 'map' | 'bookmarks' | null;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const selector = [
    'button:not([disabled])',
    'a[href]',
    'input:not([disabled])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])',
  ].join(',');
  return Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(
    (el) => el.offsetParent !== null && !el.hasAttribute('aria-hidden'),
  );
}

function setElementInert(el: HTMLElement, inert: boolean): void {
  try {
    (el as HTMLElement & { inert?: boolean }).inert = inert;
  } catch {
    if (inert) {
      el.setAttribute('inert', '');
    } else {
      el.removeAttribute('inert');
    }
  }
}

class SeiyaNoUtamuroApp {
  private renderer: StudyAtmosphereRenderer;
  private sweepFx: CardSweepEffectRenderer;
  private audio: MidnightAudioEngine;
  private recitation: WakaRecitationEngine;
  private abortController = new AbortController();

  private screen: AppScreen = 'title';
  private poemIndex = 0;
  private visitedPoems = new Set<number>([0]);
  private bookmarkedNumbers = new Set<number>();
  private showKana = false;
  private showNote = false;
  private showBookmarks = false;
  private showUtamakuraMap = false;
  private selectedSpotId: string = UTAMAKURA_SPOTS[1]?.id ?? UTAMAKURA_SPOTS[0].id;
  private paused = false;
  private disposed = false;
  private userHasNavigated = false;
  private audioTogglePending = false;
  private quotaWarningShown = false;
  private userHasBookmarked = false;
  private topBarEl: HTMLElement | null = null;

  private recitationState: RecitationState = {
    isReciting: false,
    activePhraseIndex: -1,
    phase: 'idle',
    usingSpeech: false,
  };

  // Tracked timers & rAF IDs (all cleared on transitions / dispose)
  private rafId: number | null = null;
  private poemTransitionTimerId: number | null = null;
  private pendingApplyPoemFn: (() => void) | null = null;
  private toastTimerId: number | null = null;
  private focusTimerId: number | null = null;
  private lastTimestamp = 0;
  private touchStartX: number | null = null;
  private touchStartY: number | null = null;
  private lastFocusedBeforeDialog: HTMLElement | null = null;

  // DOM references
  private rootEl: HTMLElement;
  private titleViewEl: HTMLElement;
  private sanctuaryViewEl: HTMLElement;
  private audioBtnEl: HTMLButtonElement;
  private audioLabelEl: HTMLElement;
  private returnBtnEl: HTMLButtonElement;
  private utamakuraMapBtnEl: HTMLButtonElement;
  private bookmarksDrawerBtnEl: HTMLButtonElement;
  private bookmarksCountBadgeEl: HTMLElement;
  private statusToastEl: HTMLElement;

  // Title screen poem elements
  private titlePoemStageEl: HTMLElement;
  private titleKamiEl: HTMLElement;
  private titleShimoEl: HTMLElement;
  private titleAuthorEl: HTMLElement;
  private titleIndexEl: HTMLElement;
  private titleEnterBtnEl: HTMLButtonElement;
  private titlePrevBtnEl: HTMLButtonElement;
  private titleNextBtnEl: HTMLButtonElement;
  private titleNoteBtnEl: HTMLButtonElement;
  private titleReciteBtnEl: HTMLButtonElement;
  private titleReciteLabelEl: HTMLElement;
  private titleBookmarkBtnEl: HTMLButtonElement;
  private titleBookmarkLabelEl: HTMLElement;
  private titleCadenceEl: HTMLElement;

  // Sanctuary (reading room) poem elements
  private roomPoemStageEl: HTMLElement;
  private roomPoemNumberEl: HTMLElement;
  private roomSeasonEl: HTMLElement;
  private roomKamiEl: HTMLElement;
  private roomShimoEl: HTMLElement;
  private roomAuthorEl: HTMLElement;
  private roomKanaEl: HTMLElement;
  private roomIndexEl: HTMLElement;
  private roomKanaBtnEl: HTMLButtonElement;
  private roomNoteBtnEl: HTMLButtonElement;
  private roomReciteBtnEl: HTMLButtonElement;
  private roomReciteLabelEl: HTMLElement;
  private roomBookmarkBtnEl: HTMLButtonElement;
  private roomBookmarkLabelEl: HTMLElement;
  private roomPrevBtnEl: HTMLButtonElement;
  private roomNextBtnEl: HTMLButtonElement;
  private roomCadenceEl: HTMLElement;

  // Shared 鑑賞ノート sheet elements
  private noteSheetEl: HTMLElement;
  private noteHeadingEl: HTMLElement;
  private noteSeasonEl: HTMLElement;
  private noteTextEl: HTMLElement;
  private noteCloseBtnEl: HTMLButtonElement;

  // Shared 歌枕マップ sheet elements
  private utamakuraSheetEl: HTMLElement;
  private closeUtamakuraBtnEl: HTMLButtonElement;
  private utamakuraPinsLayerEl: HTMLElement;
  private utamakuraSpotRegionEl: HTMLElement;
  private utamakuraSpotNameEl: HTMLElement;
  private utamakuraSpotReadingEl: HTMLElement;
  private utamakuraSpotLoreEl: HTMLElement;
  private utamakuraPoemsListEl: HTMLUListElement;

  // Shared 栞一覧 sheet elements
  private bookmarksSheetEl: HTMLElement;
  private bookmarksSheetCountEl: HTMLElement;
  private bookmarksEmptyMsgEl: HTMLElement;
  private bookmarksListEl: HTMLUListElement;
  private closeBookmarksBtnEl: HTMLButtonElement;

  constructor() {
    const canvas = this.requireEl<HTMLCanvasElement>('atmosphere-canvas');
    const fxCanvas = this.requireEl<HTMLCanvasElement>('sweep-fx-canvas');
    this.renderer = new StudyAtmosphereRenderer(canvas);
    this.sweepFx = new CardSweepEffectRenderer(fxCanvas);
    this.audio = new MidnightAudioEngine();
    this.recitation = new WakaRecitationEngine({
      onStateChange: (state) => this.handleRecitationStateChange(state),
      onPhraseStart: (phraseIndex, isShimo) => this.handleRecitationPhraseStart(phraseIndex, isShimo),
    });

    this.rootEl = this.requireEl<HTMLElement>('app-root');
    this.titleViewEl = this.requireEl<HTMLElement>('title-view');
    this.sanctuaryViewEl = this.requireEl<HTMLElement>('sanctuary-view');
    this.audioBtnEl = this.requireEl<HTMLButtonElement>('audio-toggle-btn');
    this.audioLabelEl = this.requireEl<HTMLElement>('audio-toggle-label');
    this.returnBtnEl = this.requireEl<HTMLButtonElement>('return-opening-btn');
    this.utamakuraMapBtnEl = this.requireEl<HTMLButtonElement>('utamakura-map-btn');
    this.bookmarksDrawerBtnEl = this.requireEl<HTMLButtonElement>('bookmarks-drawer-btn');
    this.bookmarksCountBadgeEl = this.requireEl<HTMLElement>('bookmarks-count-badge');
    this.statusToastEl = this.requireEl<HTMLElement>('app-status-toast');

    this.titlePoemStageEl = this.requireEl<HTMLElement>('title-poem-stage');
    this.titleKamiEl = this.requireEl<HTMLElement>('title-kami');
    this.titleShimoEl = this.requireEl<HTMLElement>('title-shimo');
    this.titleAuthorEl = this.requireEl<HTMLElement>('title-author');
    this.titleIndexEl = this.requireEl<HTMLElement>('title-poem-index');
    this.titleEnterBtnEl = this.requireEl<HTMLButtonElement>('enter-sanctuary-btn');
    this.titlePrevBtnEl = this.requireEl<HTMLButtonElement>('title-prev-btn');
    this.titleNextBtnEl = this.requireEl<HTMLButtonElement>('title-next-btn');
    this.titleNoteBtnEl = this.requireEl<HTMLButtonElement>('title-note-btn');
    this.titleReciteBtnEl = this.requireEl<HTMLButtonElement>('title-recite-btn');
    this.titleReciteLabelEl = this.requireEl<HTMLElement>('title-recite-label');
    this.titleBookmarkBtnEl = this.requireEl<HTMLButtonElement>('title-bookmark-btn');
    this.titleBookmarkLabelEl = this.requireEl<HTMLElement>('title-bookmark-label');
    this.titleCadenceEl = this.requireEl<HTMLElement>('title-cadence');

    this.roomPoemStageEl = this.requireEl<HTMLElement>('room-poem-stage');
    this.roomPoemNumberEl = this.requireEl<HTMLElement>('room-poem-number');
    this.roomSeasonEl = this.requireEl<HTMLElement>('room-season');
    this.roomKamiEl = this.requireEl<HTMLElement>('room-kami');
    this.roomShimoEl = this.requireEl<HTMLElement>('room-shimo');
    this.roomAuthorEl = this.requireEl<HTMLElement>('room-author');
    this.roomKanaEl = this.requireEl<HTMLElement>('room-kana');
    this.roomIndexEl = this.requireEl<HTMLElement>('room-poem-index');
    this.roomKanaBtnEl = this.requireEl<HTMLButtonElement>('toggle-kana-btn');
    this.roomNoteBtnEl = this.requireEl<HTMLButtonElement>('toggle-note-btn');
    this.roomReciteBtnEl = this.requireEl<HTMLButtonElement>('room-recite-btn');
    this.roomReciteLabelEl = this.requireEl<HTMLElement>('room-recite-label');
    this.roomBookmarkBtnEl = this.requireEl<HTMLButtonElement>('room-bookmark-btn');
    this.roomBookmarkLabelEl = this.requireEl<HTMLElement>('room-bookmark-label');
    this.roomPrevBtnEl = this.requireEl<HTMLButtonElement>('room-prev-btn');
    this.roomNextBtnEl = this.requireEl<HTMLButtonElement>('room-next-btn');
    this.roomCadenceEl = this.requireEl<HTMLElement>('room-cadence');

    this.noteSheetEl = this.requireEl<HTMLElement>('appreciation-note-sheet');
    this.noteHeadingEl = this.requireEl<HTMLElement>('note-heading');
    this.noteSeasonEl = this.requireEl<HTMLElement>('note-season');
    this.noteTextEl = this.requireEl<HTMLElement>('note-text');
    this.noteCloseBtnEl = this.requireEl<HTMLButtonElement>('close-note-btn');

    this.utamakuraSheetEl = this.requireEl<HTMLElement>('utamakura-sheet');
    this.closeUtamakuraBtnEl = this.requireEl<HTMLButtonElement>('close-utamakura-btn');
    this.utamakuraPinsLayerEl = this.requireEl<HTMLElement>('utamakura-pins-layer');
    this.utamakuraSpotRegionEl = this.requireEl<HTMLElement>('utamakura-spot-region');
    this.utamakuraSpotNameEl = this.requireEl<HTMLElement>('utamakura-spot-name');
    this.utamakuraSpotReadingEl = this.requireEl<HTMLElement>('utamakura-spot-reading');
    this.utamakuraSpotLoreEl = this.requireEl<HTMLElement>('utamakura-spot-lore');
    this.utamakuraPoemsListEl = this.requireEl<HTMLUListElement>('utamakura-poems-list');

    this.bookmarksSheetEl = this.requireEl<HTMLElement>('bookmarks-sheet');
    this.bookmarksSheetCountEl = this.requireEl<HTMLElement>('bookmarks-sheet-count');
    this.bookmarksEmptyMsgEl = this.requireEl<HTMLElement>('bookmarks-empty-msg');
    this.bookmarksListEl = this.requireEl<HTMLUListElement>('bookmarks-list');
    this.closeBookmarksBtnEl = this.requireEl<HTMLButtonElement>('close-bookmarks-btn');

    hideTouchGamepadIfPresent();
    this.bindEvents();
    this.renderStaticVerticalLabels();
    this.renderUtamakuraPins();
    this.renderUtamakuraDetail();
    this.renderPoemContent(false);
    this.renderBookmarksList();
    this.updateScreenVisibility();
    this.updateRoomPanels();
    this.updateAudioButton();
    this.updateRecitationUI();
    this.updateBookmarkButtons();
    this.syncIntroStyles();
    this.exposeWindowHandle();
    void this.hydrateSavedState();
    this.startLoop();
  }

  private requireEl<T extends HTMLElement>(id: string): T {
    const el = document.getElementById(id);
    if (!el) throw new Error(`Missing required element #${id}`);
    return el as T;
  }

  private async hydrateSavedState(): Promise<void> {
    const [savedIdx, savedBookmarks] = await Promise.all([
      loadPreference(STORAGE_KEY_LAST_POEM),
      loadPreference(STORAGE_KEY_BOOKMARKS),
    ]);
    if (this.disposed) return;

    let changed = false;
    let recoveredCorruptData = false;

    if (savedIdx !== null && !this.userHasNavigated) {
      const idx = Number.parseInt(savedIdx, 10);
      if (Number.isInteger(idx) && idx >= 0 && idx < MIDNIGHT_POEMS.length) {
        this.poemIndex = idx;
        this.visitedPoems.add(idx);
        changed = true;
      } else {
        recoveredCorruptData = true;
        void this.safeSavePreference(STORAGE_KEY_LAST_POEM, String(this.poemIndex));
      }
    }

    if (savedBookmarks !== null && !this.userHasBookmarked) {
      try {
        const parsed: unknown = JSON.parse(savedBookmarks);
        if (Array.isArray(parsed)) {
          const validNumbers = new Set(MIDNIGHT_POEMS.map((p) => p.number));
          let hadInvalidItem = false;
          for (const item of parsed) {
            if (typeof item === 'number' && Number.isInteger(item) && validNumbers.has(item)) {
              this.bookmarkedNumbers.add(item);
            } else {
              hadInvalidItem = true;
            }
          }
          changed = true;
          if (hadInvalidItem) {
            recoveredCorruptData = true;
            this.persistBookmarks();
          }
        } else {
          recoveredCorruptData = true;
          this.persistBookmarks();
        }
      } catch {
        recoveredCorruptData = true;
        this.persistBookmarks();
      }
    }

    // ローカル日付（YYYY-MM-DD）で最終訪問日を記録
    void this.safeSavePreference(STORAGE_KEY_LAST_VISIT, getLocalDateKey());

    if (changed) {
      this.renderPoemContent(false);
      this.renderBookmarksList();
      this.renderUtamakuraDetail();
      this.updateBookmarkButtons();
      this.updateWindowState();
    }

    if (recoveredCorruptData) {
      this.showToast('保存データを安全な状態へ復元しました');
    }
  }

  private async safeSavePreference(key: string, value: string): Promise<void> {
    const res = await savePreference(key, value);
    // 最終訪問日の保存失敗で警告を消費しない（栞など利用者データの保存時に知らせる）
    if (!res.ok && res.errorCode === 'quota_exceeded' && !this.quotaWarningShown && key !== STORAGE_KEY_LAST_VISIT) {
      this.quotaWarningShown = true;
      this.showToast('保存領域の上限に達したため一時記憶で動作しています');
    }
  }

  private bindEvents(): void {
    const { signal } = this.abortController;

    this.audioBtnEl.addEventListener('click', () => {
      void this.toggleAudio();
    }, { signal });

    this.titleEnterBtnEl.addEventListener('click', () => {
      this.enterSanctuary();
    }, { signal });

    this.returnBtnEl.addEventListener('click', () => {
      this.returnToOpening();
    }, { signal });

    this.utamakuraMapBtnEl.addEventListener('click', () => {
      this.toggleUtamakuraMap();
    }, { signal });

    this.closeUtamakuraBtnEl.addEventListener('click', () => {
      if (this.showUtamakuraMap) this.toggleUtamakuraMap();
    }, { signal });

    this.titlePrevBtnEl.addEventListener('click', () => this.stepPoem(-1), { signal });
    this.titleNextBtnEl.addEventListener('click', () => this.stepPoem(1), { signal });
    this.roomPrevBtnEl.addEventListener('click', () => this.stepPoem(-1), { signal });
    this.roomNextBtnEl.addEventListener('click', () => this.stepPoem(1), { signal });

    this.titleReciteBtnEl.addEventListener('click', () => this.toggleRecitation(), { signal });
    this.roomReciteBtnEl.addEventListener('click', () => this.toggleRecitation(), { signal });

    this.titleBookmarkBtnEl.addEventListener('click', () => this.toggleBookmark(), { signal });
    this.roomBookmarkBtnEl.addEventListener('click', () => this.toggleBookmark(), { signal });
    this.bookmarksDrawerBtnEl.addEventListener('click', () => this.toggleBookmarksSheet(), { signal });
    this.closeBookmarksBtnEl.addEventListener('click', () => {
      if (this.showBookmarks) this.toggleBookmarksSheet();
    }, { signal });

    this.roomKanaBtnEl.addEventListener('click', () => {
      this.showKana = !this.showKana;
      this.audio.playSoftChime(659.25, 0.025);
      this.updateRoomPanels();
      this.updateWindowState();
    }, { signal });

    this.titleNoteBtnEl.addEventListener('click', () => this.toggleNote(), { signal });
    this.roomNoteBtnEl.addEventListener('click', () => this.toggleNote(), { signal });
    this.noteCloseBtnEl.addEventListener('click', () => {
      if (this.showNote) this.toggleNote();
    }, { signal });

    // 栞一覧のイベント委譲（再描画時の二重登録・メモリリークを完全防止）
    this.bookmarksListEl.addEventListener('click', (ev) => {
      const target = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('button[data-action]');
      if (!target) return;
      const action = target.dataset.action;
      if (action === 'jump') {
        const idx = Number.parseInt(target.dataset.poemIndex ?? '-1', 10);
        if (idx >= 0 && idx < MIDNIGHT_POEMS.length) {
          this.closeAllDialogs(false);
          this.jumpToPoem(idx, { sweepDirection: 1 });
        }
      } else if (action === 'remove') {
        const num = Number.parseInt(target.dataset.poemNumber ?? '-1', 10);
        if (this.bookmarkedNumbers.has(num)) {
          this.bookmarkedNumbers.delete(num);
          this.audio.playSoftChime(493.88, 0.018);
          this.persistBookmarks();
          this.updateBookmarkButtons();
          this.renderBookmarksList();
          this.updateWindowState();
          this.showToast('栞を外しました');
        }
      }
    }, { signal });

    // 歌枕マップのピン選択（イベント委譲）
    this.utamakuraPinsLayerEl.addEventListener('click', (ev) => {
      const pin = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('button[data-spot-id]');
      if (!pin || !pin.dataset.spotId) return;
      this.selectUtamakuraSpot(pin.dataset.spotId);
    }, { signal });

    // 歌枕マップ内の歌アクション（鑑賞・朗詠、イベント委譲）
    this.utamakuraPoemsListEl.addEventListener('click', (ev) => {
      const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('button[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      const idx = Number.parseInt(btn.dataset.poemIndex ?? '-1', 10);
      if (idx < 0 || idx >= MIDNIGHT_POEMS.length) return;

      this.closeAllDialogs(false);
      if (this.screen !== 'playing') {
        this.enterSanctuary();
      }
      this.jumpToPoem(idx, { sweepDirection: 1, forceImmediate: action === 'recite' });
      if (action === 'recite') {
        this.recitation.start(MIDNIGHT_POEMS[idx]);
      }
    }, { signal });

    // キーボード操作・モーダルのフォーカストラップ
    window.addEventListener('keydown', (ev) => {
      const activeDialog = this.getActiveDialog();

      // モーダルが開いている時の Tab / Shift+Tab フォーカストラップ
      if (activeDialog !== null && ev.key === 'Tab') {
        const dialogEl = this.getDialogElement(activeDialog);
        if (dialogEl) {
          const focusables = getFocusableElements(dialogEl);
          if (focusables.length > 0) {
            const first = focusables[0];
            const last = focusables[focusables.length - 1];
            const active = document.activeElement as HTMLElement | null;
            if (ev.shiftKey) {
              if (!active || active === first || !dialogEl.contains(active)) {
                ev.preventDefault();
                last.focus();
              }
            } else if (!active || active === last || !dialogEl.contains(active)) {
              ev.preventDefault();
              first.focus();
            }
          }
        }
        return;
      }

      if (ev.key === 'Escape') {
        if (activeDialog !== null) {
          ev.preventDefault();
          this.closeAllDialogs(true);
        } else if (this.recitationState.isReciting) {
          ev.preventDefault();
          this.stopRecitation();
        } else if (this.screen === 'playing') {
          ev.preventDefault();
          this.returnToOpening();
        }
        return;
      }

      // ブラウザ標準ショートカット（Cmd+R / Ctrl+R 等）や入力欄内は奪わない
      if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
      const activeTag = document.activeElement?.tagName;
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') return;

      // モーダル表示中は背後の歌めくり等を無効化
      if (activeDialog !== null) return;

      if (ev.key === 'ArrowRight') {
        ev.preventDefault();
        this.stepPoem(1);
      } else if (ev.key === 'ArrowLeft') {
        ev.preventDefault();
        this.stepPoem(-1);
      } else if (ev.key === 'Enter' || ev.key === ' ') {
        if (this.screen === 'title' && document.activeElement === document.body) {
          ev.preventDefault();
          this.enterSanctuary();
        }
      } else if (ev.key === 'r' || ev.key === 'R') {
        ev.preventDefault();
        this.toggleRecitation();
      } else if (ev.key === 'b' || ev.key === 'B') {
        ev.preventDefault();
        this.toggleBookmark();
      } else if (ev.key === 'n' || ev.key === 'N') {
        ev.preventDefault();
        this.toggleNote();
      } else if (ev.key === 'g' || ev.key === 'G') {
        ev.preventDefault();
        this.toggleUtamakuraMap();
      } else if (ev.key === 'm' || ev.key === 'M') {
        void this.toggleAudio();
      }
    }, { signal });

    // モバイル向けスワイプ操作
    this.rootEl.addEventListener('touchstart', (ev) => {
      if (this.getActiveDialog() !== null || ev.touches.length !== 1) return;
      this.touchStartX = ev.touches[0].clientX;
      this.touchStartY = ev.touches[0].clientY;
    }, { passive: true, signal });

    this.rootEl.addEventListener('touchend', (ev) => {
      if (
        this.getActiveDialog() !== null ||
        this.touchStartX === null ||
        this.touchStartY === null ||
        ev.changedTouches.length !== 1
      ) {
        this.touchStartX = null;
        this.touchStartY = null;
        return;
      }
      const dx = ev.changedTouches[0].clientX - this.touchStartX;
      const dy = ev.changedTouches[0].clientY - this.touchStartY;
      this.touchStartX = null;
      this.touchStartY = null;

      if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        // 一般的な慣習：左スワイプ＝次の歌、右スワイプ＝前の歌
        this.stepPoem(dx < 0 ? 1 : -1);
      }
    }, { passive: true, signal });

    this.rootEl.addEventListener('touchcancel', () => {
      this.touchStartX = null;
      this.touchStartY = null;
    }, { passive: true, signal });

    // bfcache 復帰時などに朗詠が残らないよう pagehide でも止める
    window.addEventListener('pagehide', () => {
      this.stopRecitation();
    }, { signal });

    // タブ非表示・画面オフ時のアニメーション／タイマー／音声の完全一時停止・安全復帰
    document.addEventListener('visibilitychange', () => {
      const hidden = document.hidden;
      this.audio.handleVisibilityChange(hidden);
      this.recitation.handleVisibilityChange(hidden);
      this.sweepFx.handleVisibilityChange(hidden);

      if (hidden) {
        this.lastTimestamp = 0;
        this.stopLoop();
      } else if (!this.paused && !this.disposed) {
        this.lastTimestamp = 0;
        this.startLoop();
      }
    }, { signal });
  }

  public enterSanctuary(): void {
    if (this.screen === 'playing') return;
    this.renderer.completeIntroImmediately();
    this.screen = 'playing';
    this.visitedPoems.add(this.poemIndex);
    this.audio.playSoftChime(587.33, 0.042);
    this.sweepFx.trigger(1);
    this.updateScreenVisibility();
    this.syncIntroStyles();
    this.updateWindowState();
    this.roomReciteBtnEl.focus();
  }

  public returnToOpening(): void {
    if (this.screen === 'title') return;
    this.stopRecitation();
    this.closeAllDialogs(false);
    this.screen = 'title';
    this.audio.playPaperRustle();
    this.updateScreenVisibility();
    this.updateWindowState();
    this.titleEnterBtnEl.focus();
  }

  public stepPoem(delta: number): void {
    const count = MIDNIGHT_POEMS.length;
    const nextIndex = (this.poemIndex + delta + count) % count;
    this.jumpToPoem(nextIndex, { sweepDirection: delta >= 0 ? 1 : -1 });
  }

  public jumpToPoem(
    index: number,
    options?: { sweepDirection?: 1 | -1; forceImmediate?: boolean },
  ): void {
    if (!Number.isInteger(index) || index < 0 || index >= MIDNIGHT_POEMS.length) return;
    this.userHasNavigated = true;
    const isSamePoem = index === this.poemIndex;

    this.stopRecitation();
    this.poemIndex = index;
    this.visitedPoems.add(this.poemIndex);

    if (!isSamePoem) {
      this.audio.playPaperRustle();
      this.sweepFx.trigger(options?.sweepDirection ?? 1);
    }

    this.renderPoemContent(!isSamePoem && !options?.forceImmediate);
    this.updateBookmarkButtons();
    this.renderBookmarksList();
    this.renderUtamakuraDetail();
    this.updateWindowState();
    void this.safeSavePreference(STORAGE_KEY_LAST_POEM, String(this.poemIndex));
  }

  public toggleRecitation(): void {
    if (this.recitation.isReciting()) {
      this.stopRecitation();
      this.showToast('朗詠を止めました');
      return;
    }
    // 歌のフェード切替中なら即時確定してから朗詠を開始する
    this.flushPendingPoemTransition();
    const poem = MIDNIGHT_POEMS[this.poemIndex];
    this.recitation.start(poem);
  }

  public stopRecitation(): void {
    if (this.recitation.isReciting()) {
      this.recitation.stop();
    } else {
      this.audio.setRecitationDucking(false);
      this.renderer.setReciting(false);
    }
  }

  public toggleBookmark(): void {
    this.userHasBookmarked = true;
    const poem = MIDNIGHT_POEMS[this.poemIndex];
    if (this.bookmarkedNumbers.has(poem.number)) {
      this.bookmarkedNumbers.delete(poem.number);
      this.audio.playSoftChime(493.88, 0.02);
      this.showToast(`第${poem.numberKanji}番の栞を外しました`);
    } else {
      this.bookmarkedNumbers.add(poem.number);
      this.audio.playSoftChime(659.25, 0.026);
      this.sweepFx.trigger(1);
      this.showToast(`第${poem.numberKanji}番に栞を挟みました`);
    }
    this.persistBookmarks();
    this.updateBookmarkButtons();
    this.renderBookmarksList();
    this.updateWindowState();
  }

  public toggleBookmarksSheet(): void {
    if (this.showBookmarks) {
      this.closeAllDialogs(true);
      return;
    }
    this.openDialog('bookmarks');
  }

  public toggleNote(): void {
    if (this.showNote) {
      this.closeAllDialogs(true);
      return;
    }
    this.openDialog('note');
  }

  public toggleUtamakuraMap(): void {
    if (this.showUtamakuraMap) {
      this.closeAllDialogs(true);
      return;
    }
    // 現在鑑賞中の歌にゆかりのある歌枕を初期選択する
    const currentNum = MIDNIGHT_POEMS[this.poemIndex].number;
    const matchingSpot = UTAMAKURA_SPOTS.find((s) => s.poemNumbers.includes(currentNum));
    if (matchingSpot) {
      this.selectedSpotId = matchingSpot.id;
    }
    this.openDialog('map');
  }

  public async toggleAudio(): Promise<void> {
    if (this.audioTogglePending) return;
    this.audioTogglePending = true;
    try {
      const wasEnabled = this.audio.isEnabled();
      await this.audio.toggle();
      if (wasEnabled && !this.audio.isEnabled()) {
        // ミュート時は朗詠発話も即座に停止する
        this.stopRecitation();
        this.showToast('夜の環境音を静寂にしました');
      } else if (!wasEnabled && this.audio.isEnabled()) {
        this.showToast('夜の環境音を灯しました');
      }
      this.updateAudioButton();
      this.updateWindowState();
    } finally {
      this.audioTogglePending = false;
    }
  }

  private getActiveDialog(): ActiveDialog {
    if (this.showBookmarks) return 'bookmarks';
    if (this.showUtamakuraMap) return 'map';
    if (this.showNote) return 'note';
    return null;
  }

  private getDialogElement(dialog: ActiveDialog): HTMLElement | null {
    if (dialog === 'note') return this.noteSheetEl;
    if (dialog === 'map') return this.utamakuraSheetEl;
    if (dialog === 'bookmarks') return this.bookmarksSheetEl;
    return null;
  }

  private openDialog(target: Exclude<ActiveDialog, null>): void {
    if (this.getActiveDialog() === null) {
      this.lastFocusedBeforeDialog =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }

    this.showNote = target === 'note';
    this.showUtamakuraMap = target === 'map';
    this.showBookmarks = target === 'bookmarks';

    this.audio.playSoftChime(587.33, 0.022);
    if (target === 'bookmarks') {
      this.renderBookmarksList();
    } else if (target === 'map') {
      this.renderUtamakuraPins();
      this.renderUtamakuraDetail();
    }

    this.updateRoomPanels();
    this.updateWindowState();

    // 開いたモーダル内の初期フォーカスを設定
    this.clearFocusTimer();
    const dialogEl = this.getDialogElement(target);
    if (dialogEl) {
      this.focusTimerId = window.setTimeout(() => {
        this.focusTimerId = null;
        if (this.disposed || this.getActiveDialog() !== target) return;
        const focusTarget =
          target === 'map'
            ? dialogEl.querySelector<HTMLElement>('.map-pin.is-selected') ?? this.closeUtamakuraBtnEl
            : target === 'bookmarks'
              ? this.closeBookmarksBtnEl
              : this.noteCloseBtnEl;
        focusTarget?.focus();
      }, 40);
    }
  }

  private closeAllDialogs(restoreFocus: boolean): void {
    const hadOpen = this.getActiveDialog() !== null;
    this.clearFocusTimer();
    this.showNote = false;
    this.showUtamakuraMap = false;
    this.showBookmarks = false;

    if (hadOpen) {
      this.audio.playSoftChime(523.25, 0.02);
    }

    this.updateRoomPanels();
    this.updateWindowState();

    if (restoreFocus && this.lastFocusedBeforeDialog && this.lastFocusedBeforeDialog.isConnected) {
      const el = this.lastFocusedBeforeDialog;
      this.lastFocusedBeforeDialog = null;
      try {
        el.focus();
      } catch {
        // Ignore if element is no longer focusable
      }
    } else if (!restoreFocus) {
      this.lastFocusedBeforeDialog = null;
    }
  }

  private selectUtamakuraSpot(spotId: string): void {
    if (this.selectedSpotId === spotId) return;
    const spot = UTAMAKURA_SPOTS.find((s) => s.id === spotId);
    if (!spot) return;
    this.selectedSpotId = spot.id;
    this.audio.playSoftChime(659.25, 0.02);
    this.renderUtamakuraPins();
    this.renderUtamakuraDetail();
  }

  private renderUtamakuraPins(): void {
    this.utamakuraPinsLayerEl.textContent = '';
    for (const spot of UTAMAKURA_SPOTS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'map-pin';
      if (spot.id === this.selectedSpotId) {
        btn.classList.add('is-selected');
      }
      btn.dataset.spotId = spot.id;
      btn.style.left = `${spot.xPercent}%`;
      btn.style.top = `${spot.yPercent}%`;
      btn.setAttribute('aria-pressed', String(spot.id === this.selectedSpotId));
      btn.setAttribute('aria-label', `${spot.name}（${spot.region}）に情景を寄せた歌を見る`);

      const seal = document.createElement('span');
      seal.className = 'map-pin-seal';
      seal.setAttribute('aria-hidden', 'true');

      const label = document.createElement('span');
      label.className = 'map-pin-label';
      label.textContent = spot.name.split('・')[0];

      btn.appendChild(seal);
      btn.appendChild(label);
      this.utamakuraPinsLayerEl.appendChild(btn);
    }
  }

  private renderUtamakuraDetail(): void {
    const spot =
      UTAMAKURA_SPOTS.find((s) => s.id === this.selectedSpotId) ?? UTAMAKURA_SPOTS[0];
    this.utamakuraSpotRegionEl.textContent = spot.region;
    this.utamakuraSpotNameEl.textContent = spot.name;
    this.utamakuraSpotReadingEl.textContent = spot.reading;
    this.utamakuraSpotLoreEl.textContent = spot.lore;

    this.utamakuraPoemsListEl.textContent = '';
    const related = MIDNIGHT_POEMS.map((poem, index) => ({ poem, index })).filter(({ poem }) =>
      spot.poemNumbers.includes(poem.number),
    );

    for (const { poem, index } of related) {
      const li = document.createElement('li');
      li.className = 'utamakura-poem-card';
      if (index === this.poemIndex) {
        li.classList.add('is-current');
      }

      const verse = document.createElement('p');
      verse.className = 'utamakura-poem-verse';
      verse.textContent = `${poem.kami.join('　')}　${poem.shimo.join('　')}`;

      const meta = document.createElement('span');
      meta.className = 'utamakura-poem-meta';
      meta.textContent = `第${poem.numberKanji}番・${poem.author}（${poem.season}）`;

      const actions = document.createElement('div');
      actions.className = 'utamakura-poem-actions';

      const viewBtn = document.createElement('button');
      viewBtn.type = 'button';
      viewBtn.className = 'utamakura-action-btn';
      viewBtn.dataset.action = 'view';
      viewBtn.dataset.poemIndex = String(index);
      viewBtn.textContent = 'この歌を鑑賞';

      const reciteBtn = document.createElement('button');
      reciteBtn.type = 'button';
      reciteBtn.className = 'utamakura-action-btn';
      reciteBtn.dataset.action = 'recite';
      reciteBtn.dataset.poemIndex = String(index);
      reciteBtn.textContent = '朗詠して聴く';

      actions.appendChild(viewBtn);
      actions.appendChild(reciteBtn);

      li.appendChild(verse);
      li.appendChild(meta);
      li.appendChild(actions);
      this.utamakuraPoemsListEl.appendChild(li);
    }
  }

  private showToast(message: string): void {
    this.clearToastTimer();
    this.statusToastEl.textContent = message;
    this.statusToastEl.classList.add('is-visible');
    this.toastTimerId = window.setTimeout(() => {
      this.toastTimerId = null;
      this.statusToastEl.classList.remove('is-visible');
    }, 2400);
  }

  private handleRecitationStateChange(state: RecitationState): void {
    this.recitationState = state;
    this.audio.setRecitationDucking(state.isReciting);
    this.renderer.setReciting(state.isReciting);
    this.updateRecitationUI();
    this.updateWindowState();
  }

  private handleRecitationPhraseStart(phraseIndex: number, isShimo: boolean): void {
    this.renderer.triggerRecitationBreath(phraseIndex === 0 || phraseIndex === 3 ? 0.85 : 0.55);
    if (phraseIndex === 0 || phraseIndex === 3) {
      this.audio.playRecitationAccent(isShimo);
    }
  }

  private persistBookmarks(): void {
    const ordered = MIDNIGHT_POEMS.filter((p) => this.bookmarkedNumbers.has(p.number)).map(
      (p) => p.number,
    );
    void this.safeSavePreference(STORAGE_KEY_BOOKMARKS, JSON.stringify(ordered));
  }

  private setVerticalText(el: HTMLElement, text: string): void {
    el.textContent = '';
    for (const ch of Array.from(text)) {
      const span = document.createElement('span');
      if (ch === '　' || ch === ' ') {
        span.className = 'v-space';
        span.setAttribute('aria-hidden', 'true');
      } else {
        span.className = 'v-ch';
        span.textContent = ch;
      }
      el.appendChild(span);
    }
  }

  private setVerticalPhrases(
    el: HTMLElement,
    phrases: readonly string[],
    startPhraseIndex: number,
  ): void {
    el.textContent = '';
    phrases.forEach((phrase, offset) => {
      if (offset > 0) {
        const spacer = document.createElement('span');
        spacer.className = 'v-space';
        spacer.setAttribute('aria-hidden', 'true');
        el.appendChild(spacer);
      }
      const group = document.createElement('span');
      group.className = 'poem-phrase';
      group.dataset.phraseIndex = String(startPhraseIndex + offset);
      for (const ch of Array.from(phrase)) {
        const span = document.createElement('span');
        span.className = 'v-ch';
        span.textContent = ch;
        group.appendChild(span);
      }
      el.appendChild(group);
    });
  }

  private renderStaticVerticalLabels(): void {
    document.querySelectorAll<HTMLElement>('[data-vtext]').forEach((el) => {
      const text = el.getAttribute('data-vtext');
      if (text) this.setVerticalText(el, text);
    });
  }

  private clearPoemTransitionTimer(): void {
    if (this.poemTransitionTimerId !== null) {
      window.clearTimeout(this.poemTransitionTimerId);
      this.poemTransitionTimerId = null;
    }
    this.pendingApplyPoemFn = null;
  }

  private flushPendingPoemTransition(): void {
    if (this.pendingApplyPoemFn) {
      const fn = this.pendingApplyPoemFn;
      this.clearPoemTransitionTimer();
      fn();
      this.titlePoemStageEl.classList.remove('is-transitioning');
      this.roomPoemStageEl.classList.remove('is-transitioning');
    }
  }

  private clearToastTimer(): void {
    if (this.toastTimerId !== null) {
      window.clearTimeout(this.toastTimerId);
      this.toastTimerId = null;
    }
  }

  private clearFocusTimer(): void {
    if (this.focusTimerId !== null) {
      window.clearTimeout(this.focusTimerId);
      this.focusTimerId = null;
    }
  }

  private renderPoemContent(animateFade: boolean): void {
    this.clearPoemTransitionTimer();

    const poem = MIDNIGHT_POEMS[this.poemIndex];
    const indexLabel = `${toKanjiIndex(this.poemIndex)} ／ ${toKanjiIndex(MIDNIGHT_POEMS.length - 1)}`;

    const applyText = () => {
      this.setVerticalPhrases(this.titleKamiEl, poem.kami, 0);
      this.setVerticalPhrases(this.titleShimoEl, poem.shimo, 3);
      this.setVerticalText(this.titleAuthorEl, poem.author);
      this.titleIndexEl.textContent = indexLabel;

      this.setVerticalText(this.roomPoemNumberEl, `第${poem.numberKanji}番`);
      this.setVerticalText(this.roomSeasonEl, poem.season);
      this.setVerticalPhrases(this.roomKamiEl, poem.kami, 0);
      this.setVerticalPhrases(this.roomShimoEl, poem.shimo, 3);
      this.setVerticalText(this.roomAuthorEl, poem.author);

      const kanaParts = normalizeJapaneseText(poem.kana).split(' ').filter(Boolean);
      const kanaKami = kanaParts.slice(0, 3);
      const kanaShimo = kanaParts.slice(3);
      this.roomKanaEl.textContent = '';
      const kCol1 = document.createElement('div');
      kCol1.className = 'v-col room-kana-col';
      this.setVerticalPhrases(kCol1, kanaKami, 0);
      const kCol2 = document.createElement('div');
      kCol2.className = 'v-col room-kana-col room-kana-col--shimo';
      this.setVerticalPhrases(kCol2, kanaShimo, 3);
      this.roomKanaEl.appendChild(kCol1);
      this.roomKanaEl.appendChild(kCol2);

      this.noteHeadingEl.textContent = poem.noteHeading;
      this.noteSeasonEl.textContent = `第${poem.numberKanji}番・${poem.season}`;
      this.noteTextEl.textContent = poem.note;
      this.roomIndexEl.textContent = indexLabel;
      this.updateRoomPanels();
      this.updateRecitationUI();
      this.updateBookmarkButtons();
    };

    if (!animateFade) {
      applyText();
      this.titlePoemStageEl.classList.remove('is-transitioning');
      this.roomPoemStageEl.classList.remove('is-transitioning');
      return;
    }

    this.titlePoemStageEl.classList.add('is-transitioning');
    this.roomPoemStageEl.classList.add('is-transitioning');
    this.pendingApplyPoemFn = applyText;

    this.poemTransitionTimerId = window.setTimeout(() => {
      this.poemTransitionTimerId = null;
      this.pendingApplyPoemFn = null;
      if (this.disposed) return;
      applyText();
      this.titlePoemStageEl.classList.remove('is-transitioning');
      this.roomPoemStageEl.classList.remove('is-transitioning');
    }, 180);
  }

  private updateRecitationUI(): void {
    const { isReciting, activePhraseIndex, phase } = this.recitationState;

    const label = isReciting ? '停止' : '朗詠';
    const ariaLabel = isReciting ? '朗詠を止める' : '和歌を朗詠する';

    for (const [btn, labelEl] of [
      [this.titleReciteBtnEl, this.titleReciteLabelEl],
      [this.roomReciteBtnEl, this.roomReciteLabelEl],
    ] as const) {
      btn.classList.toggle('is-reciting-btn', isReciting);
      btn.setAttribute('aria-pressed', String(isReciting));
      btn.setAttribute('aria-label', ariaLabel);
      labelEl.textContent = label;
    }

    for (const stage of [this.titlePoemStageEl, this.roomPoemStageEl]) {
      stage.classList.toggle('is-reciting', isReciting);
      const phrases = stage.querySelectorAll<HTMLElement>('.poem-phrase');
      phrases.forEach((phraseEl) => {
        const idx = Number.parseInt(phraseEl.dataset.phraseIndex ?? '-1', 10);
        const isActive = isReciting && phase !== 'pause' && idx === activePhraseIndex;
        const isSpoken =
          isReciting &&
          (idx < activePhraseIndex || (phase === 'pause' && idx <= activePhraseIndex));
        phraseEl.classList.toggle('is-active-phrase', isActive);
        phraseEl.classList.toggle('is-spoken-phrase', isSpoken);
      });
    }

    for (const cadenceEl of [this.titleCadenceEl, this.roomCadenceEl]) {
      cadenceEl.classList.toggle('is-visible', isReciting);
      const dots = cadenceEl.querySelectorAll<HTMLElement>('.cadence-dot');
      dots.forEach((dot) => {
        const idx = Number.parseInt(dot.dataset.cadence ?? '-1', 10);
        const isActive = isReciting && phase !== 'pause' && idx === activePhraseIndex;
        const isSpoken =
          isReciting &&
          (idx < activePhraseIndex || (phase === 'pause' && idx <= activePhraseIndex));
        dot.classList.toggle('is-active', isActive);
        dot.classList.toggle('is-spoken', isSpoken);
      });
    }
  }

  private updateBookmarkButtons(): void {
    const poem = MIDNIGHT_POEMS[this.poemIndex];
    const isBookmarked = this.bookmarkedNumbers.has(poem.number);
    const count = this.bookmarkedNumbers.size;

    const ariaLabel = isBookmarked ? 'この歌の栞を外す' : 'この歌に栞を挟む';
    const labelText = isBookmarked ? '栞済' : '栞';

    for (const [btn, labelEl] of [
      [this.titleBookmarkBtnEl, this.titleBookmarkLabelEl],
      [this.roomBookmarkBtnEl, this.roomBookmarkLabelEl],
    ] as const) {
      btn.classList.toggle('is-bookmarked', isBookmarked);
      btn.setAttribute('aria-pressed', String(isBookmarked));
      btn.setAttribute('aria-label', ariaLabel);
      labelEl.textContent = labelText;
    }

    this.roomPoemStageEl.classList.toggle('is-bookmarked', isBookmarked);
    this.bookmarksCountBadgeEl.textContent = count > 0 ? String(count) : '';
    this.bookmarksSheetCountEl.textContent = count > 0 ? `${count}首` : '';
  }

  private renderBookmarksList(): void {
    const bookmarkedPoems = MIDNIGHT_POEMS.map((poem, index) => ({ poem, index })).filter(
      ({ poem }) => this.bookmarkedNumbers.has(poem.number),
    );

    const hasItems = bookmarkedPoems.length > 0;
    this.bookmarksEmptyMsgEl.style.display = hasItems ? 'none' : 'block';
    this.bookmarksListEl.textContent = '';

    for (const { poem, index } of bookmarkedPoems) {
      const li = document.createElement('li');
      li.className = 'bookmark-item';
      if (index === this.poemIndex) {
        li.classList.add('is-current');
      }

      const jumpBtn = document.createElement('button');
      jumpBtn.type = 'button';
      jumpBtn.className = 'bookmark-jump-btn';
      jumpBtn.dataset.action = 'jump';
      jumpBtn.dataset.poemIndex = String(index);
      jumpBtn.setAttribute('aria-label', `第${poem.numberKanji}番 ${poem.kami.join(' ')} を開く`);

      const verseEl = document.createElement('span');
      verseEl.className = 'bookmark-item-verse';
      verseEl.textContent = `${poem.kami[0]}　${poem.kami[1]}…`;

      const metaEl = document.createElement('span');
      metaEl.className = 'bookmark-item-meta';
      metaEl.textContent = `第${poem.numberKanji}番・${poem.author}`;

      jumpBtn.appendChild(verseEl);
      jumpBtn.appendChild(metaEl);

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'bookmark-remove-btn';
      removeBtn.dataset.action = 'remove';
      removeBtn.dataset.poemNumber = String(poem.number);
      removeBtn.textContent = '外す';
      removeBtn.setAttribute('aria-label', `第${poem.numberKanji}番の栞を外す`);

      li.appendChild(jumpBtn);
      li.appendChild(removeBtn);
      this.bookmarksListEl.appendChild(li);
    }
  }

  private updateRoomPanels(): void {
    this.roomKanaEl.classList.toggle('is-visible', this.showKana);
    this.roomKanaBtnEl.classList.toggle('is-active', this.showKana);
    this.roomKanaBtnEl.setAttribute('aria-pressed', String(this.showKana));

    this.noteSheetEl.classList.toggle('is-visible', this.showNote);
    this.noteSheetEl.setAttribute('aria-hidden', String(!this.showNote));
    setElementInert(this.noteSheetEl, !this.showNote);
    this.rootEl.classList.toggle('has-note-open', this.showNote);

    this.titleNoteBtnEl.classList.toggle('is-active', this.showNote);
    this.titleNoteBtnEl.setAttribute('aria-pressed', String(this.showNote));
    this.roomNoteBtnEl.classList.toggle('is-active', this.showNote);
    this.roomNoteBtnEl.setAttribute('aria-pressed', String(this.showNote));

    this.utamakuraSheetEl.classList.toggle('is-visible', this.showUtamakuraMap);
    this.utamakuraSheetEl.setAttribute('aria-hidden', String(!this.showUtamakuraMap));
    setElementInert(this.utamakuraSheetEl, !this.showUtamakuraMap);
    this.utamakuraMapBtnEl.classList.toggle('is-active', this.showUtamakuraMap);
    this.utamakuraMapBtnEl.setAttribute('aria-pressed', String(this.showUtamakuraMap));

    this.bookmarksSheetEl.classList.toggle('is-visible', this.showBookmarks);
    this.bookmarksSheetEl.setAttribute('aria-hidden', String(!this.showBookmarks));
    setElementInert(this.bookmarksSheetEl, !this.showBookmarks);
    this.bookmarksDrawerBtnEl.classList.toggle('is-active', this.showBookmarks);
    this.bookmarksDrawerBtnEl.setAttribute('aria-pressed', String(this.showBookmarks));

    // シート表示中は背後の上部バー・画面層を操作不能にする（aria-modal の実効化）
    const dialogOpen = this.getActiveDialog() !== null;
    if (!this.topBarEl) {
      this.topBarEl = this.rootEl.querySelector<HTMLElement>('.top-bar');
    }
    if (this.topBarEl) setElementInert(this.topBarEl, dialogOpen);
    setElementInert(this.titleViewEl, dialogOpen || this.screen !== 'title');
    setElementInert(this.sanctuaryViewEl, dialogOpen || this.screen === 'title');
  }

  private updateScreenVisibility(): void {
    const isTitle = this.screen === 'title';
    this.rootEl.dataset.screen = this.screen;
    this.titleViewEl.classList.toggle('is-active', isTitle);
    this.titleViewEl.setAttribute('aria-hidden', String(!isTitle));
    setElementInert(this.titleViewEl, !isTitle);

    this.sanctuaryViewEl.classList.toggle('is-active', !isTitle);
    this.sanctuaryViewEl.setAttribute('aria-hidden', String(isTitle));
    setElementInert(this.sanctuaryViewEl, isTitle);

    this.returnBtnEl.classList.toggle('is-visible', !isTitle);
    this.returnBtnEl.disabled = isTitle;
  }

  private updateAudioButton(): void {
    const on = this.audio.isEnabled();
    this.audioBtnEl.classList.toggle('is-active', on);
    this.audioBtnEl.setAttribute('aria-pressed', String(on));
    this.audioLabelEl.textContent = on ? '音・灯火' : '音・静寂';
  }

  private syncIntroStyles(): void {
    const state = this.renderer.getState();
    const t = state.elapsedSeconds;

    const frameAlpha = smoothstep(0.95, 2.05, t);
    const titleAlpha = smoothstep(1.9, 2.75, t);
    const poemAlpha = smoothstep(2.1, 2.95, t);
    const controlsAlpha = smoothstep(2.35, 3.0, t);

    const style = this.rootEl.style;
    style.setProperty('--intro-frame', frameAlpha.toFixed(3));
    style.setProperty('--intro-title', titleAlpha.toFixed(3));
    style.setProperty('--intro-poem', poemAlpha.toFixed(3));
    style.setProperty('--intro-controls', controlsAlpha.toFixed(3));
    // 導入演出で見えていない間はボタンを押せないようにする
    this.rootEl.classList.toggle('intro-done', controlsAlpha > 0.85 || this.screen === 'playing');
    style.setProperty('--lantern-phase', state.lanternPhase.toFixed(3));
    style.setProperty('--moon-phase', state.moonPhase.toFixed(3));
  }

  private tick(dtSeconds: number): void {
    const atm = this.renderer.step(dtSeconds);
    this.renderer.render();
    this.audio.syncLanternPhase(atm.lanternPhase);
    this.syncIntroStyles();
    this.updateWindowState();
  }

  private startLoop(): void {
    if (this.rafId !== null || this.disposed) return;
    const frame = (timestamp: number) => {
      if (this.disposed || document.hidden) {
        this.rafId = null;
        return;
      }
      if (!this.paused) {
        if (this.lastTimestamp === 0) {
          this.lastTimestamp = timestamp;
        }
        const dt = Math.min((timestamp - this.lastTimestamp) / 1000, 0.1);
        this.lastTimestamp = timestamp;
        this.tick(dt);
      } else {
        this.lastTimestamp = timestamp;
      }
      this.rafId = window.requestAnimationFrame(frame);
    };
    this.rafId = window.requestAnimationFrame(frame);
  }

  private stopLoop(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private buildStateSnapshot(): GameStateSnapshot {
    const atm = this.renderer.getState();
    const poem = MIDNIGHT_POEMS[this.poemIndex];
    return {
      screen: this.screen,
      score: this.visitedPoems.size,
      lives: 1,
      poemIndex: this.poemIndex,
      poemNumber: poem.number,
      poemCount: MIDNIGHT_POEMS.length,
      audioEnabled: this.audio.isEnabled(),
      showKana: this.showKana,
      showNote: this.showNote,
      showBookmarks: this.showBookmarks,
      showUtamakuraMap: this.showUtamakuraMap,
      isReciting: this.recitationState.isReciting,
      activePhraseIndex: this.recitationState.activePhraseIndex,
      recitationPhase: this.recitationState.phase,
      bookmarkedNumbers: Array.from(this.bookmarkedNumbers),
      introProgress: Number(atm.introProgress.toFixed(3)),
      lanternPhase: Number(atm.lanternPhase.toFixed(3)),
      moonPhase: Number(atm.moonPhase.toFixed(3)),
      player: {
        x: this.poemIndex,
        y: this.screen === 'playing' ? 1 : 0,
        poemsVisited: this.visitedPoems.size,
      },
    };
  }

  private updateWindowState(): void {
    if (window.game) {
      window.game.state = this.buildStateSnapshot();
    }
  }

  private exposeWindowHandle(): void {
    // デバッグ用ハンドルは ?debug=1 のときだけ公開する
    try {
      if (!new URLSearchParams(window.location.search).has('debug')) return;
    } catch {
      return;
    }
    const handle: GameHandle = {
      state: this.buildStateSnapshot(),
      sim: (seconds: number) => {
        const steps = Math.max(1, Math.ceil(Math.abs(seconds) / (1 / 60)));
        const stepDt = seconds / steps;
        for (let i = 0; i < steps; i++) {
          this.tick(stepDt);
        }
      },
      pause: () => {
        this.paused = true;
      },
      resume: () => {
        this.paused = false;
        this.lastTimestamp = 0;
        if (!document.hidden) {
          this.startLoop();
        }
      },
      enterSanctuary: () => this.enterSanctuary(),
      returnToOpening: () => this.returnToOpening(),
      nextPoem: () => this.stepPoem(1),
      prevPoem: () => this.stepPoem(-1),
      jumpToPoem: (index: number) => this.jumpToPoem(index),
      toggleAudio: () => {
        void this.toggleAudio();
      },
      toggleNote: () => this.toggleNote(),
      toggleRecitation: () => this.toggleRecitation(),
      stopRecitation: () => this.stopRecitation(),
      toggleBookmark: () => this.toggleBookmark(),
      toggleBookmarksSheet: () => this.toggleBookmarksSheet(),
      toggleUtamakuraMap: () => this.toggleUtamakuraMap(),
    };
    window.game = handle;
  }

  public dispose(): void {
    this.disposed = true;
    this.stopLoop();
    this.clearPoemTransitionTimer();
    this.clearToastTimer();
    this.clearFocusTimer();
    this.abortController.abort();
    this.recitation.dispose();
    this.renderer.destroy();
    this.sweepFx.destroy();
    this.audio.dispose();
  }
}

let hasBooted = false;

function boot(): void {
  if (hasBooted) return;
  hasBooted = true;

  const start = () => {
    new SeiyaNoUtamuroApp();
  };

  if (document.fonts && document.fonts.ready) {
    let fontTimerId: number | null = null;
    Promise.race([
      document.fonts.ready,
      new Promise<void>((resolve) => {
        fontTimerId = window.setTimeout(() => {
          fontTimerId = null;
          resolve();
        }, 400);
      }),
    ]).finally(() => {
      if (fontTimerId !== null) {
        window.clearTimeout(fontTimerId);
      }
      start();
    });
  } else {
    start();
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}
