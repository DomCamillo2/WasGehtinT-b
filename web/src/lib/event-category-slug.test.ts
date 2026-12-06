import { describe, expect, it } from "vitest";
import { normalizeCategorySlug } from "@/lib/event-category-slug";

describe("normalizeCategorySlug", () => {
  it("keeps allowed slugs and null", () => {
    expect(normalizeCategorySlug("flea-market")).toEqual({ slug: "flea-market", unknown: null });
    expect(normalizeCategorySlug(null)).toEqual({ slug: null, unknown: null });
    expect(normalizeCategorySlug("  ")).toEqual({ slug: null, unknown: null });
  });
  it("maps known aliases and reports the unknown slug", () => {
    expect(normalizeCategorySlug("culture")).toEqual({ slug: "other", unknown: "culture" });
    expect(normalizeCategorySlug("Music")).toEqual({ slug: "concert", unknown: "music" });
  });
  it("falls back to other for anything else", () => {
    expect(normalizeCategorySlug("quidditch")).toEqual({ slug: "other", unknown: "quidditch" });
  });

  it("refines generic scraper slugs from the text", () => {
    expect(normalizeCategorySlug("culture", "Wishbone Ash Live Konzert").slug).toBe("concert");
    expect(normalizeCategorySlug("culture", "Zirkus Zambaioni").slug).toBe("theater");
    expect(normalizeCategorySlug("culture", "Spitzberglauf").slug).toBe("other");
    expect(normalizeCategorySlug("culture", "1. Mai-Kundgebung DGB").slug).toBe("politics");
  });
  it("fixes party slugs on non-party shows but keeps real parties", () => {
    expect(normalizeCategorySlug("party", "Kindertheater Hollas Haus").slug).toBe("family");
    expect(normalizeCategorySlug("party", "Jazzclub Jam Session").slug).toBe("concert");
    expect(normalizeCategorySlug("party", "HOUSE MUZIK ALL NIGHT LONG DJ").slug).toBe("party");
    expect(normalizeCategorySlug("party", "Die Soli-Tanznacht").slug).toBe("party");
  });
});
