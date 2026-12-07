import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  config: vi.fn(),
  apiSignRequest: vi.fn().mockReturnValue("signed"),
  resource: vi.fn(),
}));

vi.mock("@/env", () => ({
  env: {
    NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME: "wedding-cloud",
    CLOUDINARY_API_KEY: "api-key",
    CLOUDINARY_API_SECRET: "api-secret",
    CLOUDINARY_GUEST_PHOTO_FOLDER: "wedding/guest",
  },
}));

vi.mock("cloudinary", () => ({
  v2: {
    config: mocks.config,
    api: { resource: mocks.resource },
    utils: { api_sign_request: mocks.apiSignRequest },
  },
}));

import { signGuestPhotoUpload, verifyGuestPhoto } from "./cloudinary";

describe("guest photo Cloudinary authorization", () => {
  beforeEach(() => vi.clearAllMocks());

  it("signs authenticated delivery as an upload parameter", () => {
    const authorization = signGuestPhotoUpload(
      "wedding/guest/00000000-0000-4000-8000-000000000001",
    );

    expect(mocks.apiSignRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        allowed_formats: "jpg,png,webp",
        overwrite: false,
        type: "authenticated",
      }),
      "api-secret",
    );
    expect(authorization).toMatchObject({
      cloudName: "wedding-cloud",
      apiKey: "api-key",
      type: "authenticated",
      signature: "signed",
    });
  });

  it("rejects an asset outside the configured folder before signing", () => {
    expect(() =>
      signGuestPhotoUpload(
        "wedding/guest/../00000000-0000-4000-8000-000000000001",
      ),
    ).toThrow("Invalid guest-photo asset ID.");
    expect(mocks.apiSignRequest).not.toHaveBeenCalled();
  });

  it("checks provider-detected format, byte size, and dimensions", async () => {
    mocks.resource.mockResolvedValueOnce({
      secure_url:
        "https://res.cloudinary.com/wedding-cloud/image/authenticated/photo.jpg",
      format: "jpg",
      bytes: 5_000_000,
      width: 6000,
      height: 4000,
      pages: 1,
    });

    await expect(
      verifyGuestPhoto("wedding/guest/00000000-0000-4000-8000-000000000001"),
    ).resolves.toMatchObject({ width: 6000, height: 4000, bytes: 5_000_000 });

    mocks.resource.mockResolvedValueOnce({
      secure_url:
        "https://res.cloudinary.com/wedding-cloud/image/authenticated/large.jpg",
      format: "jpg",
      bytes: 10_000_001,
      width: 9000,
      height: 4000,
      pages: 1,
    });
    await expect(
      verifyGuestPhoto("wedding/guest/00000000-0000-4000-8000-000000000002"),
    ).rejects.toThrow("Cloudinary returned an unsupported photograph.");
  });
});
