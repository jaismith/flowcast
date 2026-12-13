# flowcast serving

The production backend: live forecasts, lazy wakes, the visit/status API and the per-site JSON the page reads.
Design: the project's `production-architecture.md`; data contract: [`schema/`](schema/README.md).

## Pieces (stack `flowcast-serve`, `infra-v2/lib/serving.ts`)

| Piece | What it does |
|---|---|
| CloudFront (one distribution) | `/` and page routes from the site bucket (SPA rewrite `web/deploy/spa-rewrite.js`), `/data/*` from the data bucket, `/api/*` to the API function |
| `flowcast-serve-api` | `POST /api/visit`, `GET /api/status`: snooze window, visit cap, wake runs |
| `flowcast-forecast` (container, arm64) | Forecast runs (`forecast.py`) for cycles and wakes; daily SNODAS |
| `flowcast-serve-ops` | Cycles at 01:30/07:30/13:30/19:30 UTC; hourly light build (live.json, sites.json); daily gauge catalog |
| `flowcast-control` (DynamoDB) | Per-site state and per-run locks (`control.py`) |
| Lake `models/` | Model registry: `production.json` points at flow / temp / snow versions |

## Forecast outbound TLS

The arm64 image uses [Amazon Linux 2023.12+ `DEFAULT:PQ`](https://docs.aws.amazon.com/sdkref/latest/guide/pqtls-details.html)
with Python linked to OpenSSL 3.5+. This offers X25519MLKEM768 first for TLS 1.3 and keeps classical fallback.
From the repo root, `docker build --pull --platform linux/arm64 -f serving/Dockerfile .` uses BuildKit to check
Requests and unsigned boto3 S3 against certificate-verified, loopback-only TLS 1.3 servers restricted to
X25519MLKEM768 and X25519 separately. The test tools and temporary key are not shipped.

This does not verify live peers, Icechunk's native S3 client, or the separate zip Lambdas. After rollout,
check `tlsDetails.keyExchange` on direct forecast calls in CloudTrail where recorded (S3 data events must
be enabled); a missing field is inconclusive. SSM calls KMS on the function's behalf, so that KMS event
does not establish the function's TLS group. Roll back by restoring the previous forecast image digest.

## Deploy

```bash
serving/deploy.sh            # cdk deploy flowcast-serve; prints the site bucket and distribution id
```

The page is deployed by the web app's own script (PR #65) into the site bucket; previews go under
`/preview/<name>/` and are routed by the same CloudFront Function.

## Operate

```bash
export LAKE_URI=s3://flowcast-v2-lake-<account>-<region> DATA_BUCKET=flowcast-data-<account>-<region>
flowcast-serve promote flow --version <v> --runs s3://…/runs/<seed> … --cube <training cube> --calibration <dir>
flowcast-serve activate --flow <v>               # swap models (takes effect at the next run); `history` lists pointers
flowcast-serve check-gauges                      # exit 1 if production's outflow/temperature gauge lists differ from training
flowcast-serve rebuild-gauges flow --from <v> --version <v2>   # same weights, outflows.json rebuilt from the cube
flowcast-serve onboard --plans … --meta … --hrus …   # per-basin weights, HRUs, NWPS stages
flowcast-serve build-static --cube … --meta …        # static.json: geometry, watershed, climatology, rated flood flows
flowcast-serve build-index --selection selection.parquet
flowcast-serve run --sites callicoon --issue 2026100412   # one forecast in this process
flowcast-serve alerts --site callicoon --delta 1          # alerts hook: +1/-1 subscription (always-on while > 0)
flowcast-serve parity-model … / parity-extract …          # gates 1-2 on validation years
```

`build-static` and `build-eligibility` call the USGS API many times and share its 1,000-requests-an-hour key with
production; run them with few workers.

## Cutover: flowcast.jaismith.dev → this distribution

`jaismith.dev` is on Google Cloud DNS; `flowcast.jaismith.dev` is delegated to Route 53 zone `Z00918051TLG71S4M4AE4`
in this account, so nothing outside AWS changes. The legacy `flowcast-stack` owns the apex A/AAAA records and the
alias on its distribution `ESJI535VZAHH6`, and CloudFront allows an alias on one distribution only.

1. Publish the page at the root: `web/scripts/deploy.sh` (it then serves at `https://<distribution>/`).
2. Remove `flowcast.jaismith.dev` from `ESJI535VZAHH6` (aliases → none, viewer certificate → CloudFront default) and
   wait until it is `Deployed`. The old site is unreachable from here until step 4.
3. `serving/deploy.sh` with `serveDomain: true` (cdk.json): this distribution gets the alias and the stack's own
   certificate.
4. Repoint the apex `A` and `AAAA` records to this distribution with the Route 53 API (UPSERT, alias target
   `Z2FDTNDATAQYW2`). They stay legacy-stack resources until that stack is gone (`serveApexRecords` stays false).

Rollback (until 2026-10-22, when `flowcast-stack` and that distribution were deleted): UPSERT the records back to
`d28medqzzk289m.cloudfront.net`, deploy with `serveDomain: false`, and restore the alias and certificate `74077662-…`
on `ESJI535VZAHH6`.

## Apex records

`flowcast-stack` was deleted on 2026-10-22 after its two apex records were set to `DeletionPolicy: Retain`, so the A
and AAAA aliases to this distribution outlived it, outside any stack. `serveApexRecords: true` gives them to this stack
(with `Retain`, so they survive this stack too). A plain deploy fails on the existing records; adopt them once with an
import, which changes nothing in DNS:

```sh
cd infra-v2
npx cdk import flowcast-serve --resource-mapping-inline '{
  "ApexACFD474A9":    {"Name": "flowcast.jaismith.dev.", "HostedZoneId": "Z00918051TLG71S4M4AE4", "Type": "A",    "SetIdentifier": ""},
  "ApexAaaaB007CDD0": {"Name": "flowcast.jaismith.dev.", "HostedZoneId": "Z00918051TLG71S4M4AE4", "Type": "AAAA", "SetIdentifier": ""}}'
```

The import must be the only change: run it from the commit that turns `serveApexRecords` on, before any other deploy.
Afterwards `serving/deploy.sh` works as usual. Don't delete and recreate the records instead: the zone's SOA lets
resolvers cache the gap for 15 minutes.
