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
});
