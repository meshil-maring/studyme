// Tabler icons (https://tabler.io/icons, MIT licence: assets/fonts/tabler-LICENSE.txt) at the
// 1.5 line width, drawn from a small font cut from @tabler/icons-webfont 3.61.0's
// tabler-icons-300-outline fonts, so they need no native code and work on an EAS update. To add
// an icon: take its codepoint from tabler-icons-300-outline.css (.ti-NAME:before), add it here
// and cut the font again from the woff2 file holding it (drop GSUB/GPOS/GDEF, then subset).
import createIconSet from '@expo/vector-icons/createIconSet';
import type { ComponentProps } from 'react';

const glyphMap = {
  'arrow-left': 59929,
  pencil: 60164,
  typography: 60357,
  'hand-stop': 60462,
  'circle-plus': 60009,
  'arrow-back-up': 60279,
  'arrow-forward-up': 60280,
  'dots-vertical': 60052,
  'chevron-left': 60000,
  'chevron-right': 60001,
  'file-minus': 60062,
  'file-plus': 60064,
  photo: 60170,
  'file-type-pdf': 64272,
  microphone: 60144,
  music: 60156,
  paperclip: 60162,
  'align-justified': 59912,
  'grid-4x4': 64677,
  'grid-dots': 60090,
  square: 60204,
  'zoom-in': 60246,
  'zoom-out': 60247,
  maximize: 60138,
  minimize: 60145,
  tags: 61318,
  'hand-off': 60693,
  trash: 60225,
  'vector-spline': 62821,
  lasso: 61356,
  copy: 60026,
  x: 60245,
  'color-picker': 60390,
  plus: 60171,
  'bucket-droplet': 62826,
  'border-radius': 60284,
  star: 60206,
  'droplet-off': 61059,
  'arrows-move': 61999,
  sparkles: 63191,
  'arrows-horizontal': 60249,
  check: 59998,
} as const;

export const Tabler = createIconSet(glyphMap, 'tabler', require('../../../assets/fonts/tabler.ttf'));

export type TablerName = ComponentProps<typeof Tabler>['name'];
