import { createHmac } from "node:crypto";

import { cookies } from "next/headers";

import { env } from "@/env";
import { destroyGuestPhoto, verifyGuestPhoto } from "@/lib/photos/cloudinary";
import {
  maximumGuestPhotoBatch,
  maximumPhotoCaptionLength,
} from "@/lib/photos/constants";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

type Completion = { id?: unknown; caption?: unknown };
type Reservation = {
  cloudinary_public_id: string;
  original_filename: string;
  expires_at: string;
  completed_at: string | null;
  cleaned_at: string | null;
  device_hash: string;
};

async function cleanupUnreferencedAsset(
  supabase: ReturnType<typeof createSupabaseAdminClient>,
  reservation: Reservation,
  id: string,
) {
  const { data, error } = await supabase.rpc("claim_photo_upload_cleanup", {
    p_id: id,
  });
  if (error) {
    console.error("Could not claim guest photo cleanup", error);
    return;
  }
  if (!data || typeof data !== "object") return;
  const claim = data as { publicId?: unknown; claimedAt?: unknown };
  if (
    typeof claim.publicId !== "string" ||
    claim.publicId !== reservation.cloudinary_public_id ||
    typeof claim.claimedAt !== "string"
  ) {
    console.error("Guest photo cleanup claim did not match its reservation");
    return;
  }
  try {
    await destroyGuestPhoto(claim.publicId, "authenticated");
  } catch (error) {
    const { error: releaseError } = await supabase
      .from("photo_upload_reservations")
      .update({ cleanup_claimed_at: null })
      .eq("id", id)
      .eq("cleanup_claimed_at", claim.claimedAt)
      .is("completed_at", null);
    if (releaseError) {
      console.error(
        "Guest photo cleanup claim could not be released",
        releaseError,
      );
    }
    console.error("Guest photo cleanup failed", error);
    return;
  }
  const { data: cleaned, error: markError } = await supabase
    .from("photo_upload_reservations")
    .update({
      cleaned_at: new Date().toISOString(),
      cleanup_claimed_at: null,
    })
    .eq("id", id)
    .eq("cleanup_claimed_at", claim.claimedAt)
    .is("completed_at", null)
    .select("id")
    .maybeSingle();
  if (markError || !cleaned) {
    console.error(
      "Guest photo removal completed but its cleanup state was not saved",
      markError,
    );
  }
}

export async function POST(request: Request) {
  const secret = env.UPLOAD_RATE_LIMIT_SECRET;
  if (!secret || !env.SUPABASE_SECRET_KEY) {
    return Response.json(
      { error: "Photo sharing is not configured yet." },
      { status: 503 },
    );
  }
  const deviceToken = (await cookies()).get("wedding-upload-device")?.value;
  if (!deviceToken) {
    return Response.json(
      { error: "This upload authorization expired." },
      { status: 401 },
    );
  }
  const deviceHash = createHmac("sha256", secret)
    .update(deviceToken)
    .digest("hex");
  let input: { photos?: unknown };
  try {
    input = (await request.json()) as typeof input;
  } catch {
    return Response.json(
      { error: "Invalid completion request." },
      { status: 400 },
    );
  }
  if (
    !Array.isArray(input.photos) ||
    input.photos.length < 1 ||
    input.photos.length > maximumGuestPhotoBatch
  ) {
    return Response.json(
      { error: "Invalid completion request." },
      { status: 400 },
    );
  }
  const photos = input.photos as Completion[];
  const ids = photos.map((photo) => photo.id);
  if (
    new Set(ids).size !== ids.length ||
    photos.some(
      (photo) =>
        typeof photo.id !== "string" ||
        !/^[0-9a-f-]{36}$/.test(photo.id) ||
        (photo.caption !== null &&
          photo.caption !== undefined &&
          (typeof photo.caption !== "string" ||
            photo.caption.trim().length > maximumPhotoCaptionLength)),
    )
  ) {
    return Response.json(
      { error: "Invalid photograph details." },
      { status: 400 },
    );
  }

  const supabase = createSupabaseAdminClient();
  const results = await Promise.all(
    photos.map(async (photo) => {
      const id = photo.id as string;
      const { data: reservation, error: reservationError } = await supabase
        .from("photo_upload_reservations")
        .select(
          "cloudinary_public_id, original_filename, expires_at, completed_at, cleaned_at, device_hash",
        )
        .eq("id", id)
        .maybeSingle<Reservation>();
      if (
        reservationError ||
        !reservation ||
        reservation.device_hash !== deviceHash
      ) {
        return { id, ok: false, error: "This upload authorization expired." };
      }

      const { data: existing, error: existingError } = await supabase
        .from("photos")
        .select("id, cloudinary_public_id")
        .eq("id", id)
        .maybeSingle<{ id: string; cloudinary_public_id: string }>();
      if (existingError) {
        return { id, ok: false, error: "We couldn't save this photo." };
      }
      if (existing) {
        return existing.cloudinary_public_id ===
          reservation.cloudinary_public_id
          ? { id, ok: true }
          : { id, ok: false, error: "This upload authorization expired." };
      }
      if (
        reservation.completed_at ||
        reservation.cleaned_at ||
        new Date(reservation.expires_at).getTime() <= Date.now()
      ) {
        return { id, ok: false, error: "This upload authorization expired." };
      }

      try {
        const asset = await verifyGuestPhoto(reservation.cloudinary_public_id);
        const caption =
          typeof photo.caption === "string" && photo.caption.trim()
            ? photo.caption.trim()
            : null;
        const { error } = await supabase.rpc("complete_photo_upload", {
          p_id: id,
          p_device_hash: deviceHash,
          p_secure_url: asset.secureUrl,
          p_width: asset.width,
          p_height: asset.height,
          p_format: asset.format,
          p_bytes: asset.bytes,
          p_caption: caption,
        });
        if (error) throw error;
        return { id, ok: true };
      } catch (error) {
        // A lost RPC response can mean PostgreSQL committed before the
        // connection failed. Never delete the provider object until a fresh
        // read proves that no row references it.
        const { data: committed } = await supabase
          .from("photos")
          .select("id, cloudinary_public_id")
          .eq("id", id)
          .maybeSingle<{ id: string; cloudinary_public_id: string }>();
        if (
          committed?.cloudinary_public_id === reservation.cloudinary_public_id
        ) {
          return { id, ok: true };
        }
        await cleanupUnreferencedAsset(supabase, reservation, id);
        console.error("Guest photo finalization failed", error);
        return { id, ok: false, error: "We couldn't save this photo." };
      }
    }),
  );
  return Response.json(
    { results },
    { status: results.every((item) => item.ok) ? 200 : 207 },
  );
}
