import type { UtamakuraSpot } from './types';

/**
 * 収録十二首の情景に寄せた古都・歌枕の古地図データ（歌の舞台そのものとは限らない）
 * 座標（xPercent, yPercent）は和紙古地図SVG（560x360）の地形に対応
 */
export const UTAMAKURA_SPOTS: readonly UtamakuraSpot[] = [
  {
    id: 'ogurayama',
    name: '小倉山・嵯峨野',
    reading: 'おぐらやま・さがの',
    region: '山城国・洛西',
    xPercent: 28,
    yPercent: 28,
    lore: '百人一首撰定の地として知られる洛西の静かな山並み。秋の夜長や月に託す述懐の調べが息づく。',
    poemNumbers: [3, 86],
  },
  {
    id: 'heiankyo',
    name: '平安京・大内',
    reading: 'へいあんきょう・おおうち',
    region: '山城国・洛中',
    xPercent: 50,
    yPercent: 32,
    lore: '御簾と行灯の灯りが揺れる夜の都。短夜の語らいや、退位を控えた帝が仰いだ夜半の月が詠まれた。',
    poemNumbers: [36, 68, 79, 81],
  },
  {
    id: 'osaka',
    name: '逢坂の関・湖畔',
    reading: 'おうさかのせき・こはん',
    region: '近江国・山城境',
    xPercent: 74,
    yPercent: 26,
    lore: '都と東国を結ぶ関所。行き交う人との儚いめぐり逢いや、雲に隠れる月の名残を思わせる要衝。',
    poemNumbers: [57],
  },
  {
    id: 'uji',
    name: '宇治・伏見の里',
    reading: 'うじ・ふしみのさと',
    region: '山城国・洛南',
    xPercent: 56,
    yPercent: 48,
    lore: '川霧が立ちこめる洛南の里。霜夜に独り寝する歌の情景に寄せて配した。',
    poemNumbers: [91],
  },
  {
    id: 'mikasa',
    name: '春日・三笠の山',
    reading: 'かすが・みかさのやま',
    region: '大和国・奈良',
    xPercent: 60,
    yPercent: 64,
    lore: '古都奈良の東に端正な稜線を描く名山。海を隔てた遠い唐土から、望郷の月影が重ねられた。',
    poemNumbers: [7],
  },
  {
    id: 'yoshino',
    name: 'み吉野の里',
    reading: 'みよしののさと',
    region: '大和国・吉野',
    xPercent: 62,
    yPercent: 83,
    lore: '山風が吹きおろす古の離宮の地。更けゆく秋の夜、冷え込む闇の奥から砧を打つ音が響く。',
    poemNumbers: [94],
  },
  {
    id: 'suminoe',
    name: '難波・住の江',
    reading: 'なにわ・すみのえ',
    region: '摂津国・海辺',
    xPercent: 29,
    yPercent: 60,
    lore: '西の海へ開けた古の港。月を仰いで千々に乱れる物思いや、一期一会の切実な願いが寄せられる。',
    poemNumbers: [23, 56],
  },
];
