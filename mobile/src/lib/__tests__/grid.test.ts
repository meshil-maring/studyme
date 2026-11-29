import { gridColumns } from '@/lib/grid';

it('shows more tiles in a row on bigger screens', () => {
  expect([320, 599, 600, 999, 1000, 1920].map(gridColumns)).toEqual([2, 2, 3, 3, 4, 4]);
});
