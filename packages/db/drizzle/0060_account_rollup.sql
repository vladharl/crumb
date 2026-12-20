ALTER TABLE "accounts" ADD COLUMN "level" varchar(12) DEFAULT 'account' NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "accounts_parent_idx" ON "accounts" USING btree ("parent_account_id");--> statement-breakpoint
-- An account's ARR with its hierarchy: its own, or what its children add up
-- to, whichever is larger. A parent that carries the chain's total and
-- children that carry their parts count once.
CREATE OR REPLACE FUNCTION crumb_account_rollup(acc uuid, depth int DEFAULT 0) RETURNS bigint
LANGUAGE plpgsql STABLE AS $fn$
DECLARE own bigint; kids bigint;
BEGIN
  SELECT a.arr_cents INTO own FROM accounts a WHERE a.id = acc;
  IF own IS NULL THEN RETURN 0; END IF;
  IF depth >= 5 THEN RETURN own; END IF;
  SELECT COALESCE(SUM(crumb_account_rollup(c.id, depth + 1)), 0) INTO kids
    FROM accounts c WHERE c.parent_account_id = acc AND c.id <> acc;
  RETURN GREATEST(own, kids);
END $fn$;--> statement-breakpoint
-- A request's revenue impact over its merge group, without double counting:
-- a location stands for its billing account; an account whose parent also
-- asks is covered by the parent; each covering account counts its rolled-up
-- ARR once. Counts: locations asking (or under an account or parent that
-- asks), billing accounts reached, and parent groups reached.
CREATE OR REPLACE FUNCTION crumb_item_impact(item uuid)
RETURNS TABLE(arr bigint, locations int, accounts int, parents int)
LANGUAGE plpgsql STABLE AS $fn$
BEGIN
  RETURN QUERY
  WITH RECURSIVE
  askers AS (
    SELECT DISTINCT a.id, a.level, a.parent_account_id AS parent
    FROM items g JOIN accounts a ON a.id = g.account_id
    WHERE g.id = item OR g.merged_into_id = item
  ),
  payers AS (
    SELECT DISTINCT CASE WHEN s.level = 'location' AND s.parent IS NOT NULL THEN s.parent ELSE s.id END AS id FROM askers s
  ),
  up(start, id, depth) AS (
    SELECT p.id, a.parent_account_id, 1 FROM payers p JOIN accounts a ON a.id = p.id
      WHERE a.parent_account_id IS NOT NULL AND a.parent_account_id <> a.id
    UNION ALL
    SELECT u.start, a.parent_account_id, u.depth + 1 FROM up u JOIN accounts a ON a.id = u.id
      WHERE a.parent_account_id IS NOT NULL AND a.parent_account_id <> a.id AND u.depth < 5
  ),
  covering AS (
    SELECT p.id FROM payers p
    WHERE NOT EXISTS (SELECT 1 FROM up u JOIN payers q ON q.id = u.id WHERE u.start = p.id)
  ),
  fdown(id, depth) AS (
    SELECT s.id, 0 FROM askers s WHERE s.level <> 'location'
    UNION ALL
    SELECT a.id, d.depth + 1 FROM fdown d JOIN accounts a ON a.parent_account_id = d.id
      WHERE d.depth < 5 AND a.id <> d.id
  ),
  reached AS (
    SELECT d.id FROM fdown d
    UNION SELECT s.id FROM askers s
    UNION SELECT s.parent FROM askers s WHERE s.level = 'location' AND s.parent IS NOT NULL
  ),
  roots AS (
    SELECT DISTINCT COALESCE((SELECT u.id FROM up u WHERE u.start = p.id ORDER BY u.depth DESC LIMIT 1), p.id) AS id FROM payers p
  )
  SELECT
    COALESCE((SELECT SUM(crumb_account_rollup(c.id)) FROM covering c), 0)::bigint,
    (SELECT COUNT(*)::int FROM reached r JOIN accounts a ON a.id = r.id WHERE a.level = 'location'),
    (SELECT COUNT(*)::int FROM reached r JOIN accounts a ON a.id = r.id WHERE a.level = 'account'),
    (SELECT COUNT(*)::int FROM roots r JOIN accounts a ON a.id = r.id WHERE a.level = 'parent');
END $fn$;
