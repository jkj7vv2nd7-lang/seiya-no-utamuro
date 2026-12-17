interface GoldMote {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  alpha: number;
  life: number;
  maxLife: number;
  twinklePhase: number;
  isVermilion: boolean;
}

interface SlashTrail {
  x0: number;
  y0: number;
  cx: number;
  cy: number;
  x1: number;
  y1: number;
  age: number;
  duration: number;
}

/**
 * 札払い・歌めくり時の「朱（蘇芳）と金泥の一閃＋極微の金粉」エフェクト
 * - アクティブな演出中のみ rAF を回し、完了後は自動停止して CPU 負荷 0 を維持
 * - prefers-reduced-motion: reduce 時は激しい軌道や粒子を抑えた静穏な金泥の余韻のみ描画
 */
export class CardSweepEffectRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private width = 1280;
  private height = 720;
  private dpr = 1;

  private slashes: SlashTrail[] = [];
  private motes: GoldMote[] = [];
  private rafId: number | null = null;
  private lastTs = 0;
  private reducedMotion = false;
  private destroyed = false;

  private readonly onResizeBound: () => void;
  private motionMediaQuery: MediaQueryList | null = null;
  private readonly onMotionChangeBound: (e: MediaQueryListEvent) => void;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not acquire 2D context for sweep effect canvas');
    }
    this.ctx = ctx;

    this.onMotionChangeBound = (e: MediaQueryListEvent) => {
      this.reducedMotion = e.matches;
      if (this.reducedMotion) {
        this.motes = [];
      }
    };
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      this.motionMediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
      this.reducedMotion = this.motionMediaQuery.matches;
      this.motionMediaQuery.addEventListener?.('change', this.onMotionChangeBound);
    }

    this.onResizeBound = () => this.resize();
    this.resize();
    window.addEventListener('resize', this.onResizeBound);
  }

  public resize(): void {
    if (this.destroyed) return;
    const rect = this.canvas.parentElement?.getBoundingClientRect();
    const w = Math.max(320, Math.round(rect?.width || window.innerWidth || 1280));
    const h = Math.max(320, Math.round(rect?.height || window.innerHeight || 720));
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = w;
    this.height = h;

    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  /**
   * 札払いの朱（蘇芳）と金泥の一閃＋金粉エフェクトを発火
   * @param direction 1: 右方向へ払う / -1: 左方向へ払う
   */
  public trigger(direction: 1 | -1 = 1): void {
    if (this.destroyed || document.hidden) return;

    const w = this.width;
    const h = this.height;
    const spanX = Math.min(w * 0.56, 420);
    const spanY = Math.min(h * 0.24, 150);
    const centerX = w * 0.5;
    const centerY = h * 0.47;

    const x0 = centerX - direction * spanX * 0.52;
    const y0 = centerY + spanY * 0.36;
    const x1 = centerX + direction * spanX * 0.54;
    const y1 = centerY - spanY * 0.34;
    const cx = centerX + direction * spanX * 0.06;
    const cy = centerY - spanY * 0.26;

    // 同時アクティブな軌道を最大2本に制限し、連打時の負荷を防止
    if (this.slashes.length >= 2) {
      this.slashes.shift();
    }

    this.slashes.push({
      x0,
      y0,
      cx,
      cy,
      x1,
      y1,
      age: 0,
      duration: this.reducedMotion ? 0.32 : 0.58,
    });

    // prefers-reduced-motion 有効時は粒子を飛ばさず静かな金泥の光跡のみにする
    if (!this.reducedMotion) {
      const moteCount = w < 600 ? 18 : 28;
      // 連打でも最大粒子数を 64 個に上限設定
      if (this.motes.length > 40) {
        this.motes.splice(0, this.motes.length - 40);
      }

      for (let i = 0; i < moteCount; i++) {
        const t = 0.08 + Math.random() * 0.86;
        const inv = 1 - t;
        const px = inv * inv * x0 + 2 * inv * t * cx + t * t * x1;
        const py = inv * inv * y0 + 2 * inv * t * cy + t * t * y1;
        const spread = (Math.random() - 0.5) * 26;

        this.motes.push({
          x: px + spread,
          y: py + (Math.random() - 0.5) * 22,
          vx: direction * (18 + Math.random() * 52) + (Math.random() - 0.5) * 18,
          vy: -(8 + Math.random() * 28) + (Math.random() - 0.5) * 16,
          radius: 0.7 + Math.random() * 1.65,
          alpha: 0.45 + Math.random() * 0.45,
          life: 0,
          maxLife: 0.65 + Math.random() * 0.65,
          twinklePhase: Math.random() * Math.PI * 2,
          isVermilion: Math.random() < 0.24,
        });
      }
    }

    this.ensureLoop();
  }

  public clear(): void {
    this.slashes = [];
    this.motes = [];
    this.stopLoop();
    this.ctx.clearRect(0, 0, this.width, this.height);
  }

  public handleVisibilityChange(hidden: boolean): void {
    if (hidden) {
      this.clear();
    }
  }

  public destroy(): void {
    this.destroyed = true;
    this.clear();
    window.removeEventListener('resize', this.onResizeBound);
    this.motionMediaQuery?.removeEventListener?.('change', this.onMotionChangeBound);
  }

  private ensureLoop(): void {
    if (this.rafId !== null || this.destroyed) return;
    this.lastTs = 0;
    const frame = (ts: number) => {
      if (this.destroyed) {
        this.rafId = null;
        return;
      }
      if (this.lastTs === 0) {
        this.lastTs = ts;
      }
      const dt = Math.min((ts - this.lastTs) / 1000, 0.05);
      this.lastTs = ts;

      this.stepAndRender(dt);

      if (this.slashes.length > 0 || this.motes.length > 0) {
        this.rafId = window.requestAnimationFrame(frame);
      } else {
        this.rafId = null;
        this.ctx.clearRect(0, 0, this.width, this.height);
      }
    };
    this.rafId = window.requestAnimationFrame(frame);
  }

  private stopLoop(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private stepAndRender(dt: number): void {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);

    // 1. 朱（蘇芳）と金泥の一閃軌道
    for (let i = this.slashes.length - 1; i >= 0; i--) {
      const s = this.slashes[i];
      s.age += dt;
      const p = s.age / s.duration;
      if (p >= 1) {
        this.slashes.splice(i, 1);
        continue;
      }

      if (this.reducedMotion) {
        // 静穏モード：中央に柔らかな金泥の光輪が一瞬だけ灯って消える
        const fade = Math.sin(p * Math.PI);
        const mx = (s.x0 + s.x1) * 0.5;
        const my = (s.y0 + s.y1) * 0.5;
        const r = Math.min(this.width, this.height) * 0.22;
        const grad = ctx.createRadialGradient(mx, my, 0, mx, my, r);
        grad.addColorStop(0, `rgba(223, 179, 118, ${(fade * 0.16).toFixed(4)})`);
        grad.addColorStop(0.5, `rgba(185, 107, 82, ${(fade * 0.08).toFixed(4)})`);
        grad.addColorStop(1, 'rgba(18, 25, 38, 0)');
        ctx.save();
        ctx.fillStyle = grad;
        ctx.fillRect(mx - r, my - r, r * 2, r * 2);
        ctx.restore();
        continue;
      }

      // 描画区間（素早く駆け抜け、余韻を残して消える）
      const head = Math.min(1, p * 2.15);
      const tail = Math.max(0, (p - 0.16) / 0.84);
      const opacity = Math.sin(Math.min(1, p * 1.1) * Math.PI) * (1 - p * 0.45);

      if (head <= tail || opacity <= 0.005) continue;

      const segments = 16;
      const pts: Array<{ x: number; y: number }> = [];
      for (let k = 0; k <= segments; k++) {
        const t = tail + ((head - tail) * k) / segments;
        const inv = 1 - t;
        pts.push({
          x: inv * inv * s.x0 + 2 * inv * t * s.cx + t * t * s.x1,
          y: inv * inv * s.y0 + 2 * inv * t * s.cy + t * t * s.y1,
        });
      }

      const startPt = pts[0];
      const endPt = pts[pts.length - 1];

      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      // 外層の蘇芳・朱の柔らかな払いの軌跡
      const vermilionGrad = ctx.createLinearGradient(startPt.x, startPt.y, endPt.x, endPt.y);
      vermilionGrad.addColorStop(0, 'rgba(158, 58, 58, 0)');
      vermilionGrad.addColorStop(0.35, `rgba(185, 92, 74, ${(opacity * 0.55).toFixed(4)})`);
      vermilionGrad.addColorStop(0.78, `rgba(214, 126, 98, ${(opacity * 0.72).toFixed(4)})`);
      vermilionGrad.addColorStop(1, 'rgba(232, 188, 124, 0)');

      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let k = 1; k < pts.length; k++) {
        ctx.lineTo(pts[k].x, pts[k].y);
      }
      ctx.strokeStyle = vermilionGrad;
      ctx.lineWidth = 5.5;
      ctx.stroke();

      // 芯の金泥（きんでい）の繊細な一閃
      const goldGrad = ctx.createLinearGradient(startPt.x, startPt.y, endPt.x, endPt.y);
      goldGrad.addColorStop(0, 'rgba(223, 179, 118, 0)');
      goldGrad.addColorStop(0.42, `rgba(236, 198, 134, ${(opacity * 0.85).toFixed(4)})`);
      goldGrad.addColorStop(0.84, `rgba(252, 241, 212, ${(opacity * 0.95).toFixed(4)})`);
      goldGrad.addColorStop(1, 'rgba(252, 241, 212, 0)');

      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let k = 1; k < pts.length; k++) {
        ctx.lineTo(pts[k].x, pts[k].y);
      }
      ctx.strokeStyle = goldGrad;
      ctx.lineWidth = 1.9;
      ctx.stroke();
      ctx.restore();
    }

    // 2. 極微の金粉・朱の飛沫が静かに舞い散る
    ctx.save();
    for (let i = this.motes.length - 1; i >= 0; i--) {
      const m = this.motes[i];
      m.life += dt;
      if (m.life >= m.maxLife) {
        this.motes.splice(i, 1);
        continue;
      }

      // 空気抵抗でゆるやかに減速しながら浮遊
      const drag = Math.pow(0.18, dt);
      m.vx *= drag;
      m.vy = m.vy * drag + 8 * dt;
      m.x += m.vx * dt;
      m.y += m.vy * dt;

      const progress = m.life / m.maxLife;
      const env = Math.sin(Math.min(1, progress * 1.15) * Math.PI) * (1 - progress * 0.35);
      const twinkle = 0.7 + 0.3 * Math.sin(m.life * 10 + m.twinklePhase);
      const a = m.alpha * env * twinkle;
      if (a <= 0.005) continue;

      ctx.beginPath();
      ctx.arc(m.x, m.y, m.radius, 0, Math.PI * 2);
      ctx.fillStyle = m.isVermilion
        ? `rgba(206, 114, 92, ${a.toFixed(4)})`
        : `rgba(238, 204, 138, ${a.toFixed(4)})`;
      ctx.fill();
    }
    ctx.restore();
  }
}
