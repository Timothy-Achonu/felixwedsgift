import { randomUUID } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { basename, resolve, relative, isAbsolute } from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";

const maximumBatch = 50;
const adminBatch = 24;
const maximumRetries = 2;
const fixturePath = resolve("public/images/wedding/hero-couple.jpg");
const defaultFolder = "wedding/guest-test";
const maximumUploadBytes = 10_000_000;
const manifestDirectory = resolve(".gallery-load-tests");

function parseArguments(argv) {
  const [mode, ...arguments_] = argv;
  const options = Object.fromEntries(
    arguments_.map((argument) => {
      const [key, ...value] = argument.replace(/^--/, "").split("=");
      return [key, value.length ? value.join("=") : true];
    }),
  );
  return { mode, options };
}

function hostMatchesList(hostname, value) {
  return (value ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean)
    .includes(hostname.toLowerCase());
}

function assertSafeTarget(url, options) {
  const local =
    ["localhost", "127.0.0.1", "::1"].includes(url.hostname) &&
    url.protocol === "http:";
  const production = hostMatchesList(
    url.hostname,
    process.env.GALLERY_TEST_PRODUCTION_HOSTS,
  );
  const staging = hostMatchesList(
    url.hostname,
    process.env.GALLERY_TEST_STAGING_HOSTS,
  );
  if (production) {
    if (!options["allow-production"])
      throw new Error(
        "Production is blocked. Pass --allow-production only for an explicitly approved run.",
      );
    return "production";
  }
  if (!local && !staging) {
    throw new Error(
      "Target must be localhost or an exact hostname in GALLERY_TEST_STAGING_HOSTS.",
    );
  }
  if (options["allow-production"] && !production) {
    throw new Error(
      "--allow-production was supplied for a non-production target.",
    );
  }
  return local ? "local" : "staging";
}

function assertManifestPath(path) {
  const resolved = resolve(path);
  const fromDirectory = relative(manifestDirectory, resolved);
  if (
    fromDirectory.startsWith("..") ||
    isAbsolute(fromDirectory) ||
    !resolved.endsWith(".json")
  ) {
    throw new Error(
      `Manifest must be a .json file inside ${manifestDirectory}.`,
    );
  }
  return resolved;
}

function safeJson(value) {
  return JSON.stringify(value, null, 2);
}

function identifyImage(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { type: "image/jpeg", extension: ".jpg" };
  }
  if (
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  ) {
    return { type: "image/png", extension: ".png" };
  }
  if (
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP"
  ) {
    return { type: "image/webp", extension: ".webp" };
  }
  throw new Error("Fixture must contain a JPEG, PNG, or WebP image.");
}

async function requestWithRetries(url, init, label) {
  for (let attempt = 0; attempt <= maximumRetries; attempt += 1) {
    try {
      const response = await fetch(url, init);
      if (
        response.ok ||
        (response.status < 500 &&
          response.status !== 429 &&
          response.status !== 408) ||
        attempt === maximumRetries
      ) {
        return response;
      }
      const retryAfter = Number(response.headers.get("retry-after"));
      const waitMs = Math.min(
        Number.isFinite(retryAfter) && retryAfter > 0
          ? retryAfter * 1000
          : 1000 * (attempt + 1),
        10_000,
      );
      await new Promise((resolveDelay) => setTimeout(resolveDelay, waitMs));
    } catch (error) {
      if (attempt === maximumRetries) throw error;
      await new Promise((resolveDelay) =>
        setTimeout(resolveDelay, 1000 * (attempt + 1)),
      );
    }
  }
  throw new Error(`${label} failed after bounded retries.`);
}

function configuredBaseUrl() {
  const value = process.env.GALLERY_TEST_URL;
  if (!value)
    throw new Error(
      "Set GALLERY_TEST_URL to an isolated local or staging deployment.",
    );
  try {
    return new URL(value);
  } catch {
    throw new Error("GALLERY_TEST_URL must be a valid absolute URL.");
  }
}

function cookieFrom(response, previous = "") {
  const setCookies = response.headers.getSetCookie?.() ?? [];
  const deviceCookie = setCookies
    .map((value) => value.split(";")[0])
    .find((value) => value.startsWith("wedding-upload-device="));
  return deviceCookie ?? previous;
}

function assertTestAsset(item, folder, runId) {
  return (
    item.originalFilename?.startsWith(`GALLERY-LOAD-TEST-${runId}-`) &&
    item.cloudinaryPublicId === `${folder}/${item.id}` &&
    /^[0-9a-f-]{36}$/.test(item.id)
  );
}

async function confirmProduction() {
  const input = createInterface({ input: stdin, output: stdout });
  try {
    const answer = await input.question(
      'Type "I understand production photo and provider quotas will be used" to continue: ',
    );
    if (
      answer !==
      "I understand production photo and provider quotas will be used"
    ) {
      throw new Error("Production run cancelled.");
    }
  } finally {
    input.close();
  }
}

async function approvePhotos(baseUrl, manifest, cookie) {
  if (!cookie)
    throw new Error("Set GALLERY_TEST_ADMIN_COOKIE to exercise moderation.");
  for (let index = 0; index < manifest.items.length; index += adminBatch) {
    const items = manifest.items.slice(index, index + adminBatch);
    const response = await requestWithRetries(
      new URL("/api/admin/photos/bulk", baseUrl),
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: cookie,
        },
        body: JSON.stringify({
          action: "approve",
          photos: items.map(({ id, revision }) => ({ id, revision })),
        }),
      },
      "Photo approval",
    );
    const result = await response.json();
    if (!response.ok && response.status !== 207) {
      throw new Error(`Moderation batch failed with HTTP ${response.status}.`);
    }
    if (!Array.isArray(result.results)) {
      throw new Error("Moderation response was incomplete.");
    }
    for (const outcome of result.results) {
      if (!outcome.ok) continue;
      const item = manifest.items.find(({ id }) => id === outcome.id);
      if (item && outcome.photo) {
        item.revision = outcome.photo.revision;
        item.status = outcome.photo.status;
      }
    }
    if (
      items.some(({ id }) => {
        const outcome = result.results.find((item) => item.id === id);
        return !outcome?.ok || !outcome.photo;
      })
    ) {
      await writeManifest(manifest);
      throw new Error(
        "Some test photographs were not approved. Manifest saved for review or cleanup.",
      );
    }
    await writeManifest(manifest);
    stdout.write(
      `Moderated ${Math.min(index + items.length, manifest.items.length)}/${manifest.items.length}\n`,
    );
  }
}

async function writeManifest(manifest) {
  await mkdir(manifestDirectory, { recursive: true });
  const path = assertManifestPath(manifest.manifestPath);
  await writeFile(path, safeJson(manifest), "utf8");
}

async function seed(options) {
  const baseUrl = configuredBaseUrl();
  const targetType = assertSafeTarget(baseUrl, options);
  const count = Number(options.count ?? 350);
  if (!Number.isInteger(count) || count < 1 || count > 1000) {
    throw new Error("Choose a test count from 1 through 1000.");
  }
  const runId = String(options.run ?? randomUUID());
  if (!/^[a-zA-Z0-9-]{1,80}$/.test(runId)) {
    throw new Error("Run ID may contain only letters, numbers, and hyphens.");
  }
  const folder = process.env.GALLERY_TEST_CLOUDINARY_FOLDER ?? defaultFolder;
  if (!/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(folder)) {
    throw new Error("GALLERY_TEST_CLOUDINARY_FOLDER is invalid.");
  }
  const manifestPath = assertManifestPath(
    options.manifest
      ? resolve(String(options.manifest))
      : resolve(manifestDirectory, `${runId}.json`),
  );
  const selectedFixturePath = resolve(
    process.env.GALLERY_TEST_FIXTURE ?? fixturePath,
  );
  const fixture = await readFile(selectedFixturePath);
  if (fixture.byteLength < 1 || fixture.byteLength > maximumUploadBytes) {
    throw new Error("Fixture must be between 1 byte and 10 MB.");
  }
  const fixtureType = identifyImage(fixture);
  const manifest = {
    runId,
    target: baseUrl.origin,
    targetType,
    folder,
    fixture:
      basename(selectedFixturePath) + " (" + fixture.byteLength + " bytes)",
    createdAt: new Date().toISOString(),
    status: "uploading",
    items: [],
    manifestPath,
  };
  if (!options.apply) {
    stdout.write(
      `DRY RUN: would upload ${count} test photos to ${baseUrl.origin}, using folder ${folder}.\n`,
    );
    stdout.write(`Fixture: ${manifest.fixture}\nManifest: ${manifestPath}\n`);
    stdout.write("No provider request was sent. Pass --apply to run.\n");
    return;
  }
  if (targetType === "production") await confirmProduction();

  await writeManifest(manifest);
  const cookies = ["", "", "", ""];
  let completed = 0;
  for (let start = 0; start < count; start += maximumBatch) {
    const deviceIndex = Math.floor(start / 100) % cookies.length;
    let cookie = cookies[deviceIndex];
    const items = Array.from(
      { length: Math.min(maximumBatch, count - start) },
      (_, index) => {
        const id = randomUUID();
        return {
          id,
          originalFilename:
            "GALLERY-LOAD-TEST-" +
            runId +
            "-" +
            String(start + index + 1).padStart(4, "0") +
            fixtureType.extension,
          bytes: fixture.byteLength,
          type: fixtureType.type,
          revision: 0,
          status: "PENDING",
          cloudinaryPublicId: `${folder}/${id}`,
        };
      },
    );
    const reservationResponse = await requestWithRetries(
      new URL("/api/photos/reservations", baseUrl),
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(cookie ? { Cookie: cookie } : {}),
        },
        body: JSON.stringify({
          batchId: randomUUID(),
          files: items.map(({ id, originalFilename, bytes, type }) => ({
            id,
            name: originalFilename,
            size: bytes,
            type,
          })),
        }),
      },
      "Photo reservation",
    );
    cookie = cookieFrom(reservationResponse, cookie);
    cookies[deviceIndex] = cookie;
    const authorizationResult = await reservationResponse.json();
    if (
      !reservationResponse.ok ||
      !Array.isArray(authorizationResult.uploads)
    ) {
      throw new Error(
        `Reservation failed with HTTP ${reservationResponse.status}.`,
      );
    }
    const authorizationMap = new Map(
      authorizationResult.uploads.map((authorization) => [
        authorization.id,
        authorization,
      ]),
    );
    if (
      items.some(
        (item) =>
          authorizationMap.get(item.id)?.public_id !== item.cloudinaryPublicId,
      )
    ) {
      throw new Error(
        "Staging Cloudinary folder does not match the server setting. No files in this batch were uploaded.",
      );
    }
    manifest.items.push(...items);
    await writeManifest(manifest);
    const uploadedIds = [];
    let uploadError = null;
    let nextItem = 0;
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        while (nextItem < items.length) {
          const index = nextItem;
          nextItem += 1;
          const item = items[index];
          try {
            const authorization = authorizationMap.get(item.id);
            const body = new FormData();
            body.set(
              "file",
              new Blob([fixture], { type: fixtureType.type }),
              item.originalFilename,
            );
            body.set("api_key", authorization.apiKey);
            body.set("overwrite", String(authorization.overwrite));
            body.set("allowed_formats", authorization.allowed_formats);
            body.set("public_id", authorization.public_id);
            body.set("timestamp", String(authorization.timestamp));
            body.set("type", authorization.type);
            body.set("signature", authorization.signature);
            const uploadResponse = await requestWithRetries(
              `https://api.cloudinary.com/v1_1/${encodeURIComponent(authorization.cloudName)}/image/upload`,
              { method: "POST", body },
              "Cloudinary upload",
            );
            if (!uploadResponse.ok) {
              throw new Error(
                `Cloudinary rejected test image ${start + index + 1}: HTTP ${uploadResponse.status}.`,
              );
            }
            uploadedIds.push(item.id);
            stdout.write(
              `Uploaded ${completed + uploadedIds.length}/${count}\r`,
            );
          } catch (error) {
            uploadError ??= error;
          }
        }
      }),
    );
    if (items.length) {
      const completionResponse = await requestWithRetries(
        new URL("/api/photos/complete", baseUrl),
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: cookie,
          },
          body: JSON.stringify({ photos: items.map(({ id }) => ({ id })) }),
        },
        "Photo completion",
      );
      const completionResult = await completionResponse.json();
      if (!completionResponse.ok && completionResponse.status !== 207) {
        await writeManifest(manifest);
        throw new Error(
          `Photo completion failed with HTTP ${completionResponse.status}.`,
        );
      }
      const outcomes = new Map(
        (completionResult.results ?? []).map((outcome) => [
          outcome.id,
          outcome,
        ]),
      );
      if (items.some((item) => outcomes.get(item.id)?.ok !== true)) {
        await writeManifest(manifest);
        throw new Error(
          "Some test uploads need attention. The manifest was saved for safe cleanup.",
        );
      }
    }
    if (uploadError)
      stdout.write(
        "At least one upload reply failed; completion verified the stored assets.\n",
      );
    completed += items.length;
    manifest.status = "uploaded-pending-moderation";
    await writeManifest(manifest);
    stdout.write(
      `\nCompleted batch ${Math.ceil(completed / maximumBatch)}; ${completed}/${count} uploaded.\n`,
    );
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 250));
  }
  if (options.approve) {
    await approvePhotos(
      baseUrl,
      manifest,
      process.env.GALLERY_TEST_ADMIN_COOKIE,
    );
    manifest.status = "approved";
    await writeManifest(manifest);
  }
  stdout.write(`Finished ${count} test photos. Manifest: ${manifestPath}\n`);
}

async function cleanup(options) {
  const baseUrl = configuredBaseUrl();
  const targetType = assertSafeTarget(baseUrl, options);
  const manifestPath = assertManifestPath(
    resolve(String(options.manifest ?? "")),
  );
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  if (
    manifest.target !== baseUrl.origin ||
    !manifest.runId ||
    !manifest.folder
  ) {
    throw new Error("Manifest does not match the configured staging URL.");
  }
  if (manifest.targetType === "production" && targetType !== "production") {
    throw new Error(
      "Production manifest cannot be cleaned through a different target.",
    );
  }
  const pending = manifest.items.filter(
    (item) =>
      !item.cleanedAt && assertTestAsset(item, manifest.folder, manifest.runId),
  );
  if (
    pending.length !== manifest.items.filter((item) => !item.cleanedAt).length
  ) {
    throw new Error(
      "Manifest contains an entry outside this test run; cleanup stopped without deleting anything.",
    );
  }
  if (!options.apply) {
    stdout.write(
      `DRY RUN: would delete ${pending.length} manifest-verified test photos from ${baseUrl.origin}.\n`,
    );
    stdout.write(
      "No provider request was sent. Pass --apply to run cleanup.\n",
    );
    return;
  }
  if (targetType === "production") await confirmProduction();
  const cookie = process.env.GALLERY_TEST_ADMIN_COOKIE;
  if (!cookie)
    throw new Error("Set GALLERY_TEST_ADMIN_COOKIE to clean uploaded records.");
  for (let index = 0; index < pending.length; index += adminBatch) {
    const items = pending.slice(index, index + adminBatch);
    const response = await requestWithRetries(
      new URL("/api/admin/photos/bulk", baseUrl),
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          action: "delete",
          photos: items.map(({ id, revision }) => ({ id, revision })),
        }),
      },
      "Photo cleanup",
    );
    const result = await response.json();
    if (!response.ok && response.status !== 207) {
      throw new Error(`Cleanup batch failed with HTTP ${response.status}.`);
    }
    for (const outcome of result.results ?? []) {
      if (!outcome.ok) continue;
      const item = manifest.items.find(({ id }) => id === outcome.id);
      if (item) item.cleanedAt = new Date().toISOString();
    }
    await writeManifest(manifest);
    stdout.write(
      `Cleaned ${Math.min(index + items.length, pending.length)}/${pending.length}\n`,
    );
  }
  manifest.status = manifest.items.every((item) => item.cleanedAt)
    ? "cleaned"
    : "cleanup-incomplete";
  await writeManifest(manifest);
}

async function main() {
  const { mode, options } = parseArguments(process.argv.slice(2));
  if (mode === "seed") return seed(options);
  if (mode === "cleanup") return cleanup(options);
  throw new Error(
    "Usage: node scripts/gallery-load.mjs seed|cleanup [--count=350] [--apply]",
  );
}

main().catch((error) => {
  console.error(
    error instanceof Error ? error.message : "Gallery load failed.",
  );
  process.exitCode = 1;
});
