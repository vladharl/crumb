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
