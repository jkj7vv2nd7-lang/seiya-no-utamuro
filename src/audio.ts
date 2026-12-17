/**
 * Web Audio API による深夜の静謐な環境音エンジン
 * - 行灯の揺らぎ（lanternPhase: 0..1）に同期して夜風と微かな倍音が呼吸する
 * - 障子や布の帳越しに届く夜風、遠くの庭から響く虫の音・水琴窟を柔らかな残響で包む
 * - 初回タップ前・バックグラウンド復帰時の安全な resume()、リミッター・同時発音数制限で連打時の音割れを防止
 */
export class MidnightAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private ambientDuckGain: GainNode | null = null;
  private masterSoftFilter: BiquadFilterNode | null = null;
  private reverbSend: GainNode | null = null;
  private breezeFilter: BiquadFilterNode | null = null;
  private breezeGain: GainNode | null = null;
  private padGain: GainNode | null = null;
  private paperRustleBuffer: AudioBuffer | null = null;

  private enabled = false;
  private initialized = false;
  private isDucked = false;
  private isHidden = false;
  private toggleLock = false;
  private detailTimerId: number | null = null;
  private cricketEchoTimerId: number | null = null;
  private currentLanternPhase = 0.5;

  // 連打時の音割れ・ノード枯渇を防ぐスロットル＆同時発音数制御
  private activeSfxCount = 0;
  private readonly maxConcurrentSfx = 6;
  private lastRustleMs = 0;
  private lastChimeMs = 0;
  private readonly rustleCooldownMs = 75;
  private readonly chimeCooldownMs = 60;

  // 深夜の静寂を邪魔しない控えめなマスター基準音量
  private readonly targetMasterGain = 0.72;

  public isEnabled(): boolean {
    return this.enabled;
  }

  public async toggle(): Promise<boolean> {
    if (this.toggleLock) return this.enabled;
    this.toggleLock = true;
    try {
      if (this.enabled) {
        this.disable();
        return false;
      }
      await this.enable();
      return this.enabled;
    } finally {
      this.toggleLock = false;
    }
  }

  public async enable(): Promise<void> {
    try {
      if (!this.initialized) {
        this.initGraph();
      }
      if (!this.ctx || !this.masterGain) return;

      const resumed = await this.safeResumeContext();
      if (!resumed) {
        this.enabled = false;
        return;
      }

      this.enabled = true;
      const now = this.ctx.currentTime;
      const currentVal = Math.max(0.0001, this.masterGain.gain.value);
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setValueAtTime(currentVal, now);
      // 深夜の静寂へ溶け込む緩やかなフェードイン
      this.masterGain.gain.setTargetAtTime(this.targetMasterGain, now, 0.55);

      this.syncLanternPhase(this.currentLanternPhase);
      if (!this.isHidden) {
        this.scheduleNextNightDetail();
      }
      this.playSoftChime(587.33, 0.03);
    } catch {
      this.enabled = false;
    }
  }

  public disable(): void {
    this.enabled = false;
    this.clearScheduledTimers();

    if (this.ctx && this.masterGain && this.ctx.state !== 'closed') {
      try {
        const now = this.ctx.currentTime;
        const currentVal = Math.max(0.0001, this.masterGain.gain.value);
        this.masterGain.gain.cancelScheduledValues(now);
        this.masterGain.gain.setValueAtTime(currentVal, now);
        // 余韻を残しながら静かに引くフェードアウト
        this.masterGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.95);
      } catch {
        // Ignore scheduling errors on interrupted context
      }
      // フェードアウト後に Context を止めて発振器を回し続けない
      const ctx = this.ctx;
      window.setTimeout(() => {
        if (!this.enabled && ctx.state === 'running') {
          ctx.suspend().catch(() => {});
        }
      }, 1100);
    }
  }

  /**
   * タブ非表示／復帰時にタイマー暴走を防ぎ、AudioContext を安全に一時停止・再開する
   */
  public handleVisibilityChange(hidden: boolean): void {
    this.isHidden = hidden;
    if (hidden) {
      this.clearScheduledTimers();
      if (this.ctx && this.ctx.state === 'running') {
        this.ctx.suspend().catch(() => {});
      }
    } else if (this.enabled) {
      void this.safeResumeContext().then((ok) => {
        if (ok && this.enabled && !this.isHidden) {
          this.scheduleNextNightDetail();
        }
      });
    }
  }

  /**
   * 行灯の呼吸フェーズ (0..1) に同期して夜風と微かな倍音を変調
   */
  public syncLanternPhase(phase: number): void {
    this.currentLanternPhase = Math.max(0, Math.min(1, phase));
    if (
      !this.enabled ||
      this.isHidden ||
      !this.ctx ||
      this.ctx.state !== 'running' ||
      !this.breezeFilter ||
      !this.breezeGain ||
      !this.padGain
    ) {
      return;
    }

    try {
      const now = this.ctx.currentTime;
      const targetFreq = 195 + this.currentLanternPhase * 90;
      const targetBreezeGain = 0.024 + this.currentLanternPhase * 0.014;
      const targetPadGain = 0.0055 + this.currentLanternPhase * 0.0065;

      this.breezeFilter.frequency.setTargetAtTime(targetFreq, now, 0.55);
      this.breezeGain.gain.setTargetAtTime(targetBreezeGain, now, 0.55);
      this.padGain.gain.setTargetAtTime(targetPadGain, now, 0.65);
    } catch {
      // Ignore audio param errors
    }
  }

  /**
   * 朗詠中は環境音を静かに控え、終演後に滑らかへ戻すダッキング制御
   */
  public setRecitationDucking(ducked: boolean): void {
    this.isDucked = ducked;
    if (!this.ctx || !this.ambientDuckGain || this.ctx.state === 'closed') return;

    try {
      const now = this.ctx.currentTime;
      const target = ducked ? 0.3 : 1.0;
      const timeConstant = ducked ? 0.28 : 0.55;
      this.ambientDuckGain.gain.cancelScheduledValues(now);
      this.ambientDuckGain.gain.setTargetAtTime(target, now, timeConstant);
    } catch {
      // Ignore
    }
  }

  /**
   * 上の句・下の句の始まりに寄り添う極微かな一音
   */
  public playRecitationAccent(isShimo: boolean): void {
    if (!this.enabled) return;
    this.playSoftChime(isShimo ? 523.25 : 440.0, 0.014);
  }

  /**
   * 和紙をそっとめくるような微かな紙擦れ音（キャッシュ済みバッファ＋連打抑制）
   */
  public playPaperRustle(): void {
    if (!this.enabled || this.isHidden || !this.ctx || !this.masterSoftFilter) return;
    if (this.activeSfxCount >= this.maxConcurrentSfx) return;

    const nowMs = performance.now();
    if (nowMs - this.lastRustleMs < this.rustleCooldownMs) return;
    this.lastRustleMs = nowMs;

    if (this.ctx.state !== 'running') {
      void this.safeResumeContext();
      return;
    }

    try {
      if (!this.paperRustleBuffer) {
        this.paperRustleBuffer = this.createPaperRustleBuffer(this.ctx, 0.25);
      }

      const now = this.ctx.currentTime;
      const duration = this.paperRustleBuffer.duration;
      const src = this.ctx.createBufferSource();
      src.buffer = this.paperRustleBuffer;

      const bandpass = this.ctx.createBiquadFilter();
      bandpass.type = 'bandpass';
      bandpass.frequency.setValueAtTime(1320, now);
      bandpass.frequency.exponentialRampToValueAtTime(720, now + duration);
      bandpass.Q.value = 1.25;

      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.07, now + 0.05);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

      src.connect(bandpass);
      bandpass.connect(gain);
      gain.connect(this.masterSoftFilter);

      let send: GainNode | null = null;
      if (this.reverbSend) {
        send = this.ctx.createGain();
        send.gain.value = 0.16;
        gain.connect(send);
        send.connect(this.reverbSend);
      }

      this.activeSfxCount++;
      src.onended = () => {
        this.activeSfxCount = Math.max(0, this.activeSfxCount - 1);
        try {
          src.disconnect();
          bandpass.disconnect();
          gain.disconnect();
          send?.disconnect();
        } catch {
          // Ignore disconnect errors
        }
      };

      src.start(now);
      src.stop(now + duration + 0.03);
    } catch {
      // Ignore transient WebAudio errors
    }
  }

  /**
   * 遠くの水琴窟・風鈴のような静かな一音（連打抑制・同時発音上限付き）
   */
  public playSoftChime(freq = 659.25, peakGain = 0.03): void {
    if (!this.enabled || this.isHidden || !this.ctx || !this.masterSoftFilter) return;
    if (this.activeSfxCount >= this.maxConcurrentSfx) return;

    const nowMs = performance.now();
    if (nowMs - this.lastChimeMs < this.chimeCooldownMs) return;
    this.lastChimeMs = nowMs;

    if (this.ctx.state !== 'running') {
      void this.safeResumeContext();
      return;
    }

    try {
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const overtone = this.ctx.createOscillator();
      const toneFilter = this.ctx.createBiquadFilter();
      const gain = this.ctx.createGain();
      const overtoneGain = this.ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now);

      overtone.type = 'sine';
      overtone.frequency.setValueAtTime(freq * 2.002, now);

      toneFilter.type = 'lowpass';
      toneFilter.frequency.setValueAtTime(2200, now);
      toneFilter.Q.value = 0.6;

      const clampedPeak = Math.min(peakGain, 0.036);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(clampedPeak, now + 0.035);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 2.6);

      overtoneGain.gain.setValueAtTime(0.0001, now);
      overtoneGain.gain.linearRampToValueAtTime(clampedPeak * 0.16, now + 0.03);
      overtoneGain.gain.exponentialRampToValueAtTime(0.0001, now + 1.0);

      osc.connect(toneFilter);
      overtone.connect(overtoneGain);
      overtoneGain.connect(toneFilter);
      toneFilter.connect(gain);

      const outNode = this.createOptionalPanner((Math.random() - 0.5) * 0.35);
      gain.connect(outNode);

      const dryGain = this.ctx.createGain();
      dryGain.gain.value = 0.72;
      outNode.connect(dryGain);
      dryGain.connect(this.masterSoftFilter);

      let wetSend: GainNode | null = null;
      if (this.reverbSend) {
        wetSend = this.ctx.createGain();
        wetSend.gain.value = 0.58;
        outNode.connect(wetSend);
        wetSend.connect(this.reverbSend);
      }

      this.activeSfxCount++;
      osc.onended = () => {
        this.activeSfxCount = Math.max(0, this.activeSfxCount - 1);
        try {
          osc.disconnect();
          overtone.disconnect();
          toneFilter.disconnect();
          gain.disconnect();
          overtoneGain.disconnect();
          outNode.disconnect();
          dryGain.disconnect();
          wetSend?.disconnect();
        } catch {
          // Ignore
        }
      };

      osc.start(now);
      overtone.start(now);
      osc.stop(now + 2.7);
      overtone.stop(now + 1.15);
    } catch {
      // Ignore transient WebAudio errors
    }
  }

  public dispose(): void {
    this.disable();
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.masterGain = null;
    this.ambientDuckGain = null;
    this.masterSoftFilter = null;
    this.reverbSend = null;
    this.breezeFilter = null;
    this.breezeGain = null;
    this.padGain = null;
    this.paperRustleBuffer = null;
    this.initialized = false;
    this.isDucked = false;
    this.activeSfxCount = 0;
  }

  private async safeResumeContext(): Promise<boolean> {
    if (!this.ctx || this.ctx.state === 'closed') return false;
    if (this.ctx.state === 'running') return true;
    try {
      await this.ctx.resume();
      return (this.ctx.state as string) === 'running';
    } catch {
      return false;
    }
  }

  private clearScheduledTimers(): void {
    if (this.detailTimerId !== null) {
      window.clearTimeout(this.detailTimerId);
      this.detailTimerId = null;
    }
    if (this.cricketEchoTimerId !== null) {
      window.clearTimeout(this.cricketEchoTimerId);
      this.cricketEchoTimerId = null;
    }
  }

  private createOptionalPanner(panValue: number): AudioNode {
    if (!this.ctx) {
      throw new Error('AudioContext is not initialized');
    }
    if (typeof this.ctx.createStereoPanner === 'function') {
      const panner = this.ctx.createStereoPanner();
      panner.pan.value = Math.max(-1, Math.min(1, panValue));
      return panner;
    }
    return this.ctx.createGain();
  }

  private createPaperRustleBuffer(ctx: AudioContext, duration = 0.25): AudioBuffer {
    const sampleRate = ctx.sampleRate;
    const length = Math.floor(sampleRate * duration);
    const buffer = ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);

    let last = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      last = last * 0.68 + white * 0.32;
      const env = Math.sin((i / length) * Math.PI);
      data[i] = last * env;
    }
    return buffer;
  }

  private createSoftStudyImpulse(ctx: AudioContext, durationSeconds = 2.3): AudioBuffer {
    const sampleRate = ctx.sampleRate;
    const length = Math.floor(sampleRate * durationSeconds);
    const impulse = ctx.createBuffer(2, length, sampleRate);

    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      let lp1 = 0;
      let lp2 = 0;
      for (let i = 0; i < length; i++) {
        const t = i / length;
        const onset = Math.min(1, i / (sampleRate * 0.032));
        const decay = Math.pow(1 - t, 2.75);
        const white = Math.random() * 2 - 1;
        const coeff = 0.72 + t * 0.22;
        lp1 = lp1 * coeff + white * (1 - coeff);
        lp2 = lp2 * 0.65 + lp1 * 0.35;
        data[i] = lp2 * onset * decay * 0.48;
      }
    }
    return impulse;
  }

  private createSeamlessStereoPinkNoise(ctx: AudioContext, seconds = 8): AudioBuffer {
    const sampleRate = ctx.sampleRate;
    const length = Math.floor(sampleRate * seconds);
    const fadeSamples = Math.floor(sampleRate * 0.6);
    const buffer = ctx.createBuffer(2, length, sampleRate);

    for (let ch = 0; ch < 2; ch++) {
      const rawLen = length + fadeSamples;
      const raw = new Float32Array(rawLen);
      let b0 = 0;
      let b1 = 0;
      let b2 = 0;
      let b3 = 0;
      let b4 = 0;

      for (let i = 0; i < rawLen; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.99765 * b0 + white * 0.099046;
        b1 = 0.96300 * b1 + white * 0.2965164;
        b2 = 0.57000 * b2 + white * 1.0526913;
        b3 = 0.18480 * b3 + white * 0.5;
        b4 = 0.85 * b4 + (b0 + b1 + b2 + b3) * 0.15;
        raw[i] = b4 * 0.055;
      }

      const out = buffer.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        out[i] = raw[i];
      }
      for (let i = 0; i < fadeSamples; i++) {
        const ratio = i / fadeSamples;
        const fadeIn = Math.sin(ratio * Math.PI * 0.5);
        const fadeOut = Math.cos(ratio * Math.PI * 0.5);
        out[i] = raw[i] * fadeIn + raw[length + i] * fadeOut;
      }
    }

    return buffer;
  }

  private initGraph(): void {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    this.ctx = ctx;
    // 電話・Siri 等で中断され suspended になっても、有効中なら自動復帰を試みる
    ctx.addEventListener?.('statechange', () => {
      if (this.enabled && !this.isHidden && ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
    });

    const master = ctx.createGain();
    master.gain.value = 0.0001;
    master.connect(ctx.destination);
    this.masterGain = master;

    // 連打時や残響重なり時の音割れを防ぐソフトリミッター
    let postDuckNode: AudioNode = master;
    if (typeof ctx.createDynamicsCompressor === 'function') {
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -10;
      limiter.knee.value = 12;
      limiter.ratio.value = 8;
      limiter.attack.value = 0.005;
      limiter.release.value = 0.18;
      limiter.connect(master);
      postDuckNode = limiter;
    }

    // 朗詠中の環境音ダッキング専用ゲイン
    const ambientDuck = ctx.createGain();
    ambientDuck.gain.value = this.isDucked ? 0.3 : 1.0;
    ambientDuck.connect(postDuckNode);
    this.ambientDuckGain = ambientDuck;

    // マスター手前の柔らかな高域シェルビング
    const masterSoftFilter = ctx.createBiquadFilter();
    masterSoftFilter.type = 'lowpass';
    masterSoftFilter.frequency.value = 4600;
    masterSoftFilter.Q.value = 0.5;
    masterSoftFilter.connect(ambientDuck);
    this.masterSoftFilter = masterSoftFilter;

    // 共通の柔らかな残響バス
    const reverbSend = ctx.createGain();
    reverbSend.gain.value = 1.0;

    const convolver = ctx.createConvolver();
    convolver.buffer = this.createSoftStudyImpulse(ctx, 2.35);

    const reverbDamp = ctx.createBiquadFilter();
    reverbDamp.type = 'lowpass';
    reverbDamp.frequency.value = 1850;
    reverbDamp.Q.value = 0.55;

    const reverbReturn = ctx.createGain();
    reverbReturn.gain.value = 0.52;

    reverbSend.connect(convolver);
    convolver.connect(reverbDamp);
    reverbDamp.connect(reverbReturn);
    reverbReturn.connect(masterSoftFilter);
    this.reverbSend = reverbSend;

    // 1. 夜風（シームレスなステレオ・ピンクノイズ + 障子越しの帯域整形）
    const noiseBuffer = this.createSeamlessStereoPinkNoise(ctx, 8);
    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = noiseBuffer;
    noiseSrc.loop = true;

    const breezeHighpass = ctx.createBiquadFilter();
    breezeHighpass.type = 'highpass';
    breezeHighpass.frequency.value = 78;
    breezeHighpass.Q.value = 0.55;

    const breezeFilter = ctx.createBiquadFilter();
    breezeFilter.type = 'lowpass';
    breezeFilter.frequency.value = 420;
    breezeFilter.Q.value = 0.55;

    const breezeSwellLfo = ctx.createOscillator();
    breezeSwellLfo.type = 'sine';
    breezeSwellLfo.frequency.value = 0.065;

    const breezeSwellDepth = ctx.createGain();
    breezeSwellDepth.gain.value = 22;

    breezeSwellLfo.connect(breezeSwellDepth);
    breezeSwellDepth.connect(breezeFilter.frequency);

    const breezeGain = ctx.createGain();
    breezeGain.gain.value = 0.03;

    noiseSrc.connect(breezeHighpass);
    breezeHighpass.connect(breezeFilter);
    breezeFilter.connect(breezeGain);
    breezeGain.connect(masterSoftFilter);

    const breezeReverbSend = ctx.createGain();
    breezeReverbSend.gain.value = 0.24;
    breezeGain.connect(breezeReverbSend);
    breezeReverbSend.connect(reverbSend);

    // 1.5. 軒先をかすかに通り抜ける夜風（LFOで緩やかに揺れるバンドパスノイズ）
    const gustBandpass = ctx.createBiquadFilter();
    gustBandpass.type = 'bandpass';
    gustBandpass.frequency.value = 460;
    gustBandpass.Q.value = 2.6;

    const gustFreqLfo = ctx.createOscillator();
    gustFreqLfo.type = 'sine';
    gustFreqLfo.frequency.value = 0.042; // 約24秒周期のゆったりした風のうねり

    const gustFreqDepth = ctx.createGain();
    gustFreqDepth.gain.value = 155;
    gustFreqLfo.connect(gustFreqDepth);
    gustFreqDepth.connect(gustBandpass.frequency);

    const gustGain = ctx.createGain();
    gustGain.gain.value = 0.0095;

    const gustAmpLfo = ctx.createOscillator();
    gustAmpLfo.type = 'sine';
    gustAmpLfo.frequency.value = 0.058;

    const gustAmpDepth = ctx.createGain();
    gustAmpDepth.gain.value = 0.0065;
    gustAmpLfo.connect(gustAmpDepth);
    gustAmpDepth.connect(gustGain.gain);

    const gustPanner = this.createOptionalPanner(-0.22);
    noiseSrc.connect(gustBandpass);
    gustBandpass.connect(gustGain);
    gustGain.connect(gustPanner);
    gustPanner.connect(masterSoftFilter);

    const gustReverbSend = ctx.createGain();
    gustReverbSend.gain.value = 0.45;
    gustPanner.connect(gustReverbSend);
    gustReverbSend.connect(reverbSend);

    noiseSrc.start();
    breezeSwellLfo.start();
    gustFreqLfo.start();
    gustAmpLfo.start();

    this.breezeFilter = breezeFilter;
    this.breezeGain = breezeGain;

    // 2. 極小の温かな和音倍音
    const padFilter = ctx.createBiquadFilter();
    padFilter.type = 'lowpass';
    padFilter.frequency.value = 255;
    padFilter.Q.value = 0.5;

    const padGain = ctx.createGain();
    padGain.gain.value = 0.0085;

    const osc1 = ctx.createOscillator();
    osc1.type = 'sine';
    osc1.frequency.value = 146.83;

    const osc2 = ctx.createOscillator();
    osc2.type = 'triangle';
    osc2.frequency.value = 220.0;

    const osc2SubGain = ctx.createGain();
    osc2SubGain.gain.value = 0.28;

    osc1.connect(padFilter);
    osc2.connect(osc2SubGain);
    osc2SubGain.connect(padFilter);
    padFilter.connect(padGain);
    padGain.connect(masterSoftFilter);

    const padReverbSend = ctx.createGain();
    padReverbSend.gain.value = 0.28;
    padGain.connect(padReverbSend);
    padReverbSend.connect(reverbSend);

    osc1.start();
    osc2.start();

    this.padGain = padGain;
    this.initialized = true;
  }

  private scheduleNextNightDetail(): void {
    if (!this.enabled || this.isHidden) return;
    if (this.detailTimerId !== null) {
      window.clearTimeout(this.detailTimerId);
      this.detailTimerId = null;
    }

    const delayMs = 6200 + Math.random() * 8000;
    this.detailTimerId = window.setTimeout(() => {
      this.detailTimerId = null;
      if (!this.enabled || this.isHidden) return;
      if (Math.random() < 0.6) {
        const pan = (Math.random() - 0.5) * 1.1;
        this.playDistantCricket(pan, 1.0);

        if (Math.random() < 0.35) {
          if (this.cricketEchoTimerId !== null) {
            window.clearTimeout(this.cricketEchoTimerId);
            this.cricketEchoTimerId = null;
          }
          const echoDelay = 1150 + Math.random() * 900;
          this.cricketEchoTimerId = window.setTimeout(() => {
            this.cricketEchoTimerId = null;
            if (!this.enabled || this.isHidden) return;
            this.playDistantCricket(pan * -0.75, 0.72);
          }, echoDelay);
        }
      } else {
        const notes = [587.33, 659.25, 783.99, 880.0];
        const note = notes[Math.floor(Math.random() * notes.length)];
        this.playSoftChime(note, 0.012 + this.currentLanternPhase * 0.006);
      }
      this.scheduleNextNightDetail();
    }, delayMs);
  }

  private playDistantCricket(pan = 0, intensityScale = 1.0): void {
    if (
      !this.enabled ||
      this.isHidden ||
      !this.ctx ||
      this.ctx.state !== 'running' ||
      !this.masterSoftFilter ||
      this.activeSfxCount >= this.maxConcurrentSfx
    ) {
      return;
    }

    try {
      const now = this.ctx.currentTime;
      const duration = 0.95 + Math.random() * 0.65;

      const baseFreq = 2780 + Math.random() * 260;
      const carrier = this.ctx.createOscillator();
      carrier.type = 'sine';
      carrier.frequency.setValueAtTime(baseFreq, now);
      carrier.frequency.linearRampToValueAtTime(baseFreq - 22, now + duration);

      // 柔らかな高域FM変調（耳に刺さらない自然な虫の声の揺らぎ）
      const fmOsc = this.ctx.createOscillator();
      fmOsc.type = 'sine';
      fmOsc.frequency.setValueAtTime(24 + Math.random() * 8, now);
      const fmDepth = this.ctx.createGain();
      fmDepth.gain.setValueAtTime(14 + Math.random() * 6, now);
      fmOsc.connect(fmDepth);
      fmDepth.connect(carrier.frequency);

      const amGain = this.ctx.createGain();
      amGain.gain.setValueAtTime(0.62, now);

      const lfo = this.ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.setValueAtTime(13.5 + Math.random() * 3.0, now);

      const lfoDepth = this.ctx.createGain();
      lfoDepth.gain.value = 0.3;

      lfo.connect(lfoDepth);
      lfoDepth.connect(amGain.gain);

      const bandpass = this.ctx.createBiquadFilter();
      bandpass.type = 'bandpass';
      bandpass.frequency.value = baseFreq - 60;
      bandpass.Q.value = 2.0;

      const dampLowpass = this.ctx.createBiquadFilter();
      dampLowpass.type = 'lowpass';
      dampLowpass.frequency.value = 2850;
      dampLowpass.Q.value = 0.55;

      const peakGain = (0.009 + Math.random() * 0.003) * intensityScale;
      const envGain = this.ctx.createGain();
      envGain.gain.setValueAtTime(0.0001, now);
      envGain.gain.linearRampToValueAtTime(peakGain, now + 0.3);
      envGain.gain.setValueAtTime(peakGain, now + Math.max(0.35, duration - 0.4));
      envGain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

      const panner = this.createOptionalPanner(pan);

      const dryGain = this.ctx.createGain();
      dryGain.gain.value = 0.36;

      carrier.connect(bandpass);
      bandpass.connect(dampLowpass);
      dampLowpass.connect(amGain);
      amGain.connect(envGain);
      envGain.connect(panner);

      panner.connect(dryGain);
      dryGain.connect(this.masterSoftFilter);

      let wetSend: GainNode | null = null;
      if (this.reverbSend) {
        wetSend = this.ctx.createGain();
        wetSend.gain.value = 0.92;
        panner.connect(wetSend);
        wetSend.connect(this.reverbSend);
      }

      this.activeSfxCount++;
      carrier.onended = () => {
        this.activeSfxCount = Math.max(0, this.activeSfxCount - 1);
        try {
          carrier.disconnect();
          fmOsc.disconnect();
          fmDepth.disconnect();
          lfo.disconnect();
          lfoDepth.disconnect();
          bandpass.disconnect();
          dampLowpass.disconnect();
          amGain.disconnect();
          envGain.disconnect();
          panner.disconnect();
          dryGain.disconnect();
          wetSend?.disconnect();
        } catch {
          // Ignore
        }
      };

      carrier.start(now);
      fmOsc.start(now);
      lfo.start(now);
      carrier.stop(now + duration + 0.06);
      fmOsc.stop(now + duration + 0.06);
      lfo.stop(now + duration + 0.06);
    } catch {
      // Ignore
    }
  }
}
