// Builds src/data/cities.json from GeoNames (via the all-the-cities package, CC BY 4.0):
// towns of 5,000+ people as [name, countryCode, lat, lon]. Run: node scripts/build-cities.mjs
// Districts of a city (GeoNames' PPLX, "section of populated place": Noe Valley, Harburg, Tetuán de las Victorias) are
// left out, so a photo taken in one is named after the city: San Francisco, Hamburg, Sydney.
// ponytail: GeoNames files some districts as plain towns (Chamartín in Madrid, Glendale in Queens), and those still win
// when nearest. Carrying each town's population and letting a much larger city close by take the name is the upgrade.
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
const cities = createRequire(import.meta.url)('all-the-cities');
const r = (n) => Math.round(n * 1000) / 1000;
const out = cities
  .filter((c) => c.population >= 5000 && c.featureCode !== 'PPLX')
  .map((c) => [c.name, c.country, r(c.loc.coordinates[1]), r(c.loc.coordinates[0])]);
writeFileSync(new URL('../src/data/cities.json', import.meta.url), JSON.stringify(out));
console.log(out.length, 'cities');
