/**
 * Cohesive hue-shifted pixel-art color palettes for EIGHT V1.
 * Sunlight direction: top-left (warm sunlit highlights, cool teal/indigo shadows).
 */

export type RGB = readonly [number, number, number];

export function hexToRgb(hex: string): RGB {
  const v = parseInt(hex.replace('#', ''), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

export function packRgba(r: number, g: number, b: number, a = 255): number {
  return ((a & 255) << 24) | ((b & 255) << 16) | ((g & 255) << 8) | (r & 255);
}

export function hexToPacked(hex: string, a = 255): number {
  const [r, g, b] = hexToRgb(hex);
  return packRgba(r, g, b, a);
}

export function mixRgb(a: RGB, b: RGB, t: number): RGB {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];
}

export function blendThreeRgb(
  normal: RGB,
  desert: RGB,
  snow: RGB,
  wn: number,
  wd: number,
  ws: number
): RGB {
  return [
    Math.round(normal[0] * wn + desert[0] * wd + snow[0] * ws),
    Math.round(normal[1] * wn + desert[1] * wd + snow[1] * ws),
    Math.round(normal[2] * wn + desert[2] * wd + snow[2] * ws),
  ];
}

export const TERRAIN_PALETTE = {
  // Normal / Forest grass variations (vibrant sunlit meadow inspired by references)
  normal: {
    light: hexToRgb('#84dc62'),
    mid: hexToRgb('#67c74f'),
    rich: hexToRgb('#54b445'),
    dark: hexToRgb('#439d3d'),
    soil: hexToRgb('#9e724d'),
    soilDark: hexToRgb('#805737'),
    bank: hexToRgb('#c8aa74'),
    dryGrass: hexToRgb('#a8c456'),
    bladeDark: hexToRgb('#2d7534'),
    bladeLight: hexToRgb('#a6ec7a'),
    cliffLeft: hexToRgb('#8d5b3e'),
    cliffLeftDark: hexToRgb('#73462d'),
    cliffRight: hexToRgb('#653d29'),
    cliffRightDark: hexToRgb('#4d2c1c'),
    cliffLip: hexToRgb('#3d8b37'),
    cliffOutline: hexToRgb('#2c1911'),
  },
  // Desert terrain variations
  desert: {
    light: hexToRgb('#f5e0a2'),
    mid: hexToRgb('#e8c97d'),
    rich: hexToRgb('#d7b261'),
    dark: hexToRgb('#be9548'),
    soil: hexToRgb('#a77d42'),
    soilDark: hexToRgb('#8b6434'),
    bank: hexToRgb('#b9904c'),
    ripple: hexToRgb('#faebb8'),
    pebble: hexToRgb('#8f6f47'),
    cliffLeft: hexToRgb('#c69653'),
    cliffLeftDark: hexToRgb('#aa7b3f'),
    cliffRight: hexToRgb('#946834'),
    cliffRightDark: hexToRgb('#744e25'),
    cliffLip: hexToRgb('#cca155'),
    cliffOutline: hexToRgb('#462d16'),
  },
  // Snow terrain variations
  snow: {
    light: hexToRgb('#f5fafe'),
    mid: hexToRgb('#e5f0f9'),
    rich: hexToRgb('#d0e2f2'),
    dark: hexToRgb('#b2cce4'),
    rock: hexToRgb('#828ea1'),
    rockDark: hexToRgb('#636f82'),
    bank: hexToRgb('#98b4cf'),
    sparkle: hexToRgb('#ffffff'),
    shadowLine: hexToRgb('#97b5d1'),
    cliffLeft: hexToRgb('#7e8da3'),
    cliffLeftDark: hexToRgb('#647287'),
    cliffRight: hexToRgb('#546175'),
    cliffRightDark: hexToRgb('#3e4959'),
    cliffLip: hexToRgb('#bfd6ea'),
    cliffOutline: hexToRgb('#273140'),
  },
} as const;

export const WATER_PALETTE = {
  normal: {
    shallow: hexToRgb('#5ccbe6'),
    medium: hexToRgb('#359ed0'),
    deep: hexToRgb('#1f6fa8'),
    caustic: hexToRgb('#9be7f7'),
    causticDeep: hexToRgb('#2d89bf'),
    foam: hexToRgb('#d8f6fc'),
  },
  desert: {
    shallow: hexToRgb('#61dbc9'),
    medium: hexToRgb('#33b0a6'),
    deep: hexToRgb('#1d7b7e'),
    caustic: hexToRgb('#a6f2e5'),
    causticDeep: hexToRgb('#299691'),
    foam: hexToRgb('#e3f9f2'),
  },
  snow: {
    shallow: hexToRgb('#8bc7e3'),
    medium: hexToRgb('#528db8'),
    deep: hexToRgb('#2e5c87'),
    caustic: hexToRgb('#c8e8f7'),
    causticDeep: hexToRgb('#437aa6'),
    foam: hexToRgb('#eef7fc'),
  },
} as const;

export interface TreePalette {
  outline: string;
  barkOutline: string;
  barkDark: string;
  barkMid: string;
  barkLight: string;
  leafDeep: string;
  leafDark: string;
  leafMid: string;
  leafLight: string;
  leafHighlight: string;
  hasLeaves: boolean;
  sparseLeaves: boolean;
  hasSnowCap: boolean;
  hasFrostSpecks: boolean;
}

export const TREE_PALETTES: Record<string, TreePalette> = {
  normal_green: {
    outline: '#163329',
    barkOutline: '#2a170f',
    barkDark: '#522f1d',
    barkMid: '#7d4c30',
    barkLight: '#a66d46',
    leafDeep: '#215438',
    leafDark: '#2f7a44',
    leafMid: '#4eb04c',
    leafLight: '#7cd858',
    leafHighlight: '#b0f077',
    hasLeaves: true,
    sparseLeaves: false,
    hasSnowCap: false,
    hasFrostSpecks: false,
  },
  normal_deep: {
    outline: '#122926',
    barkOutline: '#26150e',
    barkDark: '#4a2a1a',
    barkMid: '#6e4229',
    barkLight: '#945f3c',
    leafDeep: '#1a4238',
    leafDark: '#256147',
    leafMid: '#398c50',
    leafLight: '#5eb85b',
    leafHighlight: '#8edf72',
    hasLeaves: true,
    sparseLeaves: false,
    hasSnowCap: false,
    hasFrostSpecks: false,
  },
  oak: {
    outline: '#132b1c',
    barkOutline: '#24140d',
    barkDark: '#422618',
    barkMid: '#633c26',
    barkLight: '#875739',
    leafDeep: '#1a4528',
    leafDark: '#266634',
    leafMid: '#3b8f3f',
    leafLight: '#63bf50',
    leafHighlight: '#96e36b',
    hasLeaves: true,
    sparseLeaves: false,
    hasSnowCap: false,
    hasFrostSpecks: false,
  },
  birch: {
    outline: '#21331a',
    barkOutline: '#2b2e36',
    barkDark: '#888e99',
    barkMid: '#cfd4dc',
    barkLight: '#f2f5f7',
    leafDeep: '#375e20',
    leafDark: '#528c2c',
    leafMid: '#79bd3c',
    leafLight: '#afe055',
    leafHighlight: '#dcf582',
    hasLeaves: true,
    sparseLeaves: false,
    hasSnowCap: false,
    hasFrostSpecks: false,
  },
  pine: {
    outline: '#0d2421',
    barkOutline: '#21120c',
    barkDark: '#402216',
    barkMid: '#613824',
    barkLight: '#824f34',
    leafDeep: '#112e2a',
    leafDark: '#19473c',
    leafMid: '#24694f',
    leafLight: '#3a8f64',
    leafHighlight: '#5eb87e',
    hasLeaves: true,
    sparseLeaves: false,
    hasSnowCap: false,
    hasFrostSpecks: false,
  },
  pine_snow: {
    outline: '#142936',
    barkOutline: '#211411',
    barkDark: '#40261e',
    barkMid: '#5e3b2e',
    barkLight: '#7d5242',
    leafDeep: '#123036',
    leafDark: '#1b4b4c',
    leafMid: '#286d63',
    leafLight: '#42917f',
    leafHighlight: '#6bb89e',
    hasLeaves: true,
    sparseLeaves: false,
    hasSnowCap: true,
    hasFrostSpecks: false,
  },
  autumn_orange: {
    outline: '#361614',
    barkOutline: '#291711',
    barkDark: '#502e1f',
    barkMid: '#784932',
    barkLight: '#9e6848',
    leafDeep: '#6c251d',
    leafDark: '#9e3a21',
    leafMid: '#d26227',
    leafLight: '#ee9235',
    leafHighlight: '#f9c75e',
    hasLeaves: true,
    sparseLeaves: false,
    hasSnowCap: false,
    hasFrostSpecks: false,
  },
  autumn_yellow: {
    outline: '#362312',
    barkOutline: '#291911',
    barkDark: '#543522',
    barkMid: '#7e5436',
    barkLight: '#a6754e',
    leafDeep: '#694b19',
    leafDark: '#997520',
    leafMid: '#cba72d',
    leafLight: '#ebd047',
    leafHighlight: '#f9ec82',
    hasLeaves: true,
    sparseLeaves: false,
    hasSnowCap: false,
    hasFrostSpecks: false,
  },
  desert_dry: {
    outline: '#382518',
    barkOutline: '#382518',
    barkDark: '#6b4d35',
    barkMid: '#967150',
    barkLight: '#bd9772',
    leafDeep: '#5b5e36',
    leafDark: '#727844',
    leafMid: '#8e9656',
    leafLight: '#abb36c',
    leafHighlight: '#c6cc84',
    hasLeaves: false,
    sparseLeaves: false,
    hasSnowCap: false,
    hasFrostSpecks: false,
  },
  desert_sparse: {
    outline: '#2b2d1d',
    barkOutline: '#382518',
    barkDark: '#694a33',
    barkMid: '#916c4c',
    barkLight: '#b8916b',
    leafDeep: '#484f2c',
    leafDark: '#65703b',
    leafMid: '#88944f',
    leafLight: '#adb869',
    leafHighlight: '#cdd688',
    hasLeaves: true,
    sparseLeaves: true,
    hasSnowCap: false,
    hasFrostSpecks: false,
  },
  snow_frosted: {
    outline: '#1e3345',
    barkOutline: '#221c1d',
    barkDark: '#473a36',
    barkMid: '#68564f',
    barkLight: '#8c776e',
    leafDeep: '#1f444a',
    leafDark: '#2f6266',
    leafMid: '#468282',
    leafLight: '#6ca3a0',
    leafHighlight: '#9bc4c0',
    hasLeaves: true,
    sparseLeaves: false,
    hasSnowCap: true,
    hasFrostSpecks: false,
  },
  winter_bare: {
    outline: '#202633',
    barkOutline: '#202633',
    barkDark: '#403c42',
    barkMid: '#615b61',
    barkLight: '#857e85',
    leafDeep: '#8aa7c2',
    leafDark: '#adc6de',
    leafMid: '#d1e3f2',
    leafLight: '#e8f3fb',
    leafHighlight: '#f7fbff',
    hasLeaves: false,
    sparseLeaves: false,
    hasSnowCap: false,
    hasFrostSpecks: true,
  },
};

export const SNOW_CAP_COLORS = {
  outline: '#2d455e',
  shadow: '#9ab7d4',
  mid: '#cfe2f2',
  light: '#eaf4fc',
  highlight: '#ffffff',
} as const;
