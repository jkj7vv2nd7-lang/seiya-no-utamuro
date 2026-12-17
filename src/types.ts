export type AppScreen = 'title' | 'playing';

export type RecitationPhase = 'idle' | 'kami' | 'pause' | 'shimo';

export interface RecitationState {
  isReciting: boolean;
  activePhraseIndex: number; // -1 when idle, 0..4 during recitation
  phase: RecitationPhase;
  usingSpeech: boolean;
}

export interface Poem {
  readonly number: number;
  readonly numberKanji: string;
  readonly kami: readonly [string, string, string];
  readonly shimo: readonly [string, string];
  readonly kana: string;
  readonly author: string;
  readonly season: string;
  readonly noteHeading: string;
  readonly note: string;
}

export interface UtamakuraSpot {
  readonly id: string;
  readonly name: string;
  readonly reading: string;
  readonly region: string;
  readonly xPercent: number; // 0..100 on ancient map
  readonly yPercent: number; // 0..100 on ancient map
  readonly lore: string;
  readonly poemNumbers: readonly number[];
}

export interface AtmosphereState {
  introProgress: number; // 0..1 over 3.0s
  lanternPhase: number;  // 0..1 breathing glow intensity
  moonPhase: number;     // 0..1 subtle lunar halo phase
  elapsedSeconds: number;
  reducedMotion: boolean;
}

export interface GameStateSnapshot {
  screen: AppScreen;
  score: number;
  lives: number;
  poemIndex: number;
  poemNumber: number;
  poemCount: number;
  audioEnabled: boolean;
  showKana: boolean;
  showNote: boolean;
  showBookmarks: boolean;
  showUtamakuraMap: boolean;
  isReciting: boolean;
  activePhraseIndex: number;
  recitationPhase: RecitationPhase;
  bookmarkedNumbers: number[];
  introProgress: number;
  lanternPhase: number;
  moonPhase: number;
  player: {
    x: number;
    y: number;
    poemsVisited: number;
  };
}

export interface GameHandle {
  state: GameStateSnapshot;
  sim(seconds: number): void;
  pause(): void;
  resume(): void;
  enterSanctuary(): void;
  returnToOpening(): void;
  nextPoem(): void;
  prevPoem(): void;
  jumpToPoem(index: number): void;
  toggleAudio(): void;
  toggleNote(): void;
  toggleRecitation(): void;
  stopRecitation(): void;
  toggleBookmark(): void;
  toggleBookmarksSheet(): void;
  toggleUtamakuraMap(): void;
}

declare global {
  interface Window {
    game?: GameHandle;
    pillowfort?: {
      storage?: {
        getItem?(key: string): Promise<string | null>;
        setItem?(key: string, value: string): Promise<void>;
      };
      gamepad?: {
        setControls?(config: unknown): void;
        hide?(): void;
      };
    };
  }
}
