<!-- Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0. -->
<!--
  The "Tools the figures assume" section (SPEC §3.1 item 8): the reference's section,
  kept as content. Rendered by site/src/shell/content.ts. No prices here.
-->

# Tools the figures assume

None of the savings on this page require a researcher to classify data. They do require a few things to be in place.

### Reading archives in place

- [lith](https://github.com/scttfrdmn/lith) mounts an S3 bucket, or a CargoShip archive through its manifest, as a read-only POSIX filesystem. Metadata is served from a local index with no S3 requests; data is fetched by byte range with prefetch, so a region query on an indexed BAM or a one-month Zarr slice reads only the bytes it needs. In its published benchmarks it is cheaper and faster than staging data onto EBS or NVMe first, at every fan-out width tested. It is what makes the working-set reads on this page possible against packed archives in Glacier Instant Retrieval.
- Formats with an internal index keep working after packing: CRAM and BAM with .bai/.crai, Zarr v3 shards, HDF5/NetCDF-4 with chunk indexes, bgzipped VCF with tabix. CRAM is roughly a third to a half the size of BAM for the same reads, which is a saving before any storage class is chosen.

### Packing and lifecycle

- [CargoShip](https://cargoship.app/) packs directory trees into tar.zst archives with a manifest (see the feature list under Rates and assumptions). The same arithmetic holds for any packer that writes large objects with an index, including tar plus a file list, Zarr sharding or WebDataset shards; the saving comes from the object size and compression, not the tool.
- S3 Lifecycle rules do the aging: transition the archive prefix to Deep Archive, expire derived prefixes at their age, expire noncurrent versions and abort incomplete multipart uploads. Intelligent-Tiering's opt-in archive tiers do the same for loose files with no rule.
- Moving a backlog in: [s5cmd](https://github.com/peak/s5cmd) or [rclone](https://rclone.org/) for loose copies (s5cmd was about 3× the tuned AWS CLI and 15× rclone in lith's tests), Globus for campus transfers with the egress waiver's NREN routing, and AWS Snowball-class devices above a few hundred TB where the campus link would take weeks.

<!-- column -->

### Knowing what can be recomputed

- The keep-or-recompute rule needs each result to carry its inputs, container digest, resource-hours and output size. Workflow engines already record these; [spore.host](https://spore.host/)'s spawn pipeline and its Nextflow and Snakemake adapters can write them as object tags, so a lifecycle rule can act on them.
- Without pinned code and environment, nothing is recomputable and every result is raw data. Containers from the lab's own registry, or a captured module stack, are the prerequisite.

### Measuring instead of guessing

- S3 Storage Lens and S3 Inventory report bytes by storage class and object age for free at the bucket level; S3 server access logs or CloudTrail data events give the actual read-back rate. One month of either replaces the reuse assumptions on this page with a lab's own numbers.
- `cargoship estimate --real-time-pricing` and the AWS Price List API price a directory at current rates. This page's rates come from the Price List with each offer's publication date; in [its repository](https://github.com/scttfrdmn/lading), `npm run rates` regenerates them, and a weekly workflow opens a pull request when one changes.
- AWS Cost Explorer with a cost-allocation tag per project shows the real bill against this estimate from the first month.

### Keeping the bill bounded

- AWS Budgets with alerts at a share of the expected figure; CargoShip's per-project cost and volume budgets, which block uploads over the cap; and a storage control plane such as Plimsoll for per-group quotas on an S3 proxy.
- For published datasets, the AWS Open Data Sponsorship Program covers storage, which removes the hold-period cost for data a lab will share.
