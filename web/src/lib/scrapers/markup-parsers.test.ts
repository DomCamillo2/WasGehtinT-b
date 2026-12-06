import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const pages = new Map<string, string>();

vi.mock("@/lib/scrapers/source-fetch", () => {
  class ExternalSourceFetchError extends Error {}
  return {
    ExternalSourceFetchError,
    fetchSourceText: vi.fn(async (_source: string, url: string) => {
      const html = pages.get(url);
      if (html === undefined) throw new ExternalSourceFetchError(`no fixture for ${url}`);
      return html;
    }),
  };
});

import { fetchSchlachthausEvents } from "@/lib/scrapers/schlachthaus";
import { fetchSudhausEvents } from "@/lib/scrapers/generic-calendar";
import { fetchPartykelEvents } from "@/lib/scrapers/partykel";
import { PARTYKEL_URL, SCHLACHTHAUS_URL, SUDHAUS_URL } from "@/lib/scrapers/shared";

describe("venue markup parsers", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-06T08:00:00Z"));
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    pages.clear();
  });

  it("parses Schlachthaus <article class=event> program incl. after-midnight start", async () => {
    pages.set(
      SCHLACHTHAUS_URL,
      `<div class="schedule">
        <article class="event"><div class="date"><span class="day">FR</span>
        <span class="date-num">11.12.</span></div><div class="event-main"><h3>EMMA.zone</h3></div><div class="hour">21:00</div></article>
        <article class="event multi-date"><div class="date"><span class="date-num">31.12.<span class="date-range-next">/ 1.1.</span></span></div>
        <div class="event-main"><h3>SILVESTERSAUSE</h3></div><div class="hour">00.30</div></article>
      </div>`,
    );
    const events = await fetchSchlachthausEvents();
    expect(events.map((e) => [e.title, e.starts_at])).toEqual([
      ["EMMA.zone", "2026-12-11T20:00:00.000Z"],
      ["SILVESTERSAUSE", "2026-12-31T23:30:00.000Z"],
    ]);
  });

  it("parses Sudhaus list items via structured selectors", async () => {
    pages.set(
      SUDHAUS_URL,
      `<section class="event__item"><h3 class="event__list__headline"><span class="event__info">10.12.2026</span>
        <a class="event__link" href="/programm/details/cobario-3.html"><span class="text">Cobario</span></a></h3></section>`,
    );
    const [event] = await fetchSudhausEvents();
    expect(event.title).toBe("Cobario");
    expect(event.starts_at).toBe("2026-12-10T18:00:00.000Z");
    expect(event.external_link).toBe("https://www.sudhaus-tuebingen.de/programm/details/cobario-3.html");
  });

  it("parses Partykel relative event links in the Tübingen region box", async () => {
    pages.set(
      PARTYKEL_URL,
      `<div class="region">...T&uuml;bingen</div><div class="boxpadding"><div class="list02"><p>
        <a href="locations/view/id/280">Freies Radio W&uuml;ste Welle</a>&raquo;<br/>
        <a href="events/view/id/203319/date/1796511600"><strong>Digitaler Schnitt</strong></a></p></div></div>
       <div class="region">...Region</div><div class="boxpadding"><p>
        <a href="locations/view/id/1">Kino Metzingen</a><a href="events/view/id/9/date/1796511600">Film</a></p></div>`,
    );
    const events = await fetchPartykelEvents();
    expect(events.map((e) => e.title)).toEqual(["Digitaler Schnitt"]);
    expect(events[0].external_link).toBe("https://www.partykel.info/events/view/id/203319/date/1796511600");
  });
});
