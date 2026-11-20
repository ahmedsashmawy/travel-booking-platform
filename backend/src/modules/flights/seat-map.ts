/**
 * FLT-28 (bonus): the cabin map is derived from capacity; only assignments are
 * stored in `seats`. `I` is skipped (it reads as 1), and a row is valid when it
 * is within the last row the capacity reaches.
 */

export const SEAT_LETTERS = 'ABCDEFGHJK';
export const SEATS_PER_ROW = SEAT_LETTERS.length;

const SEAT_PATTERN = /^([1-9]\d*)([A-HJK])$/;

export function generateSeatNumbers(capacity: number): string[] {
  if (!Number.isInteger(capacity) || capacity < 1) return [];

  return Array.from({ length: capacity }, (_unused, index) => {
    const row = Math.floor(index / SEATS_PER_ROW) + 1;
    return `${row}${SEAT_LETTERS[index % SEATS_PER_ROW]}`;
  });
}

/** Caller normalises case; this only accepts a generated row/letter pair. */
export function isSeatWithinCapacity(seatNo: string, capacity: number): boolean {
  const match = SEAT_PATTERN.exec(seatNo);
  if (!match) return false;

  const row = Number(match[1]);
  const lastRow = Math.ceil(capacity / SEATS_PER_ROW);
  return row >= 1 && row <= lastRow && SEAT_LETTERS.includes(match[2]);
}
