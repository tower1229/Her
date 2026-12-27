// Shared offline city contract. Source and update procedure in assets/cities.md.
import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { createHash } from "node:crypto";

export interface CityQuery {
  city: string;
  country?: string;
  area?: string;
  timezone?: string;
  id?: string;
}

export interface City {
  readonly id: string;
  readonly city: string;
  readonly country_code: string;
  readonly area: string;
  readonly timezone: string;
  readonly latitude?: number;
  readonly longitude?: number;
  readonly label: string;
  readonly selector: string;
}

type CityRow = [string, string, number | null, number | null, string[]];
type Region = [string, string, string, string, CityRow[]];
const fingerprint = "95b633d0b6df0a0e822742121eb3c93e064dc7bb83cb7cbfe50420e27948c434";
const names = ["zh", "en"].map(language => new Intl.DisplayNames([language], { type: "region" }));

function key(text: string): string {
  return text.trim().normalize("NFKC").toLowerCase().replace(/^(\p{Script=Han}{2,})市$/u, "$1");
}

class CityCatalogError extends Error {
  readonly code = "CITY_CATALOG_UNAVAILABLE";

  constructor() {
    super("City catalog missing or invalid. Reinstall the complete package.");
  }
}

function readCatalog(): Region[] {
  // Compiled plugins and skills live one level deeper than their source tests.
  const base = dirname(__dirname);
  const root = basename(base) === "dist" ? dirname(base) : base;
  let file: string;
  try {
    file = readFileSync(join(root, "assets", "cities.json"), "utf8").replace(/\r\n/g, "\n");
  } catch {
    throw new CityCatalogError();
  }
  if (createHash("sha256").update(file).digest("hex") !== fingerprint) throw new CityCatalogError();
  return JSON.parse(file) as Region[];
}

function loadIndex() {
  const cities: City[] = [];
  const byName = new Map<string, City[]>();
  for (const [country, area, timezone, state, entries] of readCatalog()) {
    for (const [city, id, latitude, longitude, aliases] of entries) {
      const display = state && state !== city && state !== city + "市" ? [city, state, country] : [city, country];
      const location: City = Object.freeze({
        city, id, country_code: country, area, timezone, label: display.join(", "),
        selector: [country, area, city].join("/"),
        ...(latitude !== null && longitude !== null ? { latitude, longitude } : {}),
      });
      cities.push(location);
      for (const alias of new Set([city, ...aliases].map(key))) {
        const matches = byName.get(alias);
        if (matches) matches.push(location);
        else byName.set(alias, [location]);
      }
    }
  }
  return { cities: Object.freeze(cities), byName };
}

let index: ReturnType<typeof loadIndex> | undefined;

export function catalogCities(): readonly City[] {
  return (index ??= loadIndex()).cities;
}

// Never accept coordinates, an assertion of verification or a partial name.
// A region or a stable identifier can disambiguate. A timezone alone cannot.
export function resolveCity(query: CityQuery): City | undefined {
  const { city, area, country, timezone, id } = query;
  for (const value of [city, area, country, timezone, id]) {
    if (value !== undefined && (typeof value !== "string" || !value.trim() ||
        value.length > 160 || /[\p{Cc}\p{Cf}]/u.test(value))) return;
  }
  if (!city) return;
  const match = /^(?:([a-z]{2})\/(?:([^/]+)\/)?)?([^/]+)$/i.exec(city.trim());
  if (!match?.[3]) return;
  const candidates = (index ??= loadIndex()).byName.get(key(match[3])) ?? [];
  const found = candidates.filter(candidate => {
    const cc = candidate.country_code;
    if (match[1] && match[1].toUpperCase() !== cc) return false;
    if (country && country.trim().toUpperCase() !== cc &&
        !names.some(locale => locale.of(cc)?.toLowerCase() === country.trim().toLowerCase())) return false;
    if (id && id !== candidate.id) return false;
    return [match[2], area].every(part => !part || part.trim().toUpperCase() === candidate.area.toUpperCase());
  });
  const only = found[0];
  if (found.length !== 1 || !only || (timezone && only.timezone !== timezone)) return;
  return only;
}

export interface HomeCity {
  home_city?: string;
  home_city_id?: string;
  home_area?: string;
  home_country?: string;
  home_timezone?: string;
}

export function resolveHome(home: HomeCity): City | undefined {
  if (!home.home_city) return;
  return resolveCity({
    city: home.home_city, country: home.home_country, area: home.home_area,
    timezone: home.home_timezone, id: home.home_city_id,
  });
}

// Match a known, rejected name in a visual cue. Latin names such as Ho
// must not match inside "photo". Han names can abut other Han characters.
export function repeatsCity(value: string, city: string): boolean {
  const name = city.split("/").at(-1)?.trim().normalize("NFKC").toLowerCase();
  if (!name) return false;
  const text = value.normalize("NFKC").toLowerCase();
  const latin = /\p{Script=Latin}/u;
  for (let i = text.indexOf(name); i !== -1; i = text.indexOf(name, i + 1)) {
    if (latin.test(name.charAt(0)) && latin.test(text.charAt(i - 1))) continue;
    if (latin.test(name.charAt(name.length - 1)) && latin.test(text.charAt(i + name.length))) continue;
    return true;
  }
  return false;
}
