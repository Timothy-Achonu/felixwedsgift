# Image quality, delivery, and free-tier capacity

Reviewed 7 December 2026 against the repository and the linked provider rules.
The estimates are planning ranges, not account usage or a guarantee. Provider
dashboards remain authoritative.

## Architecture audit

| Image category             | Original/source                                                                                                                                                                | Browser path                                                                                                                                                               | Transformations and bandwidth                                                                                                                                                                                                                         | Cache and copies                                                                                                                                                |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Guest gallery cards        | Cloudinary original, referenced by `photos.cloudinary_public_id` and `secure_url`. The gallery currently has no real approved guest photos until the first upload is approved. | `next/image` requests `/_next/image`; Cloudinary sends the original to the Vercel optimizer on an optimizer cache miss, and the browser receives a Vercel WebP derivative. | Vercel does responsive resize/format/quality. Cloudinary does not transform this public path. Cloudinary delivery bandwidth is consumed when Vercel fetches an original; Vercel Fast Data Transfer is consumed when its derivative reaches a visitor. | Vercel image CDN caches each source URL, width, quality, and normalized `Accept` combination. Cards are lazy-loaded. No image derivative is stored in Supabase. |
| Guest lightbox             | Same Cloudinary original as the card.                                                                                                                                          | Vercel `/_next/image` at `sizes="100vw"`, loaded only after opening the viewer.                                                                                            | Vercel emits a larger WebP derivative at quality 75; it does not serve the full original. A new width can cause another Vercel transformation and Cloudinary source fetch on a cold cache.                                                            | Reuses an existing optimizer variant when URL, width, quality, and format match. It does not create a second Cloudinary original.                               |
| Original download          | Same original in Cloudinary.                                                                                                                                                   | The existing admin-only download route checks admin identity, then redirects to a short-lived Cloudinary attachment URL.                                                   | The original is delivered directly by Cloudinary. This consumes Cloudinary image bandwidth, not Vercel image-optimizer bytes. The download route itself is a small Vercel request/redirect.                                                           | Explicit download only. Guest originals are not exposed as a public download control.                                                                           |
| Hero                       | A Cloudinary page-image original when set; otherwise a local stock placeholder.                                                                                                | `getImageProps` in `src/app/page.tsx` supplies responsive source sets through `/_next/image`; the hero is eager and high priority.                                         | Vercel transforms at quality 85. Cloudinary sees original-source delivery on a cold Vercel variant; Vercel serves the optimized result.                                                                                                               | Stable URLs. Replacing an uploaded image creates a new Cloudinary public ID, so the page stops requesting the previous optimized URL.                           |
| Wedding page content       | Cloudinary page-image originals for saved content; otherwise local stock or Unsplash placeholders. Supabase stores references and dimensions, not bytes.                       | Public content uses `next/image` and Vercel optimization.                                                                                                                  | Vercel quality 75. Unsplash is the origin for stock URLs; Cloudinary is the origin for saved uploads.                                                                                                                                                 | Published content metadata is cached separately from image bytes. Replacements use new asset IDs.                                                               |
| Admin page-image previews  | Saved Cloudinary or stock source. A selected upload uses a local `blob:` URL.                                                                                                  | Saved previews use `next/image`; selected local previews use the same component with optimization disabled for that local blob only.                                       | Saved remote previews use Vercel optimization. A selected local preview has no provider delivery or transformation.                                                                                                                                   | The editor keeps the source file locally until save; it does not make an extra stored copy.                                                                     |
| Admin guest-photo previews | Original in Cloudinary.                                                                                                                                                        | Authenticated preview route redirects the admin browser to a signed Cloudinary delivery URL.                                                                               | Cloudinary creates/delivers the fixed 960-pixel, quality-75 preview. That is one Cloudinary transformation per distinct preview URL and may add a stored derived asset. This is an admin-only path, separate from public gallery optimization.        | No eager guest derivatives are created by the application upload code. Repeated admin preview requests can reuse Cloudinary's URL/CDN cache.                    |
| Upload selection previews  | Selected local `File` in the guest uploader.                                                                                                                                   | Local `blob:` URL displayed with `next/image` optimization disabled.                                                                                                       | No Cloudinary, Supabase, or Vercel image transformation is involved.                                                                                                                                                                                  | Object URLs are revoked when removed or cleared.                                                                                                                |

The application uses Cloudinary for original file storage, Next.js/Vercel for
public responsive derivatives, and Supabase for metadata and access policy. It
does not copy image files into Supabase Storage or the database. Existing
Cloudinary page images are stored originals; mock images in
`public/images/wedding/` are local stock assets and are not photographs of Felix
and Gift.

When Supabase is not configured, the mock gallery uses pre-sized Unsplash URLs
(up to 1,600 pixels on a side) and then passes them through `next/image`; this
mock-only path has two delivery optimizers and spends Vercel transformation and
Fast Data Transfer, but no Cloudinary or Supabase image usage. Local stock
placeholders ship with the app and use only Vercel delivery/optimization.

### Upload and cap behavior

The guest uploader preserves original bytes. It does not recompress or resize a
selected photograph. It accepts JPEG, PNG, and WebP, up to 10,000,000 bytes and
8,192 pixels per side. The browser checks file type, byte size, and decodable
dimensions before upload. The signed Cloudinary request also restricts the
actual uploaded format. The completion endpoint checks Cloudinary's actual
stored format, byte size, dimensions, URL, and single-image metadata before
calling the database transaction. An invalid provider asset is removed.

This is intentionally a rejection limit rather than lossy client compression:
camera originals remain recoverable. For a 5 MB average, 500 originals occupy
about 2.5 GB; at the 10 MB hard cap, 500 occupy 5 GB. Smaller in-browser copies
would save source bandwidth and storage only if originals were separately kept,
which would double storage. Replacing originals with compressed copies would
permanently degrade the download and is not done.

Because guest files are sent directly from the browser to Cloudinary (Vercel
Functions have a request-body limit), browser checks alone are bypassable. Set
Cloudinary's account Usage Limits maximum upload size to **10 MB** and verify it
in the staging Cloudinary account. Cloudinary's account setting is the
server-side byte limit; the application still verifies actual dimensions after
upload and cleans unsupported assets. A dimension-invalid file can therefore
occupy Cloudinary briefly before rejection. No code can inspect the complete
binary before that direct upload without proxying it or changing the upload
architecture.

The code sends no upload preset, eager transformation, or incoming
transformation. Cloudinary's global/default signed-upload preset and backup
settings are account-side, so inspect them: disable any incoming resize,
compression, eager derivative, or unrelated processing that would alter or
duplicate guest originals. Cloudinary's upload documentation states that
account Usage Limits impose the server-side upload maximum and that derived
files/backups count toward storage.

Pending and rejected guest originals use Cloudinary's authenticated delivery
type. Anonymous gallery queries are protected by both the published-setting
RLS rule and the APPROVED status; only admins receive signed preview/download
URLs for private uploads. Approval renames the asset to the public upload
delivery type. Treat approved photographs as public: Cloudinary invalidation
can purge its CDN, but Vercel may retain already-optimized public bytes for the
image cache TTL. Next uses the larger of the configured 31-day minimum and the
source image's `Cache-Control` max age, so an old variant can outlive 31 days.

The 500-photo cap counts:

- Every row in `public.photos`, whether `PENDING`, `APPROVED`, or `REJECTED`.
- Every reservation with `completed_at IS NULL`, `cleaned_at IS NULL`, and
  `expires_at > now()`.

Completed reservations do not count separately. Deleted photo rows stop
counting. Rejected rows continue counting until an admin deletes them. Expired
reservations stop counting at expiry even if Cloudinary cleanup has not yet run;
the next reservation request claims and cleans a bounded batch of expired files.
Cleanup claims are serialized with completion and expire after ten minutes so a
later request can retry if a process stops during Cloudinary deletion. Completed,
expired, and cleanup-claimed reservation IDs cannot be reused to obtain a new
upload signature. The new
private database row `public.photo_upload_capacity` sets the default at 500.
`reserve_photo_uploads` reads it under the existing advisory lock, so concurrent
requests cannot bypass the cap. To raise it later, an operator can run:

```sql
update public.photo_upload_capacity
set max_retained_photos = 1000
where singleton = true;
```

The database allows a future value up to 100,000. The application batch limit
remains 50 and admin action batches remain 24. Raising capacity does not require
a new upload architecture; capacity and provider budgets should be reviewed
before changing the row.

## Provider allowances and actual consumption

| Provider        | Published free allowance checked                                                                                                                                                                                                                                                                                                                                | What this app consumes                                                                                                                                                                                                                                                                           |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Cloudinary Free | 25 shared credits. Current documentation says one credit is 1,000 transformations, 1 GB current storage, or 1 GB image bandwidth. It notes that some CDN-in-front arrangements can be metered at 0.5 GB per bandwidth credit. Storage includes originals, cached derivatives, and applicable backups; transformation and bandwidth use a rolling 30-day window. | Stored originals, the small number of admin Cloudinary previews, direct admin original downloads, and Cloudinary-to-Vercel source fetches on cold/expired Next optimizer variants. No incoming/eager guest derivative is requested by app code.                                                  |
| Vercel Hobby    | 5,000 image transformations, 300,000 image-cache read units, 100,000 image-cache write units (each unit is 8 KB), 100 GB Fast Data Transfer, 10 GB Fast Origin Transfer, 1 million CDN requests, and 1 million function invocations on the current published plan.                                                                                              | Transformations occur on image cache misses/stale variants. Optimized bytes served to browsers use Fast Data Transfer. Optimizer/function responses to the CDN use Fast Origin Transfer. Image and page/API responses count as CDN requests; uncached API/page execution also invokes functions. |
| Supabase Free   | 500 MB database per project, 1 GB file storage, 5 GB uncached and 5 GB cached egress, and 50,000 monthly active users on current pricing.                                                                                                                                                                                                                       | Photo metadata and reservations only. No guest or page-image bytes are stored in Supabase. Cached public reads are served from Next's tagged Data Cache after the first query for a key. Admin queries use the authenticated browser client and RLS.                                             |

These are allowances, not readings. This repository cannot securely fetch all
provider account usage without privileged credentials and provider-specific
dashboard access. No account-usage widget or invented live metric was added.
Cloudinary's published default bandwidth rate is 1 GB per credit; the
0.5 GB sensitivity column below applies only if the account reports
origin/CDN-in-front metering.
Review Cloudinary Console usage/delivery reports, Vercel Usage by resource and
region, and Supabase project usage. Vercel's Hobby image optimizer returns HTTP
402 for a **new** optimization after its image quota is exhausted; cached
variants continue to work. The gallery now shows a readable in-place fallback
on image errors. It never responds to a 402 by loading full-resolution
Cloudinary originals to all visitors.

## Responsive delivery and caching

- `next.config.ts` keeps image quality at 75/85, WebP output, widths
  `320, 480, 640, 960, 1280, 1920, 3840`, and a 31-day minimum optimizer cache
  lifetime. The set provides 320/480/640 thumbnails, 960/1280/1920 lightbox
  variants, and 3840 for the large hero while avoiding the previous extra
  widths.
- Gallery cards use responsive `sizes`, lazy-load by default, and never request
  the max-resolution original. The lightbox requests an eager 100vw variant only
  after a guest opens a photo. Quality is 75; the hero stays quality 85.
- Public images use Next/Vercel once. No Cloudinary delivery transformation is
  stacked under `next/image` for public cards, lightboxes, hero, or page content.
  Admin guest previews are the exception: their authenticated route directly
  requests one Cloudinary 960/q75 derivative because Next's optimizer does not
  forward the admin cookie to a protected source.
- `src/lib/supabase/public.ts` caches anonymous published settings/page-image
  reads under `wedding-content` and approved photo reads under
  `wedding-gallery` for one hour. Those tags cache JSON/data responses, not
  image bytes. Public gallery pages request 24 photos at a time with a stable
  approved-time/id cursor. The gallery page no longer performs an unnecessary
  five-photo home-carousel query.
- The admin photo list uses authenticated React Query with 24-row pages and no
  public Data Cache. Supabase Storage is not used for photos.
- Vercel's image cache is a separate byte cache keyed by source URL, width,
  quality, and normalized accepted format. Its actual TTL is the larger of the
  31-day minimum and the source image's `Cache-Control` max age. A repeat can
  avoid Cloudinary source transfer and reprocessing. `revalidateTag`/
  `revalidatePath` invalidates data and route output, **not** Vercel optimized
  image files.
- Content replacements receive new Cloudinary public IDs, so newly rendered
  content uses new image URLs. Admin actions invalidate the public gallery tag
  and routes after committed status changes. Publishing/unpublishing invalidates
  both settings and gallery data because the photo RLS policy checks the
  published setting.
- Approving changes Cloudinary delivery type to public `upload`; rejecting
  moves it back to private `authenticated`. Deleting an approved photo first
  makes it private and commits `REJECTED`, invalidates public metadata, then
  destroys the file and removes the row. If deletion partially fails it remains
  hidden and is retryable. Bulk moderation invalidates once per batch.
- Cloudinary invalidation does not purge an already-created Vercel optimized
  image. After an approval/rejection/deletion, the database listing updates
  immediately; someone holding an old `/_next/image` URL may be able to fetch its
  cached bytes until its cache entry expires. Because the upstream Cloudinary
  `Cache-Control` max age can make the TTL longer than 31 days, a cached URL is
  not an immediate revocation mechanism. Do not put sensitive photographs in
  this public gallery. Immediate revocation would require a different private
  delivery design.
- An upload completion is now one database transaction: insert metadata and
  close its reservation together. Cleanup checks photo IDs and Cloudinary IDs
  before deleting a reservation's asset, protecting successful uploads from
  ambiguous network failures.

## Capacity calculator and estimates

Run `npm.cmd run images:estimate` for the complete CSV matrix or add filters,
for example:

```powershell
npm.cmd run images:estimate -- --photos=500 --visitors=1000 --original-mb=5 --profile=gallery-explorer
npm.cmd run images:estimate -- --json --photos=1000 --visitors=1000 --original-mb=10 --profile=deep-gallery
```

The script enumerates 100/350/500/1,000 photos, 50/100/250/500/1,000 visitors,
2/5/10 MB originals, and five profiles: first page, gallery explorer, deep
gallery, hypothetical/admin 1% original downloads, and hypothetical 5% original
downloads. It is a calculator, not an account-usage integration.
Visitor values represent visitors over the modeled billing window (roughly a
month), not simultaneous users or a latency/load test.

Assumptions in [`capacity-estimate.ts`](../src/lib/photos/capacity-estimate.ts):

- 80 KB per delivered thumbnail, 350 KB per lightbox, and 1.5 MB of other
  optimized site images per visitor. The home carousel's first five guest
  thumbnails are included in thumbnail traffic.
- Gallery explorer views 72 gallery thumbnails per visitor and opens 10% of
  viewed thumbnails. Deep gallery views all stored photos and opens 25%.
- Unique viewed images use a simple random-distribution estimate. Actual
  behavior may repeatedly favor the first gallery page; that usually improves
  cache reuse.
- Cold cache assumes 1.25 thumbnail widths and 1.5 lightbox widths per unique
  viewed photo. Each cold Vercel variant fetches a full Cloudinary source
  original. A real workload can have more or fewer width variants.
- Cloudinary storage assumes one 150 KB Cloudinary admin preview derivative per
  photo reviewed and 20 MB total Cloudinary page-image originals (five slots at
  4 MB each). Actual page images, backups, and existing account assets can
  change this substantially. The model does not assume public Cloudinary
  derivatives for the guest gallery.
- Cloudinary transformations count the one admin preview per photo. Cloudinary
  credits use the published 1 GB/credit bandwidth rate, with a separate
  conservative 0.5 GB/credit sensitivity for accounts subject to special
  origin/CDN-in-front metering.
- Vercel cold-cache writes and transforms estimate distinct optimized variants.
  Warm source delivery and warm transformation count are zero for already
  cached variants; visitor downloads still use Vercel Fast Data Transfer.
  Vercel cache-read units are an **upper bound** if every repeated image response
  had to be fetched again from the shared global image cache. Regional image
  cache hits do not consume global cache-read units, so use Vercel's actual
  regional dashboard values instead of this upper bound.
- Vercel Fast Origin Transfer models optimized image bytes returned from cold
  optimizer work to the CDN. Cloudinary source bytes are listed separately and
  are not charged to Vercel Fast Origin Transfer. Image delivery bytes to
  visitors are listed as Fast Data Transfer. There is no double charge to the
  same provider for the same leg.
- Supabase database size assumes roughly 4 KB per photo including reservation
  metadata and index overhead. Uncached egress models one 24-row query per
  gallery cursor page per one-hour cache period; repeated cached queries are
  zero Supabase egress in this model. The byte estimate is deliberately rounded
  and should be checked against project reports.
- Original downloads are currently admin-only. The 1% and 5% profiles are
  hypothetical direct Cloudinary downloads and are not a public guest feature.

Representative `gallery-explorer`, 5 MB original results from the calculator:

| Photos | Visitors | Cloudinary stored GB* | Cloudinary source delivery GB (cold) | Total Cloudinary credits (1 GB / 0.5 GB bandwidth metering) | Vercel image GB to clients | Vercel cold transforms / cache-write units | Supabase DB / uncached gallery egress |
| -----: | -------: | --------------------: | -----------------------------------: | ----------------------------------------------------------: | -------------------------: | -----------------------------------------: | ------------------------------------: |
|    350 |      100 |                  1.82 |                                 4.57 |                                                6.79 / 11.41 |                       1.04 |                               916 / 24,583 |                      1.4 MB / 0.16 MB |
|    350 |    1,000 |                  1.82 |                                 4.85 |                                                7.08 / 11.98 |                      10.36 |                               973 / 27,009 |                      1.4 MB / 0.16 MB |
|    500 |      100 |                  2.60 |                                 6.12 |                                                9.29 / 15.49 |                       1.04 |                             1,227 / 31,665 |                      2.0 MB / 0.23 MB |
|    500 |    1,000 |                  2.60 |                                 6.91 |                                               10.08 / 17.07 |                      10.36 |                             1,385 / 38,453 |                      2.0 MB / 0.23 MB |
|  1,000 |    1,000 |                  5.17 |                                13.79 |                                               20.11 / 34.04 |                      10.36 |                             2,760 / 76,571 |                      4.0 MB / 0.45 MB |

\*Includes modeled page originals and Cloudinary admin preview derivatives.
Cloudinary delivery also includes 40 MB of cold page-image source fetches (two
optimizer widths for five modeled 4 MB source images) and admin preview
deliveries; guest downloads are zero in these rows. Table values
are scenario estimates, not a forecast of the account's actual usage.

The calculator covers every combination of 100/350/500/1,000 photographs,
50/100/250/500/1,000 monthly visitors, and 2/5/10 MB originals. The table
shows selected low and high traffic points; use the CLI filters for other
combinations.

Original storage alone, before previews/backups/page content:

| Photos | 2 MB originals | 5 MB originals | 10 MB originals |
| -----: | -------------: | -------------: | --------------: |
|    100 |         0.2 GB |         0.5 GB |          1.0 GB |
|    350 |         0.7 GB |        1.75 GB |          3.5 GB |
|    500 |         1.0 GB |         2.5 GB |          5.0 GB |
|  1,000 |         2.0 GB |         5.0 GB |         10.0 GB |

### Limit recommendation

Keep the production database cap at **500** for the wedding. No real guest
uploads exist yet, so a measured guest-photo average is unavailable; this
recommendation uses the 2/5/10 MB scenarios and should be revisited after a
sanitized staged sample and a forecast of event traffic.

At 500 photos averaging 5 MB and 1,000 monthly gallery-explorer visitors, the
model estimates 2.60 GB stored in Cloudinary, 6.99 GB delivered by Cloudinary,
10.08 of 25 credits at the published 1 GB/credit rate, 10.36 GB delivered by
Vercel, 1,385 image transformations, and 38,453 of 100,000 cache-write units.
Modeled Supabase use is about 2 MB database and 0.23 MB uncached gallery
metadata egress. This scenario is within the published allowances; Cloudinary
source bandwidth and Vercel cache writes are the closest modeled limits.

At 1,000 photos averaging 5 MB and the same traffic, Cloudinary rises to 5.17
GB stored and 20.11 credits (about 80% of Free), while Vercel cache writes
reach 76,571 units (about 77%). At 10 MB average, 1,000 originals plus modeled
previews/page images need 10.17 GB current Cloudinary storage and estimated
Cloudinary use reaches 38.85 credits, above Free. Cloudinary is the first
likely bottleneck when increasing the photo count or original size. The
modeled 1,000-photo deep-gallery/1,000-visitor case uses about 169 GB Fast Data
Transfer and 1.257 million CDN requests, exceeding Vercel's corresponding
allowances; gallery-explorer traffic remains below those two limits. If
Cloudinary reports the special 0.5 GB/credit bandwidth rate, 500 photos at a
10 MB average and 1,000 gallery-explorer visitors estimate 33.32 credits, above
Free. Cache-read units are a
conservative model upper bound; the Vercel dashboard is needed to determine
actual regional/global cache usage.

For 350 photos averaging 5 MB and 1,000 gallery-explorer visitors, the model
estimates 7.08 Cloudinary credits at the published rate, 10.36 GB Vercel image
delivery, 973 transformations, and 27,009 cache writes. This is a reasonable
staging-sized capacity target under these assumptions, not a guarantee. A
500-photo production limit leaves more headroom for existing Cloudinary
assets, backups, larger-than-average originals, and event-day traffic than
raising the cap to 1,000 before those measurements exist. No visitor count is
guaranteed.

For a 500-photo library averaging 5 MB, the modeled `gallery-explorer` range
from 50 to 1,000 monthly visitors stays below Cloudinary's 25 credits under
both modeled bandwidth rates, and below Vercel's transformation, cache-write,
Fast Data Transfer, Fast Origin Transfer, and request allowances. The
conservative upper bound for Vercel global cache reads is below 300,000 through
250 visitors, then rises to about 502,000 at 500 and 1.04 million at 1,000.
Because Vercel bills only qualifying global cache reads and not regional
image-cache hits, treat 50–250 as the conservative modeled range and 500–1,000
as conditional on the deployed cache-read dashboard. For 1,000 photos averaging
5 MB, even 50 monthly visitors use about 23.63 credits under the conservative
bandwidth sensitivity; at 100 visitors that sensitivity reaches about 27.12
credits. The 1,000-photo cap therefore has too little room for account assets
or uncertainty to recommend before real measurements.

## 350-photo staging test

The repeatable loader is [`gallery-load.mjs`](../scripts/gallery-load.mjs). It
reuses one local stock fixture to create uniquely named Cloudinary assets and
database rows. These are test fixtures, not 350 manually sourced photographs.
The script uses the real reservation, signed Cloudinary upload, completion, and
optional moderation APIs. It defaults to a dry run, allows exact staging
hostnames only, uses 50-file upload batches, rotates four device cookies to stay
within the 100-reservation-per-device hourly limit, uses four uploads in flight,
retries transient errors at most twice, and saves an ignored manifest under
`.gallery-load-tests/`.

Use separate staging Vercel, Supabase, and Cloudinary projects if available.
Set staging Cloudinary to `CLOUDINARY_GUEST_PHOTO_FOLDER=wedding/guest-test`
and set the loader's expected folder to the same value. A folder in the
production Cloudinary project does **not** isolate the production quota. Do not
run a large batch against production; the loader blocks it unless a production
host is explicitly allowlisted, `--allow-production` is supplied, and the
operator types a confirmation.

PowerShell setup for staging:

```powershell
$env:GALLERY_TEST_URL = "https://your-staging-host.example"
$env:GALLERY_TEST_STAGING_HOSTS = "your-staging-host.example"
$env:GALLERY_TEST_CLOUDINARY_FOLDER = "wedding/guest-test"
$env:GALLERY_TEST_ADMIN_COOKIE = "<staging admin Cookie header>"
npm.cmd run gallery:load -- seed --count=350
npm.cmd run gallery:load -- seed --count=350 --apply --approve
```

By default the script reuses the repository's 288 KB stock JPEG fixture.
For a measured upload sample, point `GALLERY_TEST_FIXTURE` at a sanitized
representative JPEG, PNG, or WebP file up to 10 MB. Start with 5–10 such files
to measure Cloudinary storage and transfer deltas before deciding whether to
seed all 350 records with that file. The fixture bytes are uploaded unchanged.

The first command is dry-run. The second uploads and approves through the real
admin endpoint. Keep the staging admin cookie in a local environment variable;
do not commit or paste it into logs. If `--approve` is omitted, photographs
remain pending for manual moderation. To clean only this run, first preview the
manifest and then apply cleanup:

```powershell
npm.cmd run gallery:load -- cleanup --manifest=.gallery-load-tests/<run-id>.json
npm.cmd run gallery:load -- cleanup --manifest=.gallery-load-tests/<run-id>.json --apply
```

Cleanup checks the exact staging origin, folder/id pairing, run-specific
filename prefix, and manifest UUIDs, then uses the admin bulk-delete route. It
does not issue broad Cloudinary folder deletions or delete unrelated rows. If a
run fails after reservation but before completion, the upload reservation
expires in 30 minutes and the next upload request opportunistically cleans it;
review the staging Cloudinary folder before deleting a test project.

Recommended staging checks with 350 rows:

1. Upload a small sample and one near-limit file; verify type, bytes,
   dimensions, EXIF orientation, original pixel dimensions, and byte-for-byte
   original download. Try fake MIME metadata, an unsupported format, a
   corrupted image, and dimensions above 8192.
2. Approve/reject/delete individual and bulk batches. Confirm the gallery's
   first page and cursor pages update without redeploy. Check admin preview and
   original download with a logged-in admin; unauthenticated routes must deny.
3. Load all pages through 350. Confirm no more than 24 database rows per page,
   card `currentSrc` widths are responsive, the lightbox requests a larger
   variant only when opened, and the original download endpoint is only used
   after an explicit admin click.
4. Replace a page image and change publication visibility. Confirm new source
   URLs appear and old public metadata stops returning. An old Vercel image URL
   can remain cached until expiry as documented above.
5. Record Cloudinary storage, transformation, and bandwidth reports before and
   after the sample, plus Vercel transforms/read/write/Fast Data/Fast Origin/CDN
   requests and Supabase database/egress. Do not infer usage from records alone.
6. For 350 browser entries, compare first and repeat gallery loads. In the
   browser Network panel, filter `/_next/image` for Vercel variants and
   `res.cloudinary.com` for direct admin preview/download paths. Inspect
   transferred bytes, `Content-Type`, dimensions, `Cache-Control`, and
   `x-vercel-cache` where present. Use Disable cache for the first request, then
   repeat the identical URL with browser cache enabled and disabled to separate
   browser and CDN hits.

The repository tests cover upload validation, provider metadata validation,
responsive gallery loading/failure, the calculator, and database cap semantics.
The pgTAP database test is added but was not executed locally because the
Supabase CLI is not installed and no isolated database is configured. After
applying the migration to a local Supabase stack, run `supabase start` and
`supabase test db`. These checks do not replace a real staged 350-photo
provider run. No provider quota was consumed during local verification.

## Chrome DevTools bandwidth check

1. Open the deployed staging page, open DevTools **Network**, enable **Disable
   cache** for the cold pass, and reload. Filter by `/_next/image` to see
   optimized Vercel image requests. Filter by `res.cloudinary.com` to isolate
   direct Cloudinary requests such as admin previews/downloads. Approved public
   gallery photos should normally appear under `/_next/image`, not as full
   Cloudinary browser requests.
2. Select a request and read **Transferred** and **Resource size**. Transferred
   is the network amount; resource size is decoded/response size. Record the
   request URL's `w` and `q`, response `Content-Type`, response image dimensions
   in the Preview pane, and cache headers. `image/webp` should be the normal
   optimized response format.
3. Open a card in the gallery. Its lightbox should request a larger `w` only
   after opening. Download originals only through the explicit admin download
   action; a direct Cloudinary attachment request is Cloudinary bandwidth.
4. Repeat the exact `/_next/image?...` URL with browser caching enabled, then
   disable browser cache and repeat. A browser-memory/disk hit makes no network
   transfer; a CDN hit still transfers bytes to the browser but should avoid a
   new optimizer transformation and Cloudinary source fetch. Check
   `x-vercel-cache` when available; `HIT`/`MISS` describe CDN behavior, not
   whether DevTools' local browser cache served the response.
5. Compare actual response size to displayed CSS width and device-pixel ratio.
   A small thumbnail receiving a width near 3840, a `/_next/image` request for
   every gallery card before scrolling, or a public direct Cloudinary original
   request is a signal to investigate `sizes`, lazy loading, or the source path.

DevTools can measure browser-visible requests, bytes, headers, formats, and
dimensions. It cannot establish Cloudinary's billable bandwidth, current stored
derivative/backups, Vercel image cache units/region hits, or Supabase egress. Use
provider dashboards for those values. Local development cache behavior is not
proof of deployed Vercel quota usage.

## Operator release checklist

- Apply `20261207000100_configure_guest_photo_capacity_and_finalize_uploads.sql`
  in both staging and production before deploying the code.
- Keep the database cap row at 500. Raise only after measuring actual originals,
  the derived preview storage, and cold-cache source bandwidth.
- Set Cloudinary account max upload size to 10 MB. Verify actual format,
  backup policy, default upload preset, and absence of incoming/eager guest
  transformations. Configure the staging folder/environment separately.
- Keep `CLOUDINARY_GUEST_PHOTO_FOLDER=wedding/guest` in production. For staging,
  set a staging folder and, preferably, a separate Cloudinary environment.
- Check Cloudinary usage/delivery reports and Vercel usage at 70% and 80% of
  relevant allowances during the wedding month. Supabase database size and
  egress are expected to remain small, but verify the project dashboard.
- Recheck dashboard plan/limits close to the event; provider allowances and
  dashboard metrics can change. No automated privileged quota polling was added.
- Test one approved and one rejected photo on a deployed preview, including the
  old image URL behavior, before the wedding. Avoid mutating real public content
  during a test.

## References

- [Cloudinary billing, credits, storage, and rolling usage](https://cloudinary.com/documentation/billing_and_plans)
- [Cloudinary Upload API and allowed formats](https://cloudinary.com/documentation/image_upload_api_reference)
- [Cloudinary upload preset behavior](https://cloudinary.com/documentation/upload_presets)
- [Cloudinary upload-size limits](https://cloudinary.com/documentation/upload_widget_reference)
- [Vercel image optimization usage and 402 behavior](https://vercel.com/docs/image-optimization/limits-and-pricing)
- [Vercel pricing and Hobby allowances](https://vercel.com/pricing)
- [Vercel image caching behavior](https://vercel.com/docs/image-optimization)
- [Supabase Free pricing](https://supabase.com/pricing)
- [Supabase egress usage](https://supabase.com/docs/guides/platform/manage-your-usage/egress)
- [Supabase database testing with pgTAP](https://supabase.com/docs/guides/database/testing)
