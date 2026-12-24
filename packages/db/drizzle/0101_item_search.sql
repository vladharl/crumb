-- Stored search text per request, so search reads an index instead of building
-- every request's text on every query (lib/search.ts).
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE TABLE "item_search" (
	"item_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"text" text NOT NULL
);
--> statement-breakpoint
-- The one definition of what search looks at. The status is there twice where
-- the app shows another word for it (STATUS_LABELS in packages/ui/src/status.tsx).
CREATE FUNCTION crumb_item_search_text(_id uuid) RETURNS text
LANGUAGE sql STABLE AS $fn$
  SELECT lower(regexp_replace(concat_ws(' ',
    i.short_id, i.title, i.type, i.status,
    CASE i.status WHEN 'review' THEN 'in review' WHEN 'progress' THEN 'in progress'
      WHEN 'declined' THEN 'won’t ship' WHEN 'deferred' THEN 'set aside' END,
    i.source, i.body, i.ai_summary, i.title_translated, i.body_translated,
    i.external_ticket_id, i.external_status,
    i.context->>'page_url', i.context->>'page_title', i.context->>'app_version',
    (SELECT a.name FROM accounts a WHERE a.id = i.account_id),
    (SELECT concat_ws(' ', au.name, au.email) FROM account_users au WHERE au.id = i.submitter_id),
    (SELECT wu.name FROM workspace_users wu WHERE wu.id = i.assignee_id),
    (SELECT concat_ws(' ', n.name, n.short_id) FROM initiatives n WHERE n.id = i.initiative_id),
    (SELECT string_agg(t.name, ' ' ORDER BY t.name) FROM item_tags it JOIN tags t ON t.id = it.tag_id WHERE it.item_id = i.id),
    (SELECT string_agg(r.body, ' ' ORDER BY r.created_at, r.id) FROM replies r WHERE r.item_id = i.id),
    (SELECT string_agg(f.filename, ' ' ORDER BY f.created_at, f.id) FROM attachments f JOIN replies fr ON fr.id = f.reply_id WHERE fr.item_id = i.id)
  ), '\s+', ' ', 'g'))
  FROM items i WHERE i.id = _id
$fn$;--> statement-breakpoint
-- Rewrites the text of some requests. It locks the requests first, for two
-- reasons: of two replies saved at once, the second one then sees the first;
-- and every writer takes the request's lock before the search row's, so two of
-- them can't wait for each other.
CREATE FUNCTION crumb_item_search_refresh(_ids uuid[]) RETURNS void
LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM 1 FROM items WHERE id = ANY(_ids) ORDER BY id FOR NO KEY UPDATE;
  INSERT INTO item_search AS s (item_id, workspace_id, text)
    SELECT i.id, i.workspace_id, crumb_item_search_text(i.id) FROM items i WHERE i.id = ANY(_ids) ORDER BY i.id
    ON CONFLICT (item_id) DO UPDATE SET workspace_id = EXCLUDED.workspace_id, text = EXCLUDED.text
      WHERE s.text <> EXCLUDED.text OR s.workspace_id <> EXCLUDED.workspace_id;
END
$fn$;--> statement-breakpoint
-- One trigger function for every table the text comes from.
CREATE FUNCTION crumb_item_search_touch() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  ids uuid[];
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'items' THEN ids := ARRAY[NEW.id];
    WHEN 'replies' THEN
      IF TG_OP = 'DELETE' THEN ids := ARRAY[OLD.item_id];
      ELSIF TG_OP = 'UPDATE' THEN ids := ARRAY[OLD.item_id, NEW.item_id];
      ELSE ids := ARRAY[NEW.item_id]; END IF;
    WHEN 'item_tags' THEN
      IF TG_OP = 'DELETE' THEN ids := ARRAY[OLD.item_id];
      ELSIF TG_OP = 'UPDATE' THEN ids := ARRAY[OLD.item_id, NEW.item_id];
      ELSE ids := ARRAY[NEW.item_id]; END IF;
    WHEN 'attachments' THEN
      IF TG_OP = 'DELETE' THEN ids := ARRAY(SELECT item_id FROM replies WHERE id = OLD.reply_id);
      ELSIF TG_OP = 'UPDATE' THEN ids := ARRAY(SELECT item_id FROM replies WHERE id IN (OLD.reply_id, NEW.reply_id));
      ELSE ids := ARRAY(SELECT item_id FROM replies WHERE id = NEW.reply_id); END IF;
    WHEN 'tags' THEN ids := ARRAY(SELECT item_id FROM item_tags WHERE tag_id = NEW.id);
    WHEN 'accounts' THEN ids := ARRAY(SELECT id FROM items WHERE account_id = NEW.id);
    WHEN 'account_users' THEN ids := ARRAY(SELECT id FROM items WHERE submitter_id = NEW.id);
    WHEN 'workspace_users' THEN ids := ARRAY(SELECT id FROM items WHERE assignee_id = NEW.id);
    WHEN 'initiatives' THEN ids := ARRAY(SELECT id FROM items WHERE initiative_id = NEW.id);
  END CASE;
  IF cardinality(ids) > 0 THEN PERFORM crumb_item_search_refresh(ids); END IF;
  RETURN NULL;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER item_search_insert AFTER INSERT ON items FOR EACH ROW EXECUTE FUNCTION crumb_item_search_touch();--> statement-breakpoint
CREATE TRIGGER item_search_update AFTER UPDATE ON items FOR EACH ROW
  WHEN ((OLD.workspace_id, OLD.short_id, OLD.title, OLD.type, OLD.status, OLD.source, OLD.body, OLD.ai_summary,
         OLD.title_translated, OLD.body_translated, OLD.external_ticket_id, OLD.external_status, OLD.context,
         OLD.account_id, OLD.submitter_id, OLD.assignee_id, OLD.initiative_id)
    IS DISTINCT FROM
        (NEW.workspace_id, NEW.short_id, NEW.title, NEW.type, NEW.status, NEW.source, NEW.body, NEW.ai_summary,
         NEW.title_translated, NEW.body_translated, NEW.external_ticket_id, NEW.external_status, NEW.context,
         NEW.account_id, NEW.submitter_id, NEW.assignee_id, NEW.initiative_id))
  EXECUTE FUNCTION crumb_item_search_touch();--> statement-breakpoint
CREATE TRIGGER item_search_change AFTER INSERT OR DELETE OR UPDATE OF item_id, body ON replies FOR EACH ROW EXECUTE FUNCTION crumb_item_search_touch();--> statement-breakpoint
CREATE TRIGGER item_search_change AFTER INSERT OR DELETE OR UPDATE OF item_id, tag_id ON item_tags FOR EACH ROW EXECUTE FUNCTION crumb_item_search_touch();--> statement-breakpoint
CREATE TRIGGER item_search_change AFTER INSERT OR DELETE OR UPDATE OF reply_id, filename ON attachments FOR EACH ROW EXECUTE FUNCTION crumb_item_search_touch();--> statement-breakpoint
CREATE TRIGGER item_search_rename AFTER UPDATE ON tags FOR EACH ROW
  WHEN (OLD.name IS DISTINCT FROM NEW.name) EXECUTE FUNCTION crumb_item_search_touch();--> statement-breakpoint
CREATE TRIGGER item_search_rename AFTER UPDATE ON accounts FOR EACH ROW
  WHEN (OLD.name IS DISTINCT FROM NEW.name) EXECUTE FUNCTION crumb_item_search_touch();--> statement-breakpoint
CREATE TRIGGER item_search_rename AFTER UPDATE ON account_users FOR EACH ROW
  WHEN ((OLD.name, OLD.email) IS DISTINCT FROM (NEW.name, NEW.email)) EXECUTE FUNCTION crumb_item_search_touch();--> statement-breakpoint
CREATE TRIGGER item_search_rename AFTER UPDATE ON workspace_users FOR EACH ROW
  WHEN (OLD.name IS DISTINCT FROM NEW.name) EXECUTE FUNCTION crumb_item_search_touch();--> statement-breakpoint
CREATE TRIGGER item_search_rename AFTER UPDATE ON initiatives FOR EACH ROW
  WHEN ((OLD.name, OLD.short_id) IS DISTINCT FROM (NEW.name, NEW.short_id)) EXECUTE FUNCTION crumb_item_search_touch();--> statement-breakpoint
-- What exists already. The foreign key and the indexes come after, which is faster.
INSERT INTO item_search (item_id, workspace_id, text)
  SELECT i.id, i.workspace_id, crumb_item_search_text(i.id) FROM items i;--> statement-breakpoint
ALTER TABLE "item_search" ADD CONSTRAINT "item_search_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "item_search_workspace_idx" ON "item_search" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "item_search_text_idx" ON "item_search" USING gin ("text" gin_trgm_ops);
