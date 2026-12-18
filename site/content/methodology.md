<!-- Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0. -->
<!--
  The "Rates and assumptions" section (SPEC §3.1 item 7), from the reference's sheet.
  Rendered by site/src/shell/content.ts; tokens and tables come from
  site/src/storage/assumptions.ts. Every price is a {{token}} filled from
  rates/us-east-1.json (CLAUDE.md rule 2): never type a dollar figure here, the
  content test fails on one.
-->

# Rates and assumptions

Everything the page's models use. Prices are list prices from the Price List offers named below and will drift; Spot prices move by the hour, and the Spot figures are a dated snapshot.

### S3 storage

{{block:s3-table}}

The list-price estimate, the dashed line, is the usual back-of-envelope figure. It takes the final size, with its duplicates, at the Standard list price for every month of the period, and with a second copy it adds that copy in Deep Archive on the final size. It holds storage alone: no requests, monitoring or retrievals. Neither file size nor how the data is read moves it; both move every other approach through object counts and reads.

### Compute

{{block:ec2-table}}

Weight is the on-demand price relative to one Graviton4 vCPU-hour. GPU prices include the instance's CPUs and memory.

### CargoShip features the archive path relies on

- `upload --storage-class GLACIER_IR` writes new archives straight to Glacier Instant Retrieval; the model uses {{chunkMB}} chunks, the `create upload` default.
- `upload --auto-tier --tier-strategy tier-aware` groups files by age at upload and assigns a class per chunk: untouched for 180+ days to Deep Archive, 90 to 180 days to Glacier, newer to Standard. The model sends the cold share of migrated data to Deep Archive and the rest to Glacier Instant Retrieval.
- `lifecycle` applies an aging ladder to the archive prefix (its `archive-optimization` template reaches Deep Archive at 365 days) and aborts incomplete multipart uploads.
- `restore` reads only the byte ranges of the files requested, using per-file offsets in the manifest; `--dry-run` prices a restore first and `--max-restore-cost` aborts one over a limit. Deep Archive restores run through its expedited, standard or bulk tiers.
- `budget set` caps cost and volume per project and blocks uploads that would exceed either; `alerts` sends warnings by webhook, CloudWatch, email or Slack.
- `estimate --real-time-pricing` prices a directory from the AWS Pricing API before anything is uploaded; `--show-comparison` contrasts one object per file with chunked archives.
- Not modeled: `--enable-dedup` (the project reports 10 to 30% on redundant datasets), `sync` for incremental uploads, and `cost report` for funder reporting.

### Fixed equivalents and bands

- C is an approach's total over the whole period, active years plus hold. The flat annual budget is C ÷ years. Per TB-year at peak is C ÷ (peak TB × years): capacity bought for the peak and held throughout. Per TB-year stored is C ÷ TB-years stored, which is what a campus rate on stored bytes charges. The upfront equivalent is the present value of the monthly bills at the discount rate, and equals C at 0%.
- Every uncertain input carries a lax (low-cost), base and conservative value. A domain preset may set a range with its source; otherwise the default rules apply and are labelled illustrative: data volumes −20% to +50%, growth up to +15 points, the cold share ±10 points, restores ×0.5 to ×3, working-set reads ×0.5 to ×2, compression ±10% (never below 1 : 1), the deleted share down to half, expiry up to twice as long, duplicates up to +20 points, and file size one step either way. Deep Archive age has no default range.
- S3 list prices change by a drawn percentage a year, the same for every lab in a draw: from no change (none since December 2016) to the 20-year average fall. Every S3 line in year n costs (1 + change)^(n − 1) times its year-1 rate; the campus rate does not move.
- The band takes 8,192 scrambled Sobol' draws from a seed. Each input is drawn from a triangle on its three values; file size and Deep Archive age, which take set values, are drawn from their three points with weights ¼, ½, ¼, as is the on-prem second copy. The band runs from the 10th to the 90th percentile at 80% confidence and the 5th to the 95th at 90%. The base figure is the run at the inputs as entered, and the median is shown beside it.
- The envelope puts every input at once at whichever of its three values costs most when that input moves alone. It is a labelled worst case, not a confidence level. The tornado shows how far each input alone moves the figure, largest first, so the first row is the one worth measuring first.

<!-- column -->

### Storage model

- Twelve equal months a year. New data arrives evenly. Nothing is deleted except derived data at its expiry age.
- Standard and the Intelligent-Tiering Frequent tier use the volume tiers: {{std@1}} per GB-month for the first {{tier2}}, {{std@2}} for the next {{tier2to3}}, {{std@3}} above {{tier3}}. Without the enterprise-account option, tiers are applied to this lab's bytes alone.
- Intelligent-Tiering moves an object to Infrequent Access after 30 days without access and to Archive Instant Access after 90. The opt-in archive tiers are off, so everything is readable in milliseconds. Migrated data enters at the Frequent tier whatever its real age.
- Reading a cold Intelligent-Tiering object returns it to Frequent Access for 30 days and Infrequent Access for 60. That costs about {{rewarm}} per GB read and carries no retrieval fee.
- Objects under 128 KB in Intelligent-Tiering are billed at the Standard rate with no monitoring fee.
- Read-backs apply to data older than 90 days, spread evenly through the year. From Glacier Instant Retrieval they cost {{girRet}} per GB of stored bytes read; from Deep Archive {{daRet}} per GB at the standard restore tier, ignoring the temporary restored copy.
- Derived data expires at the same age under every billed approach. The expiry slider starts at 3 months because Glacier Instant Retrieval bills a 90-day minimum. Deep Archive early-deletion charges are not modeled.
- Each object in Deep Archive carries 40 KB of overhead, billed as 32 KB at the Deep Archive rate and 8 KB at the S3 Standard rate. The model charges it on every chunk the archive path moves to Deep Archive, and on every object in a second copy: each file under Standard and Intelligent-Tiering, each chunk under the archive path. At {{chunkMB}} chunks it is small; on a second copy of many small files it is not. The one lifecycle transition request per chunk ({{toDa*1000}} per 1,000) is left out.
- Upload requests: {{putStd*1000}} per 1,000 for Standard and {{putIt*1000}} for Intelligent-Tiering, {{putGir*1000}} per 1,000 for Glacier Instant Retrieval. GET requests ({{getStd*1000}} per 1,000) are left out; for the working-set case, one GET per 100 MB file adds about {{getPerTB100MB}} per TB read.
- Working set reads: a share of all stored data read in full N times a year by compute, in place. Standard bills nothing. Intelligent-Tiering re-warms each read object for 90 days (about {{rewarm}} per GB per read), capped at the cost of keeping it in Frequent Access all year. The archive path bills {{girRet}} per GB of Glacier Instant Retrieval bytes read; data already in Deep Archive is treated as outside the working set.
- Duplicates and versions add bytes to the loose-file paths only; packed archives are assumed deduplicated.
- The second-copy option adds Deep Archive storage in US West (Oregon), {{replicaDa}} per GB-month, for the non-derived share under every approach, plus one inter-Region transfer at {{xfer}} per GB. Its per-object overhead's 8 KB is priced at US West (Oregon) Standard, {{replicaStd}} per GB-month. Replication PUT requests are left out.
- Discounts: the EDP and private-pricing percentages are applied to every S3 line in sequence. The enterprise-account option bills Standard and the Frequent tier at the top volume tier from the first byte, because S3 volume tiers are computed across the payer account.
- Egress is free for a university enrolled in the Global Data Egress Waiver. The waiver is capped at 15% of monthly AWS spend.
- The campus comparison multiplies the rate by stored volume, month by month. It does not add a second copy, hardware refresh or staff time; the on-prem build-up does.
- Not included: GET and LIST request fees, taxes, and any negotiated discount beyond the two entered.

### Storage classes left out

- **Standard-IA** ({{sia}} per GB-month, {{iaRet}} per GB retrieval, 30-day minimum). Intelligent-Tiering's Infrequent Access tier charges {{ia}} with no retrieval fee and no minimum, so for data nobody has classified it is never the cheaper choice.
- **One Zone-IA** ({{zia}} per GB-month, {{ziaRet}} per GB retrieval, single Availability Zone). It is {{ziaOverGir}} times the price of Glacier Instant Retrieval, which also returns data in milliseconds, and beats it only for data read back more than about {{ziaReads}} times a year. Because a single-AZ loss is unrecoverable, it suits a second copy of data held elsewhere, which is not what this page models.
- **Express One Zone** ({{xz}} per GB-month). A working set for latency-bound compute, emptied when the job ends. It belongs in a compute-cost model, not a storage one.
- **Glacier Flexible Retrieval** ({{gfr}} per GB-month, restores in minutes to hours, bulk restores at {{gfrRetBulk}}). It saves {{gfrSaving}} against Glacier Instant Retrieval in exchange for restore latency, and anything that can wait hours costs {{daShareOfGfr}} as much in Deep Archive. Its remaining case is a planned bulk restore of a large archive at no retrieval charge. CargoShip's lifecycle templates use it as the 90-day step on the way to Deep Archive; the path modeled here goes straight to Glacier Instant Retrieval instead.
- **Intelligent-Tiering Archive Access and Deep Archive Access** (opt-in, {{itAa}} and {{itDaa}} per GB-month). These do for loose files what the Deep Archive lifecycle option does for archives, with no decision beyond enabling them, at the cost of hours of restore latency on any object touched. They are left off here so that every Intelligent-Tiering figure is for data readable in milliseconds. With them on, the archive path's remaining advantages are age-at-upload tiering, compression and the object count, not access to Deep Archive itself.
- **Reduced Redundancy** is priced above Standard and has no use.

### Recompute model

- Recompute cost is resource-hours times the hourly price. It leaves out reading the inputs back (about {{girRet*1024}} per TB from Glacier Instant Retrieval), waiting time, and staff effort.
- Recomputing assumes the inputs still exist and the pipeline still runs. Without pinned code and environment, treat the result as irreplaceable.
- Data that cannot be regenerated, such as instrument and sensor readings, is outside this rule and is kept.
- Glacier Instant Retrieval bills a 90-day minimum and Glacier Deep Archive 180 days. A Deep Archive restore takes hours.
- The recompute count is storage over the horizon divided by the cost of one recompute. Each use is treated as a full rerun; the delay of rerunning is not priced.
- The yearly chance of reuse is an input. The defaults (50%, halving each year) are placeholders for a lab's own experience. Its band moves the chance and the decay 20 points either way, halves or doubles the rerun hours, and draws Spot or on-demand.

### Across domains

- Each lab is drawn on its own from its domain's ranges; the yearly price change is drawn once per draw and shared, since every lab pays the same list price.
- S3 Standard and Frequent Access volume tiers are priced each month on all labs' bytes together, as one payer account is billed; each row carries its share pro rata to its bytes.
- Pooling is the institution's band width relative to its median, over the same measure for one lab of each domain, weighted by lab count. Below 1, the total is surer than any one lab.

### On-prem build-up

- The volume is the lab's stored series, the one the campus rate is charged on. Capacity is bought for each refresh period's peak plus headroom, divided by the usable share, and doubled for a second copy; each purchase is paid in full when its period starts, even if the horizon ends first.
- Support (a share of the installed purchase a year) and power and space (per installed raw TB a year) follow the hardware; staff is a flat share of one person at a loaded cost.
- None of these has a default: the build-up shows once all eight are entered. Under "Give a range for these figures", each can carry a low and a high end with its source, and the second copy can be marked unsure. Lax is whichever end makes the build-up cheaper on the lab's stored volume, the other figures as entered. A figure without both ends, or whose range leaves out the value entered, stays fixed at that value.
