-- The ARR behind a set of accounts, each company once: the same rule as
-- crumb_item_impact, for a page that sums over many requests. A location
-- stands for its billing account; an account whose parent is also in the set
-- is covered by the parent; each covering account counts its rolled-up ARR.
CREATE OR REPLACE FUNCTION crumb_accounts_arr(ids uuid[]) RETURNS bigint
LANGUAGE sql STABLE AS $fn$
  WITH RECURSIVE
  payers AS (
    SELECT DISTINCT CASE WHEN a.level = 'location' AND a.parent_account_id IS NOT NULL THEN a.parent_account_id ELSE a.id END AS id
    FROM accounts a WHERE a.id = ANY(ids)
  ),
  up(start, id, depth) AS (
    SELECT p.id, a.parent_account_id, 1 FROM payers p JOIN accounts a ON a.id = p.id
      WHERE a.parent_account_id IS NOT NULL AND a.parent_account_id <> a.id
    UNION ALL
    SELECT u.start, a.parent_account_id, u.depth + 1 FROM up u JOIN accounts a ON a.id = u.id
      WHERE a.parent_account_id IS NOT NULL AND a.parent_account_id <> a.id AND u.depth < 5
  )
  SELECT COALESCE(SUM(crumb_account_rollup(p.id)), 0)::bigint FROM payers p
  WHERE NOT EXISTS (SELECT 1 FROM up u JOIN payers q ON q.id = u.id WHERE u.start = p.id AND q.id <> p.id)
$fn$;--> statement-breakpoint
-- How many customers a set of accounts is: a location counts as its billing account.
CREATE OR REPLACE FUNCTION crumb_accounts_count(ids uuid[]) RETURNS int
LANGUAGE sql STABLE AS $fn$
  SELECT COUNT(DISTINCT CASE WHEN a.level = 'location' AND a.parent_account_id IS NOT NULL THEN a.parent_account_id ELSE a.id END)::int
  FROM accounts a WHERE a.id = ANY(ids)
$fn$;
