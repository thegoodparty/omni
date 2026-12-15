import { SEAT_R_OUT, SEAT_SIZE, type SeatHue } from './panelCharts'

// Darkest tint first. Each seat is outlined in its family's darkest tint so
// the light ones still read on white.
export const SEAT_FILL: Record<SeatHue, [string, string, string]> = {
  red: ['fill-brand-red-500', 'fill-brand-red-400', 'fill-brand-red-300'],
  blue: ['fill-brand-blue-600', 'fill-brand-blue-500', 'fill-brand-blue-300'],
  lavender: [
    'fill-brand-lavender-800',
    'fill-brand-lavender-700',
    'fill-brand-lavender-600',
  ],
}
export const SEAT_OUTLINE: Record<SeatHue, string> = {
  red: 'stroke-brand-red-500',
  blue: 'stroke-brand-blue-600',
  lavender: 'stroke-brand-lavender-800',
}

// The arc alone, tight to the seats so it reads large on a phone.
export const SEAT_FRAME = {
  width: 2 * (SEAT_R_OUT + SEAT_SIZE),
  top: SEAT_R_OUT + SEAT_SIZE,
}
