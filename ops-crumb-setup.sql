-- Sets up the "crumb" workspace. One transaction, one workspace, safe to run
-- again: it adds only what is missing and leaves changed settings alone.
-- Nothing here sends an email or a message, or starts a code fix.
\set ON_ERROR_STOP on
begin;
create temp table me on commit drop as
  select w.id as ws, (select u.id from workspace_users u where u.workspace_id = w.id and u.role = 'admin' and u.deactivated_at is null order by u.created_at limit 1) as admin
  from workspaces w where w.id = :'ws'::uuid and w.slug = :'slug';
do $$ begin if (select count(*) from me where admin is not null) <> 1 then raise exception 'workspace or admin not found'; end if; end $$;

-- Products
insert into product_lines (workspace_id, name, owner_workspace_user_id, position)
  select ws, v.name, admin, v.pos from me, (values ('Crumb app', 0), ('Widget and SDKs', 1), ('Public pages', 2)) v(name, pos)
  on conflict do nothing;

-- Product map: themes, then the areas under them
create temp table m (pos int, line text, theme text, areas text[]) on commit drop;
insert into m values
  (0, 'Crumb app', 'Inbox', '{Request list,Request page,Replies,Search and filters}'),
  (1, 'Crumb app', 'Roadmap', '{Board,Areas,Changelog,Tell customers}'),
  (2, 'Crumb app', 'Customers', '{Customer page,Revenue,Summaries}'),
  (3, 'Crumb app', 'Reports', '{Overview,Dashboards,Topics,Ask}'),
  (4, 'Crumb app', 'Automation', '{Who gets what,Reply times,Auto-fix,Alerts}'),
  (5, 'Crumb app', 'Connections', '{Slack,Linear and Jira,GitHub,CRM,API and webhooks}'),
  (6, 'Crumb app', 'Account and billing', '{Sign-in,Team and roles,Plans and billing,Privacy}'),
  (7, 'Widget and SDKs', 'Widget', '{Feedback form,Session recording,Look and feel,Install}'),
  (8, 'Widget and SDKs', 'Other ways in', '{Chat assistant,Browser extension,Mobile SDKs,Email}'),
  (9, 'Public pages', 'Public pages', '{Ideas portal,Public roadmap,Public changelog,Custom domain}');
insert into product_areas (workspace_id, name, position, owner_workspace_user_id, product_line_id)
  select me.ws, m.theme, m.pos, me.admin, l.id from me, m join product_lines l on l.name = m.line
  where l.workspace_id = me.ws
    and not exists (select 1 from product_areas p where p.workspace_id = me.ws and p.parent_id is null and p.name = m.theme);
insert into product_areas (workspace_id, parent_id, name, position)
  select me.ws, t.id, a.name, a.pos - 1 from me, m
    join product_areas t on t.name = m.theme and t.parent_id is null
    cross join lateral unnest(m.areas) with ordinality a(name, pos)
  where t.workspace_id = me.ws
    and not exists (select 1 from product_areas p where p.workspace_id = me.ws and p.parent_id = t.id and p.name = a.name);

-- Fields for the RICE score
insert into custom_fields (workspace_id, entity, label, type, position)
  select ws, 'item', v.label, 'number', v.pos from me, (values ('Confidence', 0), ('Effort', 1)) v(label, pos)
  on conflict do nothing;

-- Teams with reply targets, and who gets what
insert into queues (workspace_id, name, reply_target_hours, owner_workspace_user_id)
  select ws, v.name, v.h, admin from me, (values ('Bugs', 8), ('Questions', 24), ('Product', 72)) v(name, h)
  on conflict do nothing;
insert into routing_rules (workspace_id, position, name, match, queue_id, assignee_id, outcome)
  select me.ws, v.pos, v.name, v.match::jsonb, q.id, me.admin, v.outcome
  from me, (values
    (0, 'Sign-in, billing and privacy', '{"keywords":["sign in","login","password","billing","invoice","charged","refund","privacy","data loss","deleted"]}', 'Questions', 'person'),
    (1, 'Bugs', '{"types":["bug"]}', 'Bugs', 'fix'),
    (2, 'Ideas and connections', '{"types":["idea","integration"]}', 'Product', 'product'),
    (3, 'Questions', '{"types":["question"]}', 'Questions', 'person')
  ) v(pos, name, match, queue, outcome)
  join queues q on q.name = v.queue
  where q.workspace_id = me.ws and not exists (select 1 from routing_rules r where r.workspace_id = me.ws);

-- One shared dashboard, not emailed
insert into dashboards (workspace_id, workspace_user_id, name, cards, shared)
  select ws, admin, 'Crumb feedback', '{kpis,funnel,top,untold,trend,themes,movers,mix,oldest}', true from me
  where not exists (select 1 from dashboards d where d.workspace_id = me.ws);

-- Switches on the workspace itself. Every new idea waits for a yes.
update workspaces w set
  product_url = coalesce(product_url, 'https://crumb-app.localhostlabs.net/'),
  public_pages_enabled = true,
  scoring = coalesce(scoring, '{"preset":"rice"}'::jsonb),
  home_cards = coalesce(home_cards, '{needs,build,untold,trend,risk}'),
  agent = coalesce(agent, '{"mode":"suggest","off":[]}'::jsonb),
  portal = coalesce(portal, jsonb_build_object('enabled', true, 'approval', 'all', 'privateAccounts', '[]'::jsonb, 'boards',
    (select jsonb_agg(p.id order by p.position) from product_areas p where p.workspace_id = w.id and p.parent_id is null))),
  line = coalesce(line, '{"enabled":true,"greeting":"Hi! What works in Crumb, and what gets in your way?","safetyEmails":[],"accountName":null,"dailyCap":200,"salesContact":"hello@localhostlabs.net","supportContact":"hello@localhostlabs.net"}'::jsonb)
from me where w.id = me.ws;

select 'products' as what, count(*) from product_lines, me where workspace_id = ws
union all select 'areas', count(*) from product_areas, me where workspace_id = ws
union all select 'fields', count(*) from custom_fields, me where workspace_id = ws
union all select 'teams', count(*) from queues, me where workspace_id = ws
union all select 'rules', count(*) from routing_rules, me where workspace_id = ws
union all select 'dashboards', count(*) from dashboards, me where workspace_id = ws;
select slug, product_url, public_pages_enabled, scoring, home_cards, agent, portal->>'enabled' as portal, portal->>'approval' as approval, jsonb_array_length(portal->'boards') as boards, line->>'enabled' as chat from workspaces, me where id = ws;
commit;
