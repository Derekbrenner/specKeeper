# AssetForge and SpecKeeper · Deployment proposal

**Decision for the pilot** — Give users one place to install and update both tools, with separate workspaces. Ship the SpecKeeper UI inside its local package. Keep the current AssetForge service running unchanged. Add a hosted SpecKeeper service only when someone needs access away from the machine that owns the repository.

This proposal applies from delivery gate 4. Gates 1 to 3 ship a CLI and a bundled loopback workspace with no database, login-time service or launcher. The PostgreSQL and pg-boss details below describe the draft 0.6 design and need revision before use.

## What already exists

Repository review of asset-forge at 86bcad0. The runbook records a deployment on November 29, 2026. Live AWS configuration, capacity and billing were not checked.

| Evidence in AssetForge | Implication |
|---|---|
| apps/studio/package.json and apps/api/package.json | Match React, Vite, Tailwind, Zod and Fastify. Reuse visual components without pulling in the 3D viewer or terminal. |
| scripts/pack-operator.ts and infra/README.md | Follow the operator’s versioned npm tarball and release manifest pattern. Give each tool its own version and rollback. |
| packages/platform/src/index.ts | Logging and usage reporting are candidates for shared interfaces. Tenant credentials, asset plans, blobs and admin statistics have product dependencies. Keep the full package out of the local pilot. |
| infra/forge-ec2.yml | Forge owns ports 80 and 443. Its startup script regenerates routing. A manual second site on the host could disappear during a restart. |
| .github/workflows/deploy.yml | The API, worker, Studio and sandbox share one release tag and restart procedure. Adding SpecKeeper to that matrix would couple unrelated releases. |
| infra/README.md, “As deployed” | The recorded t4g.small has 2 GB RAM and about 830 MB idle use. The shared massx-central PostgreSQL instance has 79 connections total and an alarm above 60. Neither number establishes peak headroom. |

## First release

    Shared setup page or launcher
      ├── AssetForge Studio at asset.t27.us
      │     └── Existing API, worker and optional local operator
      └── SpecKeeper on loopback
            ├── Bundled browser UI and local API
            └── Worker, local PostgreSQL with pg-boss, selected sessions and repository specs/

1. Keep separate repositories. Build a versioned SpecKeeper package containing the CLI, browser build and worker. Include a Docker Compose definition with a persistent PostgreSQL volume. Verify setup without Forge credentials or a running AssetForge operator.
2. Reuse the publication workflow with separate release manifests and permissions. The current operator CDN path is public. Use it only for intentionally public builds. Keep private pilot packages local or in restricted storage. Never put project data in release artifacts.
3. Add a common setup screen with independent install, launch, update and health actions. Each app remains independently usable. A local launcher opens the SpecKeeper browser session. A hosted page may offer setup instructions but gets no automatic repository access.
4. Share navigation, theme, status indicators and review controls. Keep the asset viewer and the spec inbox separate. Extract a small shared UI package once both apps use the components.
5. Keep repository access and approval inside SpecKeeper. Its worker cannot accept general terminal jobs. Do not reuse Forge operator keys for repository writes. AssetForge outages must leave offline review and apply functional.

## If a hosted reader becomes useful

Start with a separate site such as **spec.t27.us** for setup and documentation. Static hosting can avoid changes to the Forge server. A private reader requires authenticated access and a distinct, optional publication action. Preview exactly which approved documents will leave the machine. Keep raw events, local paths, pending proposals and evidence private. A local purge does not delete previously published copies, so provide separate unpublish controls before enabling publication.

For a dynamic reader on the same EC2 instance, first measure memory, swap, CPU credits, request latency and database connections during busy asset jobs. If capacity permits, move Caddy ownership into a shared edge configuration with persistent certificate data and independent upstreams. Rehearse both routes and rollback before switching traffic. Use a separate Compose project, resource limits, image tags, SSM namespace, release workflow and restart command for SpecKeeper. Keep extraction local. A host failure still affects both sites.

For hosted processing, provision a dedicated speckeeper database and restricted role on the shared RDS instance after checking aggregate connection demand, including both Drizzle and pg-boss pools. Keep separate migrations and backups with a tested product-level restore. If headroom is insufficient, move the new service to separate compute or storage while keeping the same release conventions. Defer shared login until both apps need hosted accounts.

## Local database lifecycle

Bind the Compose database to loopback and keep its data in a dedicated named volume. Use separate credentials and a separate Compose project from AssetForge. Check database readiness, apply versioned Drizzle migrations once, initialize the pg-boss schema and then start consumers. On a login before Docker is ready, show a waiting state and retry with bounded backoff. Never reset a volume to recover from startup failure.

Stop PostgreSQL with a job pending, restart with the same volume and verify exactly one visible result. Repeat with an interrupted write and verify recovery from the journal. Stop the database again and verify file-only validation on a clean clone.

## First integration for Mass Expansion

Let the developer map a local repository to an AssetForge game and attach a pinned asset version to a rule as a reference. For example, the laser rule can link to the beam visual under review. A newer visual version may prompt inspection. It supplies no proof of damage timing and cannot change the approved rule. Store the reference in optional metadata so offline validation still works.

## Acceptance checks

- Install only SpecKeeper, disconnect the network and complete the weapon fixture.
- Update or roll back either package without a restart or data migration in the other.
- Stop the Forge operator during review. Confirm the current patch can still be approved and applied.
- Inspect release contents for fixture secrets, session files and local databases. Fail publication if present.
- Before co-hosting, rehearse a Forge restart, a failed SpecKeeper deploy and peak load. Both hostnames must retain their routes, and a failed release must leave the other app serving traffic.

## Background worker deployment

The [job contract](specs/later/jobs.md) applies to both deployment models. Ship only the local implementation in v1.

| Decision | Local v1 | Optional hosted service |
|---|---|---|
| Runtime | Node.js user service, macOS launchd at login if enabled | Independent Node.js worker container on AWS |
| Durable queue | pg-boss on local PostgreSQL via Docker Compose | pg-boss on PostgreSQL, following AssetForge’s worker pattern |
| Inputs | Selected sessions and local Git refs | Explicitly authorized remote sources such as a GitHub integration |
| Availability | Catch up after sleep or login | Can process remote events while the developer machine is offline |
| Permissions | Local project policy and review | Separate service credentials, queue namespace and database role |

Use one pg-boss implementation and one set of Drizzle migrations in both environments. Run the same recovery tests before enabling hosted processing. Assign one execution location per source. Local data does not automatically migrate to a hosted queue.

A future T27 Operator can manage installation, updates and health for both apps. Keep SpecKeeper and AssetForge in separate processes with separate permissions. Verify that stopping either leaves the other processing jobs.
