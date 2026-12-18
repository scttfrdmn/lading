#!/usr/bin/env bash
# Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
#
# lading-estimate.sh: turns a lading-estimate.json from https://scttfrdmn.github.io/lading/
# into an AWS Billing and Cost Management workload estimate in your own account, priced at
# your account's rates. It needs bash, the AWS CLI v2 and jq.
#
#   ./lading-estimate.sh lading-estimate.json                    list price (BEFORE_DISCOUNTS)
#   ./lading-estimate.sh lading-estimate.json --after-discounts   and a second estimate at your discounts
#   ./lading-estimate.sh lading-estimate.json --delete            delete each estimate after reading it
#
# It runs with the credentials your shell already has, and needs the
# bcm-pricing-calculator permissions for workload estimates. Your account ID is read from
# `aws sts get-caller-identity` for each usage line. It is passed to the AWS CLI in a
# temporary file that only you can read, removed on exit, and is never printed. Workload
# estimates are free and stay in your account until you delete them (or with --delete).
# An account may create 50 a month; deleting one does not give it back.
#
# lading is an independent project, not affiliated with AWS; AWS has not reviewed this
# script or the estimates it makes.
set -euo pipefail
# Figures print with a decimal point whatever the shell's locale.
export LC_NUMERIC=C

usage() { sed -n '4,11p' "$0" | sed 's/^# \{0,1\}//'; }

file='' after=0 delete=0
for a in "$@"; do
  case "$a" in
    --after-discounts) after=1 ;;
    --delete) delete=1 ;;
    -h | --help) usage; exit 0 ;;
    -*) echo "unknown option: $a" >&2; usage >&2; exit 2 ;;
    *) file=$a ;;
  esac
done
[ -n "$file" ] || { usage >&2; exit 2; }
for c in aws jq; do command -v "$c" >/dev/null || { echo "$c is needed and was not found" >&2; exit 2; }; done
jq -e '.format == "lading-estimate" and (.bcm.lines | length > 0)' "$file" >/dev/null 2>&1 || {
  echo "$file has no in-console part. Download a run-rate estimate of one lab from the page's export." >&2
  exit 2
}

export AWS_PAGER=''
# The Pricing Calculator API is served from us-east-1 whatever the estimate's Regions.
mask() { sed -E 's/[0-9]{12}/<account>/g'; }
# AWS CLI errors can name the account in an ARN, so they are masked too.
bcm() { aws bcm-pricing-calculator "$@" --region us-east-1 --output json 2> >(mask >&2); }

account=$(aws sts get-caller-identity --query Account --output text 2> >(mask >&2))
tmp=$(mktemp -d)
chmod 700 "$tmp"
live=''
cleanup() {
  rm -rf "$tmp"
  # With --delete, an estimate left by a failed run is deleted too.
  if [ -n "$live" ] && [ "$delete" = 1 ]; then bcm delete-workload-estimate --identifier "$live" > /dev/null || true; fi
}
trap cleanup EXIT

# run RATE_TYPE: create, post the lines in batches of 25, wait, read, report.
run() {
  local rt=$1 suffix='' id status total n i rejected
  [ "$rt" = BEFORE_DISCOUNTS ] || suffix='-after-discounts'
  local name
  name="$(jq -r '.bcm.name' "$file" | cut -c1-$((64 - ${#suffix})))$suffix"
  if ! id=$(aws bcm-pricing-calculator create-workload-estimate --region us-east-1 --output json --name "$name" --rate-type "$rt" 2> "$tmp/err" | jq -r '.id'); then
    if grep -q DISALLOWED_RATE "$tmp/err"; then
      echo "Your account's Pricing Calculator rate preferences do not allow $rt estimates." >&2
      echo "An administrator can allow them under Billing and Cost Management → Pricing Calculator → Preferences." >&2
    else
      mask < "$tmp/err" >&2
    fi
    return 1
  fi
  live=$id
  echo "Created workload estimate $name ($rt)."
  n=$(jq '.bcm.lines | length' "$file")
  rejected=0
  for ((i = 0; i < n; i += 25)); do
    jq -c --arg a "$account" --argjson i "$i" '[.bcm.lines[$i:$i + 25][] | . + {usageAccountId: $a}]' "$file" > "$tmp/usage.json"
    bcm batch-create-workload-estimate-usage --workload-estimate-id "$id" --usage "file://$tmp/usage.json" > "$tmp/posted.json"
    rm -f "$tmp/usage.json"
    if [ "$(jq '.errors | length' "$tmp/posted.json")" -gt 0 ]; then
      jq -r '.errors[] | "  rejected \(.key): \(.errorCode) \(.errorMessage // "")"' "$tmp/posted.json" | mask
      rejected=$((rejected + $(jq '.errors | length' "$tmp/posted.json")))
    fi
  done
  for ((i = 0; i < 120; i++)); do
    status=$(bcm get-workload-estimate --identifier "$id" | jq -r '.status')
    case "$status" in VALID | INVALID | ACTION_NEEDED) break ;; esac
    sleep 5
  done
  total=$(bcm get-workload-estimate --identifier "$id" | jq -r '.totalCost // 0')
  bcm list-workload-estimate-usage --workload-estimate-id "$id" |
    jq -r '.items[] | select(.status != "VALID") | "  line \(.usageType) \(.operation): \(.status)"' | mask
  echo "  status:   $status, $n lines posted, $rejected rejected"
  local exp ne tiers bexp month names disc
  IFS=$'\t' read -r exp ne tiers bexp month disc names < <(jq -r '.bcm | [.expectedCost, (.notExported | map(.cost) | add // 0), .tiers, .bcmExpected, .month, .discount, (.notExported | map(.line) | join(", ") | if . == "" then "none" else . end)] | @tsv' "$file")
  printf '  AWS:      $%.2f a month (totalCost)\n' "$total"
  if [ "$rt" = BEFORE_DISCOUNTS ]; then
    printf '  lading:   $%.2f a month at list, month %s\n' "$exp" "$month"
    printf '    less    $%.2f not exported: %s\n' "$ne" "$names"
    printf '    and     $%.2f as BCM prices tiers (each line whole at its tier)\n' "$tiers"
    awk -v t="$total" -v e="$bexp" 'BEGIN { d = t - e; printf "  expected: $%.2f; AWS minus expected: $%.2f (%.2f%%)\n", e, d, (e > 0 ? 100 * d / e : 0) }'
  else
    awk -v t="$total" -v e="$bexp" -v k="$disc" 'BEGIN { printf "  at list, BCM should show $%.2f; your rates come to %.2f%% below it, and the page'"'"'s EDP and PPA sliders say %.2f%%\n", e, (e > 0 ? 100 * (1 - t / e) : 0), 100 * (1 - k) }'
  fi
  if [ "$delete" = 1 ]; then
    bcm delete-workload-estimate --identifier "$id" > /dev/null
    live=''
    echo "  deleted."
  else
    echo "  kept: Billing and Cost Management → Pricing Calculator → Workload estimates."
  fi
}

run BEFORE_DISCOUNTS
[ "$after" = 0 ] || run AFTER_DISCOUNTS
