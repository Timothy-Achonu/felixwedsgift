import "server-only";

import { revalidatePath, revalidateTag } from "next/cache";

import { getAdminIdentity } from "@/lib/auth/admin";
import {
  changeGuestPhotoDelivery,
  destroyGuestPhoto,
} from "@/lib/photos/cloudinary";
import type { AdminPhoto } from "@/lib/photos/constants";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { weddingGalleryTag } from "@/lib/wedding/cache";

export function invalidateAdminPhotoPages() {
  revalidatePath("/admin");
  revalidatePath("/admin/photos");
}

export function invalidatePhotoPages() {
  revalidateTag(weddingGalleryTag, { expire: 0 });
  revalidatePath("/");
  revalidatePath("/gallery");
  revalidatePath("/api/gallery/photos");
  invalidateAdminPhotoPages();
}

export async function moderatePhoto(
  id: string,
  action: "approve" | "reject",
  expectedRevision: number,
  options: { invalidate?: boolean } = {},
) {
  if (!(await getAdminIdentity()))
    return {
      ok: false as const,
      status: 403,
      error: "Admin authorization required.",
    };
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase
    .from("photos")
    .select("*")
    .eq("id", id)
    .maybeSingle<AdminPhoto>();
  if (!data)
    return { ok: false as const, status: 404, error: "Photograph not found." };
  if (data.revision !== expectedRevision)
    return {
      ok: false as const,
      status: 409,
      error: "This photograph changed. Reload and try again.",
    };
  const claimedRevision = data.revision + 1;
  const { data: claim } = await supabase
    .from("photos")
    .update({ revision: claimedRevision, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("revision", expectedRevision)
    .select("id")
    .maybeSingle();
  if (!claim)
    return {
      ok: false as const,
      status: 409,
      error: "This photograph changed. Reload and try again.",
    };
  const releaseClaim = () =>
    supabase
      .from("photos")
      .update({ revision: data.revision, updated_at: data.updated_at })
      .eq("id", id)
      .eq("revision", claimedRevision);
  const targetStatus = action === "approve" ? "APPROVED" : "REJECTED";
  const targetType = action === "approve" ? "upload" : "authenticated";
  let secureUrl = data.secure_url;
  try {
    if (data.cloudinary_delivery_type !== targetType) {
      secureUrl = await changeGuestPhotoDelivery(
        data.cloudinary_public_id,
        data.cloudinary_delivery_type,
        targetType,
      );
    }
  } catch (error) {
    await releaseClaim();
    throw error;
  }
  const now = new Date().toISOString();
  const { data: updated, error } = await supabase
    .from("photos")
    .update({
      secure_url: secureUrl,
      cloudinary_delivery_type: targetType,
      status: targetStatus,
      approved_at: action === "approve" ? now : null,
      updated_at: now,
      revision: claimedRevision,
    })
    .eq("id", id)
    .eq("revision", claimedRevision)
    .select("revision, status")
    .maybeSingle();
  if (error || !updated) {
    try {
      if (data.cloudinary_delivery_type !== targetType)
        await changeGuestPhotoDelivery(
          data.cloudinary_public_id,
          targetType,
          data.cloudinary_delivery_type,
        );
    } catch (rollbackError) {
      console.error("Photo moderation rollback failed", rollbackError);
    }
    await releaseClaim();
    return {
      ok: false as const,
      status: 409,
      error: "The photograph could not be updated.",
    };
  }
  const publicChanged = action === "approve" || data.status === "APPROVED";
  if (options.invalidate !== false) {
    if (publicChanged) invalidatePhotoPages();
    else invalidateAdminPhotoPages();
  }
  return {
    ok: true as const,
    photo: updated,
    publicChanged,
    changed: true,
  };
}

export async function removePhoto(
  id: string,
  expectedRevision: number,
  options: { invalidate?: boolean } = {},
) {
  if (!(await getAdminIdentity()))
    return {
      ok: false as const,
      status: 403,
      error: "Admin authorization required.",
    };
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase
    .from("photos")
    .select("*")
    .eq("id", id)
    .maybeSingle<AdminPhoto>();
  if (!data) return { ok: true as const, publicChanged: false, changed: false };
  if (data.revision !== expectedRevision)
    return {
      ok: false as const,
      status: 409,
      error: "This photograph changed. Reload and try again.",
    };
  const claimedRevision = data.revision + 1;
  const { data: claim } = await supabase
    .from("photos")
    .update({ revision: claimedRevision, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("revision", expectedRevision)
    .select("id")
    .maybeSingle();
  if (!claim)
    return {
      ok: false as const,
      status: 409,
      error: "This photograph changed. Reload and try again.",
    };
  const releaseClaim = () =>
    supabase
      .from("photos")
      .update({ revision: data.revision, updated_at: data.updated_at })
      .eq("id", id)
      .eq("revision", claimedRevision);

  const publicChanged = data.status === "APPROVED";
  if (publicChanged) {
    let privateUrl = data.secure_url;
    try {
      privateUrl = await changeGuestPhotoDelivery(
        data.cloudinary_public_id,
        data.cloudinary_delivery_type,
        "authenticated",
      );
    } catch (error) {
      await releaseClaim();
      throw error;
    }
    const now = new Date().toISOString();
    const { data: hidden, error: hideError } = await supabase
      .from("photos")
      .update({
        secure_url: privateUrl,
        cloudinary_delivery_type: "authenticated",
        status: "REJECTED",
        approved_at: null,
        updated_at: now,
        revision: claimedRevision,
      })
      .eq("id", id)
      .eq("revision", claimedRevision)
      .select("id")
      .maybeSingle();
    if (hideError || !hidden) {
      const { data: current } = await supabase
        .from("photos")
        .select("status, cloudinary_delivery_type")
        .eq("id", id)
        .maybeSingle();
      const alreadyHidden =
        current?.status === "REJECTED" &&
        current?.cloudinary_delivery_type === "authenticated";
      if (!alreadyHidden) {
        try {
          await changeGuestPhotoDelivery(
            data.cloudinary_public_id,
            "authenticated",
            data.cloudinary_delivery_type,
          );
        } catch (rollbackError) {
          console.error(
            "Photo deletion privacy rollback failed",
            rollbackError,
          );
        }
        await releaseClaim();
        return {
          ok: false as const,
          status: 409,
          error: "The photograph could not be removed from the public album.",
          publicChanged: false,
          changed: false,
        };
      }
    }
    if (options.invalidate !== false) invalidatePhotoPages();
  }

  try {
    await destroyGuestPhoto(
      data.cloudinary_public_id,
      publicChanged ? "authenticated" : data.cloudinary_delivery_type,
    );
  } catch (error) {
    console.error("Photo asset deletion failed", error);
    return {
      ok: false as const,
      status: 502,
      error: publicChanged
        ? "The photo is hidden, but its stored file could not be removed. Retry deletion."
        : "The stored file could not be removed. Retry deletion.",
      publicChanged,
      changed: publicChanged,
    };
  }

  const { error } = await supabase
    .from("photos")
    .delete()
    .eq("id", id)
    .eq("revision", claimedRevision);
  if (error)
    return {
      ok: false as const,
      status: 409,
      error: "The database record could not be removed. Retry deletion.",
      publicChanged,
      changed: true,
    };
  if (options.invalidate !== false) {
    if (publicChanged) invalidatePhotoPages();
    else invalidateAdminPhotoPages();
  }
  return { ok: true as const, publicChanged, changed: true };
}
