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
