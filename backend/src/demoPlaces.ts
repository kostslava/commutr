// Fixed demo places, shared by the seed and the planner's warmed place list, so both
// use the same coordinates and neither needs the network.
//
// Builders Club, 165 King St W, Kitchener, ON N2G 1A7: user 1's saved home. Coordinates
// from a one-time Nominatim search by street address on 2026-11-07 (result: "165, King
// Street West, Kitchener"), rounded to 6 decimals.

export const BUILDERS_CLUB = {
  name: 'Builders Club',
  address: '165 King St W, Kitchener, ON N2G 1A7',
  town: 'Kitchener',
  lat: 43.450696,
  lng: -80.492268,
} as const;

/**
 * The six suggested destinations, each at a public entrance (or, for the park, a path
 * inside it) taken from OpenStreetMap on 2026-12-26 and checked to be within a few
 * metres of a walkable way. The app's suggestion list uses the same names and points.
 */
export const SUGGESTED_PLACES: readonly { name: string; lat: number; lng: number; town: string; aliases: readonly string[] }[] = [
  { name: 'Kitchener City Hall', lat: 43.451587, lng: -80.492336, town: 'Kitchener', aliases: [] },
  { name: 'Victoria Park, Kitchener', lat: 43.446275, lng: -80.498298, town: 'Kitchener', aliases: ['Victoria Park'] },
  { name: 'Kitchener Market', lat: 43.447842, lng: -80.483705, town: 'Kitchener', aliases: ['the market'] },
  { name: 'Waterloo Public Library', lat: 43.466136, lng: -80.524473, town: 'Waterloo', aliases: [] },
  { name: 'University of Waterloo', lat: 43.469936, lng: -80.542391, town: 'Waterloo', aliases: ['UW', 'UWaterloo'] },
  { name: 'Kitchener GO station', lat: 43.455565, lng: -80.493091, town: 'Kitchener', aliases: ['Kitchener GO', 'Kitchener train station', 'Kitchener station'] },
];
