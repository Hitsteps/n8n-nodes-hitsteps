# Changelog

## 0.1.3

- Credential check: the key test now runs as a declarative credential test on n8n's current HTTP helper,
  still pinned to https://www.hitsteps.com/api/reports-v2.php with redirects refused.
- Hitsteps node: Date Range is marked as a required field.

## 0.1.1

- Icon: the Hitsteps logo now sits on a dark tile, so it reads well on light and dark backgrounds.

## 0.1.0 (unreleased)

- Hitsteps Reports API credential (report key, account UTC offset, base URL) with a key check.
- Hitsteps node: Report → Get Data for complete account-local days (last day, last 7, last 30, custom up
  to 31 days), one item per row or the whole report, exact metric strings, Retry-After handling.
- Hitsteps Trigger: New Completed Day polling trigger, deduped by day and report revision, at most one
  API check per 15 minutes while a day is processing, Retry-After back-off, 7-day catch-up cap.
