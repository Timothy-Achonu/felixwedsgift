import { pathToFileURL } from "node:url";

import {
  capacityPhotoCounts,
  capacityVisitorCounts,
  estimateImageCapacity,
  imageTrafficProfiles,
  originalFileSizesMb,
} from "../src/lib/photos/capacity-estimate.ts";

function round(value, places = 2) {
  return Number(value.toFixed(places));
}

export function buildCapacityRows(filters = {}) {
  const photos = filters.photos?.length ? filters.photos : capacityPhotoCounts;
  const visitors = filters.visitors?.length
    ? filters.visitors
    : capacityVisitorCounts;
  const sizes = filters.originalMb?.length
    ? filters.originalMb
    : originalFileSizesMb;
  const profiles = filters.profile
    ? imageTrafficProfiles.filter(({ name }) => name === filters.profile)
    : imageTrafficProfiles;
  return photos.flatMap((photoCount) =>
    visitors.flatMap((visitorCount) =>
      sizes.flatMap((originalMb) =>
        profiles.map((profile) => {
          const row = estimateImageCapacity({
            photoCount,
            visitorCount,
            originalMb,
            profile,
          });
          return Object.fromEntries(
            Object.entries(row).map(([key, value]) => [
              key,
              typeof value === "number" ? round(value) : value,
            ]),
          );
        }),
      ),
    ),
  );
}

function main() {
  const args = Object.fromEntries(
    process.argv.slice(2).map((argument) => {
      const [key, ...value] = argument.replace(/^--/, "").split("=");
      return [key, value.join("=") || true];
    }),
  );
  const numberList = (value, key, allowedValues) => {
    if (value === undefined) return undefined;
    const parsed = String(value)
      .split(",")
      .map((part) => Number(part.trim()));
    if (
      parsed.some(
        (item) => !Number.isFinite(item) || !allowedValues.includes(item),
      )
    ) {
      throw new Error(
        `Invalid --${key}. Choose from ${allowedValues.join(", ")}.`,
      );
    }
    return [...new Set(parsed)];
  };
  const profile = args.profile;
  if (
    profile !== undefined &&
    !imageTrafficProfiles.some((candidate) => candidate.name === profile)
  ) {
    throw new Error(
      `Invalid --profile. Choose from ${imageTrafficProfiles.map(({ name }) => name).join(", ")}.`,
    );
  }
  const rows = buildCapacityRows({
    photos: numberList(args.photos, "photos", capacityPhotoCounts),
    visitors: numberList(args.visitors, "visitors", capacityVisitorCounts),
    originalMb: numberList(
      args["original-mb"],
      "original-mb",
      originalFileSizesMb,
    ),
    profile,
  });
  if (args.json) {
    process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`);
    return;
  }
  process.stdout.write(
    [
      "photos,visitors,original_mb,profile,cloudinary_stored_gb,cloudinary_source_delivery_gb,cloudinary_delivery_gb,cloudinary_warm_source_delivery_gb,cloudinary_warm_delivery_gb,cloudinary_credits_1gb,cloudinary_credits_05gb,cloudinary_transformations,vercel_image_gb,vercel_origin_gb,vercel_warm_origin_gb,vercel_transformations,vercel_warm_transformations,vercel_write_units,vercel_read_units_upper_bound,vercel_cdn_requests,vercel_function_invocations,supabase_db_mb,supabase_uncached_egress_mb",
      ...rows.map((row) =>
        [
          row.photoCount,
          row.visitorCount,
          row.originalMb,
          row.profile,
          row.cloudinaryStoredGb,
          row.cloudinarySourceDeliveryGb,
          row.cloudinaryDeliveryGb,
          row.cloudinaryWarmSourceDeliveryGb,
          row.cloudinaryWarmDeliveryGb,
          row.cloudinaryCreditsAt1Gb,
          row.cloudinaryCreditsAt05Gb,
          row.cloudinaryTransformations,
          row.vercelClientImageGb,
          row.vercelFastOriginTransferGb,
          row.vercelWarmFastOriginTransferGb,
          row.vercelImageTransformations,
          row.vercelWarmImageTransformations,
          row.vercelCacheWriteUnits,
          row.vercelCacheReadUnits,
          row.vercelCdnRequests,
          row.vercelFunctionInvocations,
          row.supabaseDatabaseMb,
          row.supabaseUncachedEgressMb,
        ].join(","),
      ),
    ].join("\n") + "\n",
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : error}\n`);
    process.exitCode = 1;
  }
}
