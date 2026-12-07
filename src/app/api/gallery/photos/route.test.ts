import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  decodeGalleryCursor: vi.fn(),
  getApprovedPhotos: vi.fn(),
}));

vi.mock("@/lib/photos/public", () => ({
  decodeGalleryCursor: mocks.decodeGalleryCursor,
  getApprovedPhotos: mocks.getApprovedPhotos,
}));

import { GET } from "./route";

describe("public gallery API", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns paged public data without allowing browser JSON caching", async () => {
    const page = { photos: [], nextCursor: null };
    mocks.decodeGalleryCursor.mockReturnValue(null);
    mocks.getApprovedPhotos.mockResolvedValue(page);

    const response = await GET(
      new Request("https://example.test/api/gallery/photos"),
    );

    expect(response.headers.get("cache-control")).toBe("no-store, max-age=0");
    expect(await response.json()).toEqual(page);
    expect(mocks.getApprovedPhotos).toHaveBeenCalledWith(24, null);
  });
});
