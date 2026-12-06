import { describe, expect, it } from "vitest";
import { parseHighlightLine, parseTuebingenHighlightsHtml } from "@/lib/scrapers/tuebingen-highlights";

describe("parseHighlightLine", () => {
  it.each([
    ["27.05.2027   Stocherkahnrennen", [27, 5, 2027], [27, 5, 2027], "Stocherkahnrennen"],
    ["01.–06.12.2026   chocolART", [1, 12, 2026], [6, 12, 2026], "chocolART"],
    ["13./14.03.2027  Frühlings- und Antiquitätenmarkt", [13, 3, 2027], [14, 3, 2027], "Frühlings- und Antiquitätenmarkt"],
    ["30.04.–01.05.2027  Zirkus Zambaioni", [30, 4, 2027], [1, 5, 2027], "Zirkus Zambaioni"],
    ["09./ 10.11. 2027   Martinimarkt", [9, 11, 2027], [10, 11, 2027], "Martinimarkt"],
    ["05.06.2027   100 Jahre Stadtverkehr Tübingen", [5, 6, 2027], [5, 6, 2027], "100 Jahre Stadtverkehr Tübingen"],
  ])("%s", (line, start, end, rest) => {
    const parsed = parseHighlightLine(line);
    expect(parsed).not.toBeNull();
    expect([parsed!.start.day, parsed!.start.month, parsed!.start.year]).toEqual(start);
    expect([parsed!.end.day, parsed!.end.month, parsed!.end.year]).toEqual(end);
    expect(parsed!.rest).toBe(rest);
  });

  it("skips ongoing exhibitions", () => {
    expect(parseHighlightLine("noch bis 14.02.2027  Ronnie Wood. Neues Kunstmuseum")).toBeNull();
  });
});

describe("parseTuebingenHighlightsHtml", () => {
  const html = `<main><p>
    <strong>01.–06.12.2026</strong> chocolART<br>
    <strong>20.12.2026–14.03.2027</strong> Modellbahn-Sonderschau . Boxenstop<br>
    <strong>30.04.–02.05.2027</strong> Reitturnier . Bühl<br>
    <strong>27.05.2027</strong>&nbsp;&nbsp;<a href="https://www.tuebingen-info.de/veranstaltungen/tuebinger-stocherkahnrennen-be17d361c0">Stocherkahnrennen</a><br>
    <strong>24.04.2027</strong> Tübinger Flohmarkt<br>
    <strong>10.–12.12.2027</strong> Tübinger Weihnachtsmarkt<br>
  </p></main>`;

  it("lists upcoming big events with explicit years, skipping past and season-long entries", () => {
    const events = parseTuebingenHighlightsHtml(html, Date.parse("2026-12-06T08:00:00Z"));
    expect(events.map((e) => e.title)).toEqual([
      "chocolART",
      "Tübinger Flohmarkt",
      "Reitturnier",
      "Stocherkahnrennen",
      "Tübinger Weihnachtsmarkt",
    ]);
    const race = events.find((e) => e.title === "Stocherkahnrennen")!;
    expect(race.starts_at).toBe("2027-05-27T08:00:00.000Z");
    expect(race.external_link).toContain("tuebinger-stocherkahnrennen");
    expect(events.find((e) => e.title === "Reitturnier")!.location_name).toBe("Bühl");
    expect(events.find((e) => e.title === "Tübinger Flohmarkt")!.category_slug).toBe("flea-market");
  });
});
