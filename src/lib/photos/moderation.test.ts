import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAdminIdentity: vi.fn(),
  createSupabaseServerClient: vi.fn(),
  changeGuestPhotoDelivery: vi.fn(),
  destroyGuestPhoto: vi.fn(),
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/admin", () => ({
  getAdminIdentity: mocks.getAdminIdentity,
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: mocks.createSupabaseServerClient,
}));
vi.mock("@/lib/photos/cloudinary", () => ({
  changeGuestPhotoDelivery: mocks.changeGuestPhotoDelivery,
  destroyGuestPhoto: mocks.destroyGuestPhoto,
}));
vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath,
  revalidateTag: mocks.revalidateTag,
}));

import { moderatePhoto } from "./moderation";

const pendingPhoto = {
  id: "12345678-1234-1234-1234-123456789abc",
  cloudinary_public_id: "wedding/guest/12345678-1234-1234-1234-123456789abc",
  secure_url:
    "https://res.cloudinary.com/example/image/authenticated/photo.jpg",
  cloudinary_delivery_type: "authenticated",
  original_filename: "photo.jpg",
  width: 1600,
  height: 1200,
  format: "jpg",
  bytes: 1_000_000,
  caption: null,
  status: "PENDING",
  revision: 4,
  updated_at: "2026-12-01T12:00:00.000Z",
};

function mockModerationWrites() {
  const responses = [
    { data: pendingPhoto, error: null },
    { data: { id: pendingPhoto.id }, error: null },
    { data: { revision: 5, status: "APPROVED" }, error: null },
  ];
  const query = {
    select: vi.fn(() => query),
    update: vi.fn(() => query),
    eq: vi.fn(() => query),
    maybeSingle: vi.fn(async () => responses.shift()),
  };
  mocks.createSupabaseServerClient.mockResolvedValue({
    from: vi.fn(() => query),
  });
}

describe("photo moderation cache invalidation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAdminIdentity.mockResolvedValue({ id: "admin" });
    mocks.changeGuestPhotoDelivery.mockResolvedValue(
      "https://res.cloudinary.com/example/image/upload/photo.jpg",
    );
    mockModerationWrites();
  });

  it("invalidates the public gallery only after a committed approval", async () => {
    await expect(
      moderatePhoto(pendingPhoto.id, "approve", pendingPhoto.revision),
    ).resolves.toMatchObject({ ok: true, publicChanged: true });

    expect(mocks.revalidateTag).toHaveBeenCalledWith("wedding-gallery", {
      expire: 0,
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/");
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/gallery");
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/api/gallery/photos");
  });

  it("does not invalidate public gallery data when an operation fails", async () => {
    const responses = [
      { data: pendingPhoto, error: null },
      { data: { id: pendingPhoto.id }, error: null },
      { data: null, error: { message: "write failed" } },
    ];
    const query = {
      select: vi.fn(() => query),
      update: vi.fn(() => query),
      eq: vi.fn(() => query),
      maybeSingle: vi.fn(async () => responses.shift()),
    };
    mocks.createSupabaseServerClient.mockResolvedValue({
      from: vi.fn(() => query),
    });

    const result = await moderatePhoto(
      pendingPhoto.id,
      "approve",
      pendingPhoto.revision,
    );

    expect(result).toMatchObject({ ok: false });
    expect(mocks.revalidateTag).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalledWith("/gallery");
  });
});
