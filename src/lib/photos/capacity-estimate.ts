export const capacityPhotoCounts = [100, 350, 500, 1000] as const;
export const capacityVisitorCounts = [50, 100, 250, 500, 1000] as const;
export const originalFileSizesMb = [2, 5, 10] as const;

export const imageTrafficProfiles = [
  {
    name: "first-page",
    thumbnailsPerVisitor: 24,
    lightboxRate: 0.05,
    originalDownloadRate: 0,
  },
  {
    name: "gallery-explorer",
    thumbnailsPerVisitor: 72,
    lightboxRate: 0.1,
    originalDownloadRate: 0,
  },
  {
    name: "deep-gallery",
    thumbnailsPerVisitor: "all" as const,
    lightboxRate: 0.25,
    originalDownloadRate: 0,
  },
  {
    name: "admin-downloads-1pct",
    thumbnailsPerVisitor: 72,
    lightboxRate: 0.1,
    originalDownloadRate: 0.01,
  },
  {
    name: "hypothetical-downloads-5pct",
    thumbnailsPerVisitor: 72,
    lightboxRate: 0.1,
    originalDownloadRate: 0.05,
  },
] as const;

const bytesPerMb = 1_000_000;
const bytesPerGb = 1_000_000_000;
const thumbnailBytes = 80_000;
const lightboxBytes = 350_000;
const siteImageBytesPerVisitor = 1_500_000;
const adminPreviewBytes = 150_000;
const pageImageOriginalBytes = 20_000_000;
const pageImageColdTransformations = 10;
const thumbnailWidthVariantsPerViewedPhoto = 1.25;
const lightboxWidthVariantsPerOpenedPhoto = 1.5;
const metadataBytesPerPhoto = 4_000;
const supabaseMetadataBytesPerRow = 450;

function expectedUniquePhotos(
  photoCount: number,
  viewedPerVisitor: number,
  visitors: number,
) {
  if (viewedPerVisitor >= photoCount) return photoCount;
  return photoCount * (1 - (1 - viewedPerVisitor / photoCount) ** visitors);
}

export function estimateImageCapacity({
  photoCount,
  visitorCount,
  originalMb,
  profile,
}: {
  photoCount: number;
  visitorCount: number;
  originalMb: number;
  profile: (typeof imageTrafficProfiles)[number];
}) {
  const originalBytes = originalMb * bytesPerMb;
  const galleryThumbnailsPerVisitor =
    profile.thumbnailsPerVisitor === "all"
      ? photoCount
      : Math.min(photoCount, profile.thumbnailsPerVisitor);
  const thumbnailsPerVisitor = Math.min(
    photoCount,
    galleryThumbnailsPerVisitor + Math.min(photoCount, 5),
  );
  const totalThumbnailViews = thumbnailsPerVisitor * visitorCount;
  const totalLightboxViews = totalThumbnailViews * profile.lightboxRate;
  const totalOriginalDownloads =
    totalThumbnailViews * profile.originalDownloadRate;
  const uniqueThumbnailPhotos = expectedUniquePhotos(
    photoCount,
    thumbnailsPerVisitor,
    visitorCount,
  );
  const uniqueLightboxPhotos = expectedUniquePhotos(
    photoCount,
    thumbnailsPerVisitor * profile.lightboxRate,
    visitorCount,
  );
  const vercelImageTransformations =
    uniqueThumbnailPhotos * thumbnailWidthVariantsPerViewedPhoto +
    uniqueLightboxPhotos * lightboxWidthVariantsPerOpenedPhoto +
    pageImageColdTransformations;
  const vercelCacheWriteBytes =
    uniqueThumbnailPhotos *
      thumbnailWidthVariantsPerViewedPhoto *
      thumbnailBytes +
    uniqueLightboxPhotos * lightboxWidthVariantsPerOpenedPhoto * lightboxBytes +
    pageImageColdTransformations * 250_000;
  const vercelCacheReadBytes =
    Math.max(
      0,
      totalThumbnailViews -
        uniqueThumbnailPhotos * thumbnailWidthVariantsPerViewedPhoto,
    ) *
      thumbnailBytes +
    Math.max(
      0,
      totalLightboxViews -
        uniqueLightboxPhotos * lightboxWidthVariantsPerOpenedPhoto,
    ) *
      lightboxBytes;
  const pageImageColdSourceBytes = pageImageOriginalBytes * 2;
  const cloudinarySourceBytes =
    uniqueThumbnailPhotos *
      thumbnailWidthVariantsPerViewedPhoto *
      originalBytes +
    uniqueLightboxPhotos * lightboxWidthVariantsPerOpenedPhoto * originalBytes +
    pageImageColdSourceBytes;
  const cloudinaryAdminPreviewBytes = photoCount * adminPreviewBytes;
  const cloudinaryOriginalDownloadBytes =
    totalOriginalDownloads * originalBytes;
  const cloudinaryDeliveryBytes =
    cloudinarySourceBytes +
    cloudinaryAdminPreviewBytes +
    cloudinaryOriginalDownloadBytes;
  const cloudinaryStoredBytes =
    photoCount * originalBytes +
    photoCount * adminPreviewBytes +
    pageImageOriginalBytes;
  const cloudinaryTransformationCount = photoCount;
  const cloudinaryCreditsAt1Gb =
    cloudinaryStoredBytes / bytesPerGb +
    cloudinaryDeliveryBytes / bytesPerGb +
    cloudinaryTransformationCount / 1000;
  const cloudinaryCreditsAt05Gb =
    cloudinaryStoredBytes / bytesPerGb +
    cloudinaryDeliveryBytes / 500_000_000 +
    cloudinaryTransformationCount / 1000;
  const vercelClientImageBytes =
    totalThumbnailViews * thumbnailBytes +
    totalLightboxViews * lightboxBytes +
    visitorCount * siteImageBytesPerVisitor;
  const vercelFastOriginTransferBytes = vercelCacheWriteBytes;
  const vercelCacheWriteUnits = Math.ceil(vercelCacheWriteBytes / 8192);
  const vercelCacheReadUnits = Math.ceil(vercelCacheReadBytes / 8192);
  const vercelCdnRequests =
    totalThumbnailViews +
    totalLightboxViews +
    visitorCount * 7 +
    totalOriginalDownloads;
  const vercelFunctionInvocations =
    visitorCount *
    (2 + Math.max(0, Math.ceil(galleryThumbnailsPerVisitor / 24) - 1));
  const supabaseDatabaseBytes = photoCount * metadataBytesPerPhoto;
  const supabaseUncachedEgressBytes =
    Math.ceil(photoCount / 24) * 24 * supabaseMetadataBytesPerRow;

  return {
    photoCount,
    visitorCount,
    originalMb,
    profile: profile.name,
    cloudinaryOriginalStorageGb: (photoCount * originalBytes) / bytesPerGb,
    cloudinaryStoredGb: cloudinaryStoredBytes / bytesPerGb,
    cloudinarySourceDeliveryGb: cloudinarySourceBytes / bytesPerGb,
    cloudinaryAdminPreviewDeliveryGb: cloudinaryAdminPreviewBytes / bytesPerGb,
    cloudinaryOriginalDownloadGb: cloudinaryOriginalDownloadBytes / bytesPerGb,
    cloudinaryDeliveryGb: cloudinaryDeliveryBytes / bytesPerGb,
    cloudinaryWarmSourceDeliveryGb: 0,
    cloudinaryWarmDeliveryGb:
      (cloudinaryAdminPreviewBytes + cloudinaryOriginalDownloadBytes) /
      bytesPerGb,
    cloudinaryTransformations: cloudinaryTransformationCount,
    cloudinaryCreditsAt1Gb,
    cloudinaryCreditsAt05Gb,
    vercelClientImageGb: vercelClientImageBytes / bytesPerGb,
    vercelFastOriginTransferGb: vercelFastOriginTransferBytes / bytesPerGb,
    vercelWarmFastOriginTransferGb: 0,
    vercelImageTransformations: Math.ceil(vercelImageTransformations),
    vercelWarmImageTransformations: 0,
    vercelCacheWriteUnits,
    vercelCacheReadUnits,
    vercelCdnRequests,
    vercelFunctionInvocations,
    supabaseDatabaseMb: supabaseDatabaseBytes / bytesPerMb,
    supabaseUncachedEgressMb: supabaseUncachedEgressBytes / bytesPerMb,
    supabaseCachedEgressMb: 0,
  };
}
