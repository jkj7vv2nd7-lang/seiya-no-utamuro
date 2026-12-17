import type { AtmosphereState } from './types';

interface DustMote {
  x: number;      // normalized 0..1
  y: number;      // normalized 0..1
  radius: number;
  vx: number;
  vy: number;
  phase: number;
  alpha: number;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * 深夜の書斎（行灯の灯り・和紙の質感・青海波の透かし・布の帳）を
 * 滑らかに描画するフルビューポート Canvas 2D レンダラー
 */
export class StudyAtmosphereRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private width = 1280;
  private height = 720;
  private dpr = 1;

  private elapsedSeconds = 0;
  private introProgress = 0;
  private lanternPhase = 0.5;
  private moonPhase = 0.5;
  private wickOffsetX = 0;
  private wickOffsetY = 0;
  private recitationActive = false;
  private recitationPulse = 0;
  private reducedMotion = false;

  private backdropImg: HTMLImageElement | null = null;
  private backdropReady = false;
  private washiPattern: CanvasPattern | null = null;
  private washiFiberPattern: CanvasPattern | null = null;
  private seigaihaPattern: CanvasPattern | null = null;
  private motes: DustMote[] = [];

  private readonly onResizeBound: () => void;
  private motionMediaQuery: MediaQueryList | null = null;
  private readonly onMotionChangeBound: (e: MediaQueryListEvent) => void;
  private destroyed = false;
  private needsStaticRedraw = true;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) {
      throw new Error('Could not acquire 2D canvas context');
    }
    this.ctx = ctx;

    this.onMotionChangeBound = (e: MediaQueryListEvent) => {
      this.reducedMotion = e.matches;
      this.needsStaticRedraw = true;
      if (e.matches) this.completeIntroImmediately();
    };
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      this.motionMediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
      this.reducedMotion = this.motionMediaQuery.matches;
      this.motionMediaQuery.addEventListener?.('change', this.onMotionChangeBound);
      // 動きを減らす設定では導入演出を待たせず即座に表示する
      if (this.reducedMotion) this.completeIntroImmediately();
    }

    this.initMotes();
    this.washiFiberPattern = this.buildWashiFiberPattern();
    this.seigaihaPattern = this.buildSeigaihaPattern();
    this.loadRasterAssets();

    this.onResizeBound = () => this.resize();
    this.resize();
    window.addEventListener('resize', this.onResizeBound);
  }

  public destroy(): void {
    this.destroyed = true;
    window.removeEventListener('resize', this.onResizeBound);
    this.motionMediaQuery?.removeEventListener?.('change', this.onMotionChangeBound);
  }

  public setReciting(active: boolean): void {
    this.recitationActive = active;
    this.needsStaticRedraw = true;
    if (!active) {
      this.recitationPulse = Math.min(this.recitationPulse, 0.25);
    }
  }

  public triggerRecitationBreath(strength = 0.75): void {
    if (this.reducedMotion) return;
    this.recitationPulse = Math.max(this.recitationPulse, clamp01(strength));
  }

  public resize(): void {
    if (this.destroyed) return;
    const rect = this.canvas.parentElement?.getBoundingClientRect();
    const w = Math.max(320, Math.round(rect?.width || window.innerWidth || 1280));
    const h = Math.max(320, Math.round(rect?.height || window.innerHeight || 720));
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = w;
    this.height = h;
    this.needsStaticRedraw = true;

    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  public step(dtSeconds: number): AtmosphereState {
    const dt = Math.max(0, Math.min(dtSeconds, 0.25));
    this.elapsedSeconds += dt;

    // 3秒の導入演出（0..1s: 灯り, 1..2s: 和紙と帳, 2..3s: 題字と歌）
    this.introProgress = clamp01(this.elapsedSeconds / 3.0);

    // 朗詠の息づかいパルスを滑らかに減衰
    const pulseDecay = this.recitationActive ? 0.52 : 1.35;
    this.recitationPulse = Math.max(0, this.recitationPulse - dt * pulseDecay);

    if (this.reducedMotion) {
      this.lanternPhase = this.recitationActive ? 0.62 : 0.54;
      this.moonPhase = 0.5;
      this.wickOffsetX = 0;
      this.wickOffsetY = 0;
      return this.getState();
    }

    // 3.8秒周期の静かな呼吸 + 7.2秒のゆるやかなうねり + 有機的な灯芯の微細揺らぎ
    const t = this.elapsedSeconds;
    const primaryBreath = 0.5 - 0.5 * Math.cos((t * Math.PI * 2) / 3.8);
    const slowDrift = 0.5 - 0.5 * Math.cos((t * Math.PI * 2) / 7.2 + 1.05);
    const microFlicker =
      0.016 * Math.sin(t * 1.55) +
      0.011 * Math.sin(t * 2.75 + 0.9) +
      0.006 * Math.sin(t * 4.6 + 2.1);
    const recitationBoost =
      (this.recitationActive ? 0.065 : 0) + this.recitationPulse * 0.14;
    this.lanternPhase = clamp01(
      0.24 + primaryBreath * 0.48 + slowDrift * 0.11 + microFlicker + recitationBoost,
    );

    // 行灯の灯芯のわずかな揺らぎ（±1.6px 程度の上品な揺れ）
    this.wickOffsetX = Math.sin(t * 1.15) * 1.1 + Math.sin(t * 2.6 + 0.5) * 0.5;
    this.wickOffsetY = Math.cos(t * 0.92 + 0.8) * 0.9 + Math.sin(t * 2.1) * 0.4;

    // 11.4秒周期の静謐な月光の呼吸
    this.moonPhase = clamp01(
      0.5 + 0.36 * Math.sin((t * Math.PI * 2) / 11.4) + 0.14 * Math.sin((t * Math.PI * 2) / 19.0 + 1.4),
    );

    // 塵のゆるやかな浮遊
    for (const m of this.motes) {
      m.x += m.vx * dt + Math.sin(this.elapsedSeconds * 0.38 + m.phase) * 0.0018 * dt;
      m.y += m.vy * dt;
      if (m.y < -0.05) {
        m.y = 1.05;
        m.x = 0.15 + Math.random() * 0.7;
      }
      if (m.x < -0.05) m.x = 1.05;
      if (m.x > 1.05) m.x = -0.05;
    }

    return this.getState();
  }

  public getState(): AtmosphereState {
    return {
      introProgress: this.introProgress,
      lanternPhase: this.lanternPhase,
      moonPhase: this.moonPhase,
      elapsedSeconds: this.elapsedSeconds,
      reducedMotion: this.reducedMotion,
    };
  }

  public completeIntroImmediately(): void {
    if (this.elapsedSeconds < 3.0) {
      this.elapsedSeconds = 3.0;
      this.introProgress = 1.0;
    }
  }

  public render(): void {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    const t = this.elapsedSeconds;

    // 導入ステージごとの出現係数
    const glowReveal = smoothstep(0.0, 1.05, t);     // 0–1s: 行灯の灯りが静かに灯る
    const textureReveal = smoothstep(0.55, 2.0, t);  // 1–2s: 書斎の奥行き・和紙・帳が浮かぶ

    // 1. 濃藍〜墨色（#121926 〜 #1C1B19）の静謐な深夜の下地
    const baseGrad = ctx.createLinearGradient(0, 0, 0, h);
    baseGrad.addColorStop(0.0, '#121926');
    baseGrad.addColorStop(0.52, '#171920');
    baseGrad.addColorStop(1.0, '#1C1B19');
    ctx.fillStyle = baseGrad;
    ctx.fillRect(0, 0, w, h);

    // 2. 深夜の書斎イラスト（cover フィット・抑えた明度で和歌の可読性と静けさを保つ）
    let lanternX = w * 0.375;
    let lanternY = h * 0.62;
    if (this.backdropReady && this.backdropImg) {
      const img = this.backdropImg;
      const imgRatio = img.naturalWidth / Math.max(1, img.naturalHeight);
      const viewRatio = w / Math.max(1, h);
      let drawW = w;
      let drawH = h;
      let drawX = 0;
      let drawY = 0;
      if (viewRatio > imgRatio) {
        drawW = w;
        drawH = w / imgRatio;
        drawY = (h - drawH) * 0.5;
      } else {
        drawH = h;
        drawW = h * imgRatio;
        drawX = (w - drawW) * 0.45;
      }

      // イラスト内の行灯位置に補助光を自然に合わせる
      lanternX = drawX + drawW * 0.378;
      lanternY = drawY + drawH * 0.625;

      ctx.save();
      ctx.globalAlpha = textureReveal * (0.43 + this.lanternPhase * 0.045);
      ctx.drawImage(img, drawX, drawY, drawW, drawH);
      ctx.restore();

      // 濃藍・墨色の柔らかな薄ベールで書斎全体を深夜のトーンに沈める
      ctx.save();
      const nightVeil = ctx.createLinearGradient(0, 0, 0, h);
      nightVeil.addColorStop(0.0, 'rgba(18, 25, 38, 0.46)');
      nightVeil.addColorStop(0.48, 'rgba(26, 26, 26, 0.34)');
      nightVeil.addColorStop(1.0, 'rgba(20, 22, 28, 0.48)');
      ctx.fillStyle = nightVeil;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }

    // 2.5. 障子と夜気の向こうに滲む静かな月影と淡い雲の揺らぎ（左上余白に上品に配置）
    if (textureReveal > 0.01) {
      const moonX = w * 0.165;
      const moonY = h * 0.215;
      const moonR = Math.min(w, h) * 0.042;
      const moonHaloR = Math.min(w, h) * (0.28 + this.moonPhase * 0.032);
      const moonAlpha = textureReveal * (0.085 + this.moonPhase * 0.038);

      ctx.save();
      ctx.globalCompositeOperation = 'screen';

      // 月暈（つきがさ）：銀藍〜胡粉の微かな広がり
      const moonHalo = ctx.createRadialGradient(moonX, moonY, moonR * 0.2, moonX, moonY, moonHaloR);
      moonHalo.addColorStop(0.0, `rgba(226, 232, 242, ${(moonAlpha * 1.15).toFixed(4)})`);
      moonHalo.addColorStop(0.24, `rgba(186, 198, 220, ${(moonAlpha * 0.62).toFixed(4)})`);
      moonHalo.addColorStop(0.58, `rgba(116, 134, 168, ${(moonAlpha * 0.22).toFixed(4)})`);
      moonHalo.addColorStop(1.0, 'rgba(18, 25, 38, 0)');
      ctx.fillStyle = moonHalo;
      ctx.fillRect(0, 0, w, h);

      // 薄雲越しに柔らかく浮かぶ月輪
      const moonDisc = ctx.createRadialGradient(moonX, moonY, 0, moonX, moonY, moonR * 1.35);
      moonDisc.addColorStop(0.0, `rgba(243, 240, 232, ${(moonAlpha * 1.65).toFixed(4)})`);
      moonDisc.addColorStop(0.55, `rgba(226, 230, 238, ${(moonAlpha * 0.92).toFixed(4)})`);
      moonDisc.addColorStop(1.0, 'rgba(186, 198, 220, 0)');
      ctx.fillStyle = moonDisc;
      ctx.beginPath();
      ctx.arc(moonX, moonY, moonR * 1.35, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // 月の前をゆるやかに横切るごく薄い夜雲（reducedMotion時は静止）
      const cloudOffset = this.reducedMotion ? 0 : Math.sin(t * 0.11) * moonR * 1.9;
      ctx.save();
      const cloudGrad = ctx.createLinearGradient(
        moonX - moonR * 3.2 + cloudOffset,
        moonY + moonR * 0.15,
        moonX + moonR * 3.2 + cloudOffset,
        moonY + moonR * 0.35,
      );
      cloudGrad.addColorStop(0.0, 'rgba(18, 25, 38, 0)');
      cloudGrad.addColorStop(0.35, `rgba(20, 26, 39, ${(textureReveal * 0.24).toFixed(4)})`);
      cloudGrad.addColorStop(0.65, `rgba(18, 25, 38, ${(textureReveal * 0.18).toFixed(4)})`);
      cloudGrad.addColorStop(1.0, 'rgba(18, 25, 38, 0)');
      ctx.fillStyle = cloudGrad;
      ctx.beginPath();
      ctx.ellipse(moonX + cloudOffset, moonY + moonR * 0.25, moonR * 3.2, moonR * 0.62, -0.06, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 3. 行灯の灯り：琥珀色〜金泥色のぬくもりが濃藍・墨色へ溶け込む多段放射グラデーション
    const cx = w * 0.5 + this.wickOffsetX * 0.6;
    const cy = h * 0.48 + this.wickOffsetY * 0.6;
    const maxR = Math.max(w, h) * (0.58 + this.lanternPhase * 0.045);
    const baseGlow = 0.06 + glowReveal * 0.94;
    const lanternAlpha = baseGlow * (0.125 + this.lanternPhase * 0.062);

    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    const centerGlow = ctx.createRadialGradient(cx, cy, maxR * 0.01, cx, cy, maxR);
    centerGlow.addColorStop(0.0, `rgba(232, 188, 124, ${lanternAlpha.toFixed(4)})`);
    centerGlow.addColorStop(0.18, `rgba(222, 174, 108, ${(lanternAlpha * 0.78).toFixed(4)})`);
    centerGlow.addColorStop(0.38, `rgba(198, 148, 86, ${(lanternAlpha * 0.46).toFixed(4)})`);
    centerGlow.addColorStop(0.58, `rgba(148, 106, 62, ${(lanternAlpha * 0.21).toFixed(4)})`);
    centerGlow.addColorStop(0.78, `rgba(82, 62, 46, ${(lanternAlpha * 0.075).toFixed(4)})`);
    centerGlow.addColorStop(0.92, `rgba(34, 34, 42, ${(lanternAlpha * 0.018).toFixed(4)})`);
    centerGlow.addColorStop(1.0, 'rgba(18, 25, 38, 0)');
    ctx.fillStyle = centerGlow;
    ctx.fillRect(0, 0, w, h);

    // 左奥の行灯そのものに寄り添う柔らかな金泥色の芯光（灯芯の微細な揺らぎを反映）
    const lx = lanternX + this.wickOffsetX;
    const ly = lanternY + this.wickOffsetY;
    const auxR = Math.min(w, h) * (0.36 + this.lanternPhase * 0.042);
    const auxAlpha = baseGlow * (0.138 + this.lanternPhase * 0.058);
    const auxGlow = ctx.createRadialGradient(lx, ly, auxR * 0.01, lx, ly, auxR);
    auxGlow.addColorStop(0.0, `rgba(242, 202, 138, ${auxAlpha.toFixed(4)})`);
    auxGlow.addColorStop(0.22, `rgba(224, 174, 106, ${(auxAlpha * 0.68).toFixed(4)})`);
    auxGlow.addColorStop(0.48, `rgba(184, 132, 74, ${(auxAlpha * 0.30).toFixed(4)})`);
    auxGlow.addColorStop(0.76, `rgba(96, 70, 48, ${(auxAlpha * 0.08).toFixed(4)})`);
    auxGlow.addColorStop(1.0, 'rgba(18, 25, 38, 0)');
    ctx.fillStyle = auxGlow;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();

    // 4. 和紙の繊維・抄紙テクスチャ（プロシージャルな楮繊維を主役に、画像下地は極薄く添える）
    if (textureReveal > 0.005) {
      if (this.washiPattern) {
        ctx.save();
        ctx.globalCompositeOperation = 'soft-light';
        ctx.globalAlpha = textureReveal * (0.042 + this.lanternPhase * 0.012);
        ctx.fillStyle = this.washiPattern;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
      }

      if (this.washiFiberPattern) {
        ctx.save();
        ctx.globalCompositeOperation = 'soft-light';
        ctx.globalAlpha = textureReveal * (0.135 + this.lanternPhase * 0.02);
        ctx.fillStyle = this.washiFiberPattern;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();

        // 光の当たる中央付近にだけ、和紙の微細な繊維がほのかに浮かぶ
        ctx.save();
        ctx.globalAlpha = textureReveal * (0.046 + this.lanternPhase * 0.022);
        ctx.fillStyle = this.washiFiberPattern;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
      }
    }

    // 5. 青海波（せいがいは）の極薄透かし模様（文字の邪魔をしない上品な不透明度）
    if (this.seigaihaPattern && textureReveal > 0.005) {
      ctx.save();
      ctx.globalAlpha = textureReveal * (0.019 + this.lanternPhase * 0.005);
      ctx.fillStyle = this.seigaihaPattern;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }

    // 6. 灯りの中を漂う微かな塵（静謐な空間の奥行き）
    if (textureReveal > 0.05) {
      ctx.save();
      for (const m of this.motes) {
        const mx = m.x * w;
        const my = m.y * h;
        const dist = Math.hypot((mx - cx) / Math.max(1, w * 0.5), (my - cy) / Math.max(1, h * 0.5));
        const lightFactor = clamp01(1 - dist * 0.88);
        const flicker = 0.72 + 0.28 * Math.sin(t * 0.85 + m.phase);
        const a = textureReveal * m.alpha * lightFactor * flicker * (0.62 + this.lanternPhase * 0.25);
        if (a <= 0.004) continue;

        ctx.beginPath();
        ctx.arc(mx, my, m.radius, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(232, 202, 154, ${a.toFixed(4)})`;
        ctx.fill();
      }
      ctx.restore();
    }

    // 7. 布の帳（とばり）と濃藍・墨色の周辺減光：中心の灯りを柔らかく包み込む
    ctx.save();
    const edgeGradLeft = ctx.createLinearGradient(0, 0, w * 0.24, 0);
    edgeGradLeft.addColorStop(0.0, 'rgba(18, 25, 38, 0.76)');
    edgeGradLeft.addColorStop(0.45, 'rgba(22, 25, 32, 0.30)');
    edgeGradLeft.addColorStop(0.82, 'rgba(26, 26, 26, 0.07)');
    edgeGradLeft.addColorStop(1.0, 'rgba(28, 27, 25, 0)');
    ctx.fillStyle = edgeGradLeft;
    ctx.fillRect(0, 0, w * 0.25, h);

    const edgeGradRight = ctx.createLinearGradient(w, 0, w * 0.76, 0);
    edgeGradRight.addColorStop(0.0, 'rgba(18, 25, 38, 0.76)');
    edgeGradRight.addColorStop(0.45, 'rgba(22, 25, 32, 0.30)');
    edgeGradRight.addColorStop(0.82, 'rgba(26, 26, 26, 0.07)');
    edgeGradRight.addColorStop(1.0, 'rgba(28, 27, 25, 0)');
    ctx.fillStyle = edgeGradRight;
    ctx.fillRect(w * 0.75, 0, w * 0.25, h);

    const vignette = ctx.createRadialGradient(
      cx,
      cy,
      Math.min(w, h) * 0.24,
      cx,
      cy,
      Math.max(w, h) * 0.78,
    );
    vignette.addColorStop(0.0, 'rgba(28, 27, 25, 0)');
    vignette.addColorStop(0.46, 'rgba(24, 26, 30, 0.14)');
    vignette.addColorStop(0.76, 'rgba(18, 25, 38, 0.48)');
    vignette.addColorStop(1.0, 'rgba(18, 25, 38, 0.82)');
    ctx.fillStyle = vignette;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  }

  private initMotes(): void {
    this.motes = [];
    const isNarrow = typeof window !== 'undefined' && window.innerWidth < 600;
    const count = isNarrow ? 12 : 20;
    for (let i = 0; i < count; i++) {
      this.motes.push({
        x: 0.16 + Math.random() * 0.68,
        y: Math.random(),
        radius: 0.65 + Math.random() * 1.25,
        vx: (Math.random() - 0.5) * 0.0032,
        vy: -(0.003 + Math.random() * 0.007),
        phase: Math.random() * Math.PI * 2,
        alpha: 0.15 + Math.random() * 0.26,
      });
    }
  }

  private loadRasterAssets(): void {
    const backdrop = new Image();
    backdrop.onload = () => {
      if (this.destroyed) return;
      this.backdropImg = backdrop;
      this.backdropReady = true;
      this.needsStaticRedraw = true;
    };
    backdrop.onerror = () => {
      this.backdropReady = false;
    };
    backdrop.src = 'assets/study_backdrop.jpg';

    const washi = new Image();
    washi.onload = () => {
      if (this.destroyed) return;
      const tile = document.createElement('canvas');
      tile.width = 512;
      tile.height = 512;
      const tctx = tile.getContext('2d');
      if (tctx) {
        tctx.drawImage(washi, 0, 0, 512, 512);
        this.washiPattern = this.ctx.createPattern(tile, 'repeat');
        this.needsStaticRedraw = true;
      }
    };
    washi.onerror = () => {
      this.washiPattern = null;
    };
    washi.src = 'assets/washi_texture.jpg';
  }

  /**
   * 越前・美濃和紙のような繊細な楮（こうぞ）繊維と抄紙の粒状感を
   * シームレスに繰り返すプロシージャルタイルとして生成
   */
  private buildWashiFiberPattern(): CanvasPattern | null {
    const size = 320;
    const tile = document.createElement('canvas');
    tile.width = size;
    tile.height = size;
    const c = tile.getContext('2d');
    if (!c) return null;

    // 決定的な疑似乱数（毎フレーム・毎ロードで一貫した繊細な手触り）
    let seed = 0x5e1a2026;
    const rand = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    // 1. ごく淡い抄紙のむら（雲状の紙層）
    for (let i = 0; i < 24; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const r = 28 + rand() * 48;
      const isWarm = rand() > 0.45;
      for (const ox of [-size, 0, size]) {
        for (const oy of [-size, 0, size]) {
          if (x + ox + r < 0 || x + ox - r > size || y + oy + r < 0 || y + oy - r > size) continue;
          const g = c.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
          g.addColorStop(0, isWarm ? 'rgba(243, 239, 231, 0.045)' : 'rgba(184, 154, 110, 0.035)');
          g.addColorStop(1, 'rgba(243, 239, 231, 0)');
          c.fillStyle = g;
          c.fillRect(x + ox - r, y + oy - r, r * 2, r * 2);
        }
      }
    }

    // 2. 微細な紙のざらつき（胡粉・墨の極小粒子）
    for (let i = 0; i < 900; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const rad = 0.35 + rand() * 0.65;
      const bright = rand() > 0.42;
      const alpha = bright ? 0.04 + rand() * 0.07 : 0.03 + rand() * 0.05;
      c.fillStyle = bright
        ? `rgba(244, 239, 230, ${alpha.toFixed(3)})`
        : `rgba(24, 23, 22, ${alpha.toFixed(3)})`;
      c.fillRect(x, y, rad, rad);
    }

    // 3. 繊細な楮繊維（曲線ストロークをタイル端でシームレスに折り返す）
    c.lineCap = 'round';
    for (let i = 0; i < 160; i++) {
      const x0 = rand() * size;
      const y0 = rand() * size;
      const angle = rand() * Math.PI * 2;
      const len = 10 + rand() * 30;
      const bend = (rand() - 0.5) * 9;
      const x1 = x0 + Math.cos(angle) * len;
      const y1 = y0 + Math.sin(angle) * len;
      const cxp = (x0 + x1) * 0.5 - Math.sin(angle) * bend;
      const cyp = (y0 + y1) * 0.5 + Math.cos(angle) * bend;

      const tone = rand();
      const alpha = 0.055 + rand() * 0.11;
      if (tone < 0.68) {
        c.strokeStyle = `rgba(243, 239, 231, ${alpha.toFixed(3)})`; // 胡粉色
      } else if (tone < 0.92) {
        c.strokeStyle = `rgba(184, 154, 110, ${(alpha * 0.85).toFixed(3)})`; // 朽葉色
      } else {
        c.strokeStyle = `rgba(28, 27, 25, ${(alpha * 0.65).toFixed(3)})`; // 極微細な塵
      }
      c.lineWidth = 0.4 + rand() * 0.55;

      for (const ox of [-size, 0, size]) {
        for (const oy of [-size, 0, size]) {
          const minX = Math.min(x0, x1, cxp) + ox;
          const maxX = Math.max(x0, x1, cxp) + ox;
          const minY = Math.min(y0, y1, cyp) + oy;
          const maxY = Math.max(y0, y1, cyp) + oy;
          if (maxX < 0 || minX > size || maxY < 0 || minY > size) continue;
          c.beginPath();
          c.moveTo(x0 + ox, y0 + oy);
          c.quadraticCurveTo(cxp + ox, cyp + oy, x1 + ox, y1 + oy);
          c.stroke();
        }
      }
    }

    return this.ctx.createPattern(tile, 'repeat');
  }

  /**
   * 伝統文様「青海波（せいがいは）」のシームレスな透かしタイルを生成
   */
  private buildSeigaihaPattern(): CanvasPattern | null {
    const r = 36;
    const tile = document.createElement('canvas');
    tile.width = r * 2;
    tile.height = r;
    const c = tile.getContext('2d');
    if (!c) return null;

    c.strokeStyle = '#E8E2D5';
    c.lineWidth = 0.85;

    const drawWave = (cx: number, cy: number) => {
      for (const rad of [r * 0.92, r * 0.68, r * 0.44, r * 0.22]) {
        c.beginPath();
        c.arc(cx, cy, rad, Math.PI, 0, false);
        c.stroke();
      }
    };

    // 2段構成でシームレスに繰り返す
    drawWave(0, r);
    drawWave(r * 2, r);
    drawWave(r, r * 0.5);
    drawWave(0, 0);
    drawWave(r * 2, 0);
    drawWave(r, r * 1.5);

    return this.ctx.createPattern(tile, 'repeat');
  }
}
