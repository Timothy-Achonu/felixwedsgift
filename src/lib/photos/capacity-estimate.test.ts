import { execFileSync } from "node:child_process";

import { describe, expect, it } from "vitest";

import {
  estimateImageCapacity,
  imageTrafficProfiles,
} from "@/lib/photos/capacity-estimate";

describe("image capacity estimates", () => {
  it("models originals as stored source files and admin previews as derivatives", () => {
    const estimate = estimateImageCapacity({
      photoCount: 100,
      visitorCount: 50,
      originalMb: 5,
      profile: imageTrafficProfiles[0],
    });

    expect(estimate.cloudinaryOriginalStorageGb).toBe(0.5);
    expect(estimate.cloudinaryStoredGb).toBeCloseTo(0.535);
    expect(estimate.cloudinaryTransformations).toBe(100);
    expect(estimate.supabaseCachedEgressMb).toBe(0);
  });

  it("keeps original download delivery on Cloudinary, separate from Vercel", () => {
    const withDownloads = estimateImageCapacity({
      photoCount: 350,
      visitorCount: 100,
      originalMb: 5,
      profile: imageTrafficProfiles[3],
    });
    const withoutDownloads = estimateImageCapacity({
      photoCount: 350,
      visitorCount: 100,
      originalMb: 5,
      profile: imageTrafficProfiles[1],
    });

    expect(withDownloads.cloudinaryOriginalDownloadGb).toBeGreaterThan(0);
    expect(withDownloads.vercelClientImageGb).toBe(
      withoutDownloads.vercelClientImageGb,
    );
  });

  it("supports the requested 1,000-photo and 1,000-visitor scenario", () => {
    const estimate = estimateImageCapacity({
      photoCount: 1000,
      visitorCount: 1000,
      originalMb: 10,
      profile: imageTrafficProfiles[2],
    });

    expect(estimate.photoCount).toBe(1000);
    expect(estimate.vercelImageTransformations).toBeLessThan(5000);
    expect(estimate.cloudinaryOriginalStorageGb).toBe(10);
  });

  it("builds several filtered scenarios from comma-separated CLI values", () => {
    const output = execFileSync(
      process.execPath,
      [
        "scripts/estimate-image-capacity.mjs",
        "--json",
        "--photos=350,500,1000",
        "--visitors=100,1000",
        "--original-mb=5",
        "--profile=gallery-explorer",
      ],
      { encoding: "utf8" },
    );
    const rows = JSON.parse(output) as Array<{
      photoCount: number;
      visitorCount: number;
    }>;

    expect(rows).toHaveLength(6);
    expect(
      rows.map(({ photoCount, visitorCount }) => [photoCount, visitorCount]),
    ).toEqual([
      [350, 100],
      [350, 1000],
      [500, 100],
      [500, 1000],
      [1000, 100],
      [1000, 1000],
    ]);
  });
});
