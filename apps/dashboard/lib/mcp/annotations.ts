// The title and hints each tool carries in tools/list. Claude and ChatGPT read
// them to decide when to ask the person first, and both directories refuse a
// tool without them.

export type ToolAnnotations = {
  title: string;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  openWorldHint: boolean;
};

const read = (title: string): ToolAnnotations => ({ title, readOnlyHint: true, destructiveHint: false, openWorldHint: false });
/** Adds a record and changes nothing that exists. */
const add = (title: string): ToolAnnotations => ({ title, readOnlyHint: false, destructiveHint: false, openWorldHint: false });
/** Changes a record that exists. */
const change = (title: string): ToolAnnotations => ({ title, readOnlyHint: false, destructiveHint: true, openWorldHint: false });
/** Can also email a customer, which can't be taken back. */
const reach = (title: string): ToolAnnotations => ({ title, readOnlyHint: false, destructiveHint: true, openWorldHint: true });

export const TOOL_ANNOTATIONS: Record<string, ToolAnnotations> = {
  list_items: read("List requests"),
  search_items: read("Search requests"),
  get_item: read("Get a request"),
  list_roadmap: read("List the roadmap"),
  list_accounts: read("List accounts"),
  update_item_status: reach("Change a request's status"),
  reply_to_item: reach("Reply to a request"),
  create_item: add("Create a request"),
  assign_item: change("Assign a request"),
  list_inbox: read("List the Inbox"),
  get_item_context: read("Get what surrounds a request"),
  list_workspace_options: read("List teammates, teams and fields"),
  find_duplicates: read("Find duplicates of a request"),
  list_untold: read("List customers to tell"),
  list_review_queue: read("List what waits for review"),
  list_waiting_on_me: read("List what waits on you"),
  prepare_delete: read("Get a link to delete requests"),
  update_items: change("Change requests"),
  update_statuses: reach("Change many requests' status"),
  reply_and_close: reach("Reply and close a request"),
  merge_items: reach("Merge a request into another"),
  unmerge_item: change("Undo a merge"),
  // Both spend an AI action. The draft is only returned, the translation is kept beside the original.
  draft_reply: add("Draft a reply"),
  translate_item: add("Translate a request"),
  tell_customers: reach("Tell customers the outcome"),
  review_capture: change("Sort a message"),
  sort_reviews: change("Sort reviews and posts"),
  // Approving puts a post on a public page.
  moderate_post: reach("Decide on a customer's post"),
  decide_suggestion: reach("Answer a suggestion"),
  ask_crumb: add("Ask about your feedback"),
  get_customer: read("Get a customer"),
  get_person: read("Get a person at a customer"),
  list_people: read("List the people at customers"),
  prepare_customer_delete: read("Get a link to delete a customer"),
  connect_tool: read("Get a link to connect a tool"),
  // Without apply these three only say what they would do.
  import_customers: change("Import customers and revenue"),
  import_people: change("Import people"),
  import_requests: add("Import requests"),
  import_salesforce_ideas: add("Import ideas from Salesforce"),
  update_customer: change("Change a customer"),
  update_person: change("Change a person"),
  clear_sample_data: change("Remove the sample data"),
  list_roadmap_items: read("List roadmap items with their numbers"),
  get_roadmap_item: read("Get a roadmap item"),
  list_product_map: read("Get the product map"),
  list_changelog: read("List the changelog"),
  prepare_changelog_delete: read("Get a link to delete a changelog entry"),
  list_mass_messages: read("List messages to many customers"),
  prepare_mass_message: read("Get a link to message many customers"),
  create_roadmap_item: add("Add a roadmap item"),
  update_roadmap_item: change("Change a roadmap item"),
  move_roadmap_item: reach("Move a roadmap item"),
  place_requests: change("Put requests on the roadmap and map"),
  suggest_roadmap_items: add("Suggest roadmap items with AI"),
  update_product_map: change("Change the product map"),
  import_product_map: change("Import a product map"),
  scan_repo_for_map: add("Draft a product map from a repository"),
  place_requests_with_ai: change("Put requests on the map with AI"),
  save_changelog_entry: change("Write a changelog entry"),
  draft_changelog: add("Draft a changelog entry"),
  // It only publishes entries that email nobody, but a public one is on the web.
  publish_changelog_entry: reach("Publish a changelog entry"),
  update_mass_messages: change("Stop a message to many customers"),
  list_ticket_targets: read("List where tickets can go"),
  get_fix: read("Get the AI fix of a request"),
  list_deals: read("List the deals of a request"),
  // These write in another tool.
  create_ticket: reach("Create a ticket"),
  link_ticket: change("Link or unlink a ticket"),
  draft_ticket: add("Draft a ticket with AI"),
  set_ticket_default: change("Set where tickets go"),
  link_deal: change("Link or unlink a deal"),
  start_fix: reach("Start an AI fix"),
  turn_down_fix: change("Turn down an AI fix"),
  route_request: reach("Choose who handles a request"),
  get_report: read("Get a report"),
  export_report: read("Export a report"),
  list_dashboards: read("List dashboards"),
  get_summary: read("Get an AI summary"),
  // On a schedule it emails teammates and posts to Slack.
  save_dashboard: reach("Save a dashboard"),
  delete_dashboard: change("Delete a dashboard"),
  set_reply_target: change("Set the reply target"),
  refresh_summary: change("Write a new AI summary"),
  list_saved_views: read("List saved views"),
  save_view: change("Save a view"),
  delete_view: change("Delete a view"),
  list_topics: read("List topics"),
  list_feedback: read("List feedback"),
  compare_releases: read("Compare app releases"),
  get_topic_impact: read("Get what topics lead to"),
  get_topic_accuracy: read("Get how accurate topics are"),
  add_topic: add("Add a topic"),
  update_topic: change("Change a topic"),
  place_feedback: change("Sort feedback into topics"),
  import_outcomes: add("Import churn and wins"),
  test_topics: add("Test the topic AI"),
  list_rules: read("List routing rules"),
  try_rules: read("Try routing rules"),
  list_teams: read("List teams and reply times"),
  get_auto_fix: read("Get what Crumb does by itself"),
  get_automation_log: read("Get what Crumb did"),
  save_rule: change("Save a routing rule"),
  delete_rule: change("Delete a routing rule"),
  save_team: change("Save a team"),
  delete_team: change("Delete a team"),
  // Fixes go to GitHub.
  set_auto_fix: reach("Change auto-fix"),
  set_automation: change("Change suggestions and the decision log"),
  list_alerts: read("List alerts"),
  // Alerts email teammates, post to Slack and call webhooks.
  save_alert: reach("Save an alert"),
  delete_alert: change("Delete an alert"),
  get_settings: read("Get the workspace's settings"),
  set_my_notifications: change("Change my notifications"),
  contact_crumb: { ...reach("Write to Crumb's support"), destructiveHint: false },
  // Every tool that changes a setting carries the hints that make an assistant
  // ask the person first. These also show pages to the public or email customers.
  update_workspace: reach("Change the workspace's settings"),
  set_custom_domain: reach("Change the public pages' domain"),
  create_roadmap_link: reach("Make a private roadmap link"),
  revoke_roadmap_link: reach("Close a private roadmap link"),
  update_ideas_portal: reach("Change the ideas page"),
  update_chat_assistant: reach("Change the chat assistant"),
  save_field: change("Save a custom field"),
  delete_field: change("Delete a custom field"),
  save_product: change("Save a product"),
  delete_product: change("Delete a product"),
  set_scoring: change("Change the score"),
  salesforce_record_requests: read("List a Salesforce record's requests"),
  zendesk_ticket_requests: read("List a Zendesk requester's requests"),
  outlook_sender_requests: read("List an Outlook sender's requests"),
  extension_customer_requests: read("List a customer's requests"),
  // These four can add to an existing request.
  salesforce_log_feedback: change("Log a request from Salesforce"),
  zendesk_log_feedback: change("Log a request from Zendesk"),
  outlook_log_feedback: change("Log a request from Outlook"),
  extension_log_feedback: change("Log a request from a web page"),
};
