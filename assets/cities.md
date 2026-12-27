# Offline city catalog

The three packages distribute the same list and resolver. This snapshot covers 8,670 cities across 190 country or territory codes. The list is deliberately incomplete. It validates city identity, not a person's presence, street addresses, landmarks or live conditions. Resolution is local and requires no network access.

A row holds country or territory code, subdivision, IANA zone, subdivision display name and entries. An entry holds canonical name, stable ID, latitude, longitude and reviewed spellings. CN IDs use administrative division codes. GN IDs use GeoNames IDs. Coordinates are approximate reference points, never a person's location. Missing coordinates are null. Match one name or alias, checked against every supplied qualifier. Use CC/area/city for ambiguity. A timezone alone never breaks ties. The bundled reader verifies the SHA-256 of the LF-normalized JSON before use.

## Sources and modifications

- Mainland China uses 694 named cities across 31 provincial divisions from [Administrative-divisions-of-China](https://github.com/modood/Administrative-divisions-of-China) (WTFPL 2). Take [pca.json](https://cdn.jsdelivr.net/gh/modood/Administrative-divisions-of-China@master/dist/pca.json), [areas.json](https://cdn.jsdelivr.net/gh/modood/Administrative-divisions-of-China@master/dist/areas.json) and [cities.json](https://cdn.jsdelivr.net/gh/modood/Administrative-divisions-of-China@master/dist/cities.json) (save the last as prefectures.json). Count municipalities once. Use prefecture and county names ending in 市. Preserve 芒市 and strip the suffix from longer names. Match provincial code and exact Chinese name for optional transliteration and coordinates. Retain Asia/Shanghai as the civil time convention.
- International names, zones, subdivisions and coordinates derive from © [GeoNames](https://www.geonames.org/export/) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Use [cities15000.zip](https://download.geonames.org/export/dump/cities15000.zip), [CN.zip](https://download.geonames.org/export/dump/CN.zip) and [admin1CodesASCII.txt](https://download.geonames.org/export/dump/admin1CodesASCII.txt) (save as admin1.txt). Filter populated places, avoid historical and neighbourhood codes, round coordinates, select aliases and cross-check city status separately.
- Outside mainland China, the US and UK, match a single GeoNames entry by country, normalized name and proximity (under 22 km) to United Nations, Department of Economic and Social Affairs, Population Division (2025), [World Urbanization Prospects 2025](https://population.un.org/wup/downloads?tab=Cities) under [CC BY 3.0 IGO](https://creativecommons.org/licenses/by/3.0/igo/). Use F21 cities with 2025 population of at least 50,000 (UN-cities.xlsx) or F20 capitals classified as City (UN-capitals.xlsx). This is a statistical city definition. Urban agglomerations can merge distinct cities. Reviewed additions include Kyoto, Yokohama, Macao and Canberra.
- For the US, use [2025 Census Gazetteer places](https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2025_Gazetteer/2025_Gaz_place_national.zip) (us.zip, US Census Bureau). Match name, state and proximity for active incorporated cities, with Washington DC and San Francisco reviewed separately.
- For the UK use the [official list of cities](https://www.gov.uk/government/publications/list-of-cities/list-of-cities-html) (uk.html, contains public sector information licensed under the [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/)). Match the name and constituent country of administrative seats.

These are derived data. The sources do not endorse these packages. Some real cities or spellings will be unavailable. Missing matches require clarification when requested explicitly. Never guess a nearby city.

## Updating the snapshot

In the Zhuang-Yan source tree, run `python -X utf8 scripts/compile-cities.py INPUT_DIRECTORY assets/cities.json` with Python 3.10+ and the named files. Public download URLs can change in place. Verify input hashes for reproduction. For a refresh review the source changes, names, disambiguation, coordinates and zones, update the fingerprint in src/geography.ts, then synchronize both assets and the same resolver into Her (src) and Stella-Selfie (scripts). Run the catalog round-trip and packaged integration tests. There is no runtime compiler or download.

SHA-256 values for this snapshot

    CN.zip                 ed0312e3733f166d720236ce7d7e5aa4278fe973f87b66b2f2fa78b7f55dbd1e
    UN-capitals.xlsx       cf2f934b51412f12cb7c3ac58b211ceef4204b68460b4c691ca829c4caada3a5
    UN-cities.xlsx         3a96030d87aec6c1c50f658d5321067d6345e1ab936c5d2854524f972caa75c0
    admin1.txt             f8f097f17c62ce2d751a235be3cae5ca5d099c5794d8eab3afb0385f08f05813
    areas.json             fbe1575eecba4ffd4d50c3d2d6887bd873ceca6a203fb2d66698b5007826b6b6
    cities.json (output)   95b633d0b6df0a0e822742121eb3c93e064dc7bb83cb7cbfe50420e27948c434
    cities15000.zip        5f51364a6f016c6a957c30716a0bd2a358bd949e8f089b636e9e47fe7f1edcee
    pca.json               4422a0976fbae5d9feb3f8edafa3eb4964489f8f5162d6ec5034ab3ab3f67649
    prefectures.json       3f569aaa0bfbeba72f1597657511c64f54107baae71710fef7146f390a41af32
    uk.html                9efe7fd68e0192700a1ff67658ba65a22391351fb972f9dcf95fe76e8e5c4c58
    us.zip                 49644173a453469d9bd77fb7a493b027f87567e209edaf2078aac7543ac2ee29
