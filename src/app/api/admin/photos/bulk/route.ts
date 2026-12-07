import { maximumPhotoBulkBatchSize } from "@/lib/photos/constants";
import {
  invalidateAdminPhotoPages,
  invalidatePhotoPages,
  moderatePhoto,
  removePhoto,
} from "@/lib/photos/moderation";

export async function POST(request: Request) {
  let input: { action?: unknown; photos?: unknown };
  try {
    input = (await request.json()) as typeof input;
  } catch {
    return Response.json({ error: "Invalid bulk request." }, { status: 400 });
  }
  if (
    (input.action !== "approve" &&
      input.action !== "reject" &&
      input.action !== "delete") ||
    !Array.isArray(input.photos) ||
    input.photos.length < 1 ||
    input.photos.length > maximumPhotoBulkBatchSize
  )
    return Response.json(
      { error: `Choose up to ${maximumPhotoBulkBatchSize} photographs.` },
      { status: 400 },
    );
  const photos = input.photos as Array<{ id?: unknown; revision?: unknown }>;
  if (
    photos.some(
      ({ id, revision }) =>
        typeof id !== "string" ||
        !/^[0-9a-f-]{36}$/.test(id) ||
        !Number.isInteger(revision),
    )
  )
    return Response.json({ error: "Invalid bulk request." }, { status: 400 });
  const results = [];
  let publicChanged = false;
  let changed = false;
  for (const photo of photos) {
    try {
      const result =
        input.action === "delete"
          ? await removePhoto(photo.id as string, photo.revision as number, {
              invalidate: false,
            })
          : await moderatePhoto(
              photo.id as string,
              input.action,
              photo.revision as number,
              { invalidate: false },
            );
      publicChanged ||= result.publicChanged === true;
      changed ||= result.changed === true;
      results.push({
        id: photo.id,
        ...result,
      });
    } catch {
      results.push({
        id: photo.id,
        ok: false,
        error:
          input.action === "delete" ? "Deletion failed." : "Moderation failed.",
      });
    }
  }
  if (publicChanged) invalidatePhotoPages();
  else if (changed) invalidateAdminPhotoPages();
  return Response.json(
    { results },
    { status: results.every((item) => item.ok) ? 200 : 207 },
  );
}
