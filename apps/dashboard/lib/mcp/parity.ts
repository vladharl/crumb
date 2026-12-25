// The rule: everything a team member can do in the app, an AI assistant can do
// over MCP. A product team may work from Claude or ChatGPT and never open Crumb.
//
// Every server action and download behind the app's team pages is listed here
// with how MCP covers it. tests/unit/mcp-parity.test.ts fails when one is
// missing, so a new action ships with its tool. The customer's side (widget,
// portal, public pages), sign-in and sign-up are outside the rule.

export type Parity =
  /** A tool does it. */
  | { kind: "tool"; tool: string }
  /** A tool does it, except for `lacks`. */
  | { kind: "part"; tool: string; lacks: string }
  /** A tool prepares it, and a person approves it on a Crumb page, because nobody can undo it. */
  | { kind: "approve"; tool: string }
  /** It ends on a page a person opens: a secret, a payment, or signing in to another tool. */
  | { kind: "browser" }
  /** It only arranges, refreshes or explains a screen. */
  | { kind: "screen" }
  /** No page shows it: the code stays, a team member can't reach it. */
  | { kind: "unused" }
  /** Nothing does it yet. */
  | { kind: "gap" };

const tool = (name: string): Parity => ({ kind: "tool", tool: name });
const part = (name: string, lacks: string): Parity => ({ kind: "part", tool: name, lacks });
const approve = (name: string): Parity => ({ kind: "approve", tool: name });
const BROWSER: Parity = { kind: "browser" };
const SCREEN: Parity = { kind: "screen" };
const UNUSED: Parity = { kind: "unused" };
const GAP: Parity = { kind: "gap" };

/** How many actions MCP can't do yet, wholly or in part. Lower it when a tool
 *  closes one. Raising it needs a reason in the pull request. */
export const OPEN_GAPS = 0;

/** By file, then by exported action. */
export const PARITY: Record<string, Record<string, Parity>> = {
  "app/(app)/accounts/[id]/actions.ts": {
    setAccountChannels: UNUSED,
    testAccountChannel: UNUSED,
    setAccountHierarchy: tool("update_customer"),
  },
  "app/(app)/accounts/[id]/people-actions.ts": {
    getPerson: tool("get_person"),
    unblockPerson: tool("update_person"),
    setPersonLang: tool("update_person"),
  },
  "app/(app)/accounts/actions.ts": {
    setAccountArr: tool("update_customer"),
  },
  "app/(app)/accounts/import/actions.ts": {
    runAttributeImport: tool("import_customers"),
  },
  "app/(app)/actions.ts": {
    completeTour: SCREEN,
  },
  // Replacing a whole map, and removing an area that holds requests, drops
  // where they sit, so a person does those on the map's pages.
  "app/(app)/areas/actions.ts": {
    saveProductMap: tool("update_product_map"),
    importProductMap: tool("import_product_map"),
    scanRepoForMap: tool("scan_repo_for_map"),
    listScanRepos: tool("scan_repo_for_map"),
    placeRequestsWithAi: tool("place_requests_with_ai"),
    setItemArea: tool("place_requests"),
    setAreaOwner: tool("update_product_map"),
  },
  // Letting fixes ship unread, and deleting a team in use, end on the page.
  "app/(app)/automation/actions.ts": {
    saveFlow: tool("set_auto_fix"),
    listFixFiles: tool("get_auto_fix"),
    resumeFlow: tool("set_auto_fix"),
    tryRules: tool("try_rules"),
    setDecisionLog: tool("set_automation"),
    setAgent: tool("set_automation"),
    saveQueue: tool("save_team"),
    deleteQueue: tool("delete_team"),
    tryRule: tool("try_rules"),
    saveRule: tool("save_rule"),
    deleteRule: tool("delete_rule"),
    reorderRules: tool("save_rule"),
  },
  "app/(app)/automation/alerts/actions.ts": {
    saveAlert: tool("save_alert"),
    setAlertEnabled: tool("save_alert"),
    deleteAlert: tool("delete_alert"),
  },
  "app/(app)/captures/actions.ts": {
    createItemFromCapture: tool("review_capture"),
    dismissCapture: tool("review_capture"),
    restoreCapture: tool("review_capture"),
  },
  "app/(app)/changelog/actions.ts": {
    createChangelogEntry: tool("save_changelog_entry"),
    updateChangelogEntry: tool("save_changelog_entry"),
    publishEntry: approve("publish_changelog_entry"),
    deleteChangelogEntry: approve("prepare_changelog_delete"),
    draftChangelogBody: tool("draft_changelog"),
    draftFromShipped: tool("draft_changelog"),
  },
  "app/(app)/field-values-actions.ts": {
    setCustomValue: tool("update_items"),
  },
  "app/(app)/help-actions.ts": {
    submitSupportRequest: tool("contact_crumb"),
  },
  "app/(app)/home/actions.ts": {
    saveLayout: SCREEN,
    saveOrder: SCREEN,
    savePin: SCREEN,
    skipSetup: SCREEN,
  },
  "app/(app)/inbox/actions.ts": {
    bulkUpdateStatus: tool("update_statuses"),
    bulkAssign: tool("update_items"),
    acceptTriageAssignee: tool("update_items"),
    dismissTriage: tool("update_items"),
  },
  "app/(app)/inbox/compose-actions.ts": {
    composeOnBehalf: tool("create_item"),
  },
  "app/(app)/inbox/evidence-actions.ts": {
    addEvidence: tool("sort_reviews"),
    dismissEvidence: tool("sort_reviews"),
    unsortEvidence: tool("sort_reviews"),
  },
  "app/(app)/inbox/reply-actions.ts": {
    getReplyContext: SCREEN,
  },
  "app/(app)/inbox/rows/route.ts": {
    GET: SCREEN,
  },
  "app/(app)/initiatives/actions.ts": {
    createInitiative: tool("create_roadmap_item"),
    updateInitiative: tool("update_roadmap_item"),
    archiveInitiative: tool("update_roadmap_item"),
    bulkSetInitiative: tool("place_requests"),
    reorderInitiatives: tool("move_roadmap_item"),
    moveInitiative: tool("move_roadmap_item"),
    setInitiativePublic: tool("update_roadmap_item"),
    listUnassignedItems: tool("list_inbox"),
    setItemInitiative: tool("place_requests"),
    acceptSuggestion: tool("place_requests"),
    dismissSuggestion: tool("place_requests"),
    clusterItems: tool("suggest_roadmap_items"),
  },
  "app/(app)/insights/actions.ts": {
    notifyUntoldOne: tool("tell_customers"),
    notifyUntoldAll: tool("tell_everyone_waiting"),
    saveInsightView: tool("save_view"),
    deleteInsightView: tool("delete_view"),
    setReplyTarget: tool("set_reply_target"),
    makeInitiativeFromTopic: tool("create_roadmap_item"),
  },
  "app/(app)/insights/dashboards/actions.ts": {
    saveDashboard: tool("save_dashboard"),
    deleteDashboard: tool("delete_dashboard"),
  },
  "app/(app)/insights/decisions/export/route.ts": {
    GET: tool("export_report"),
  },
  "app/(app)/insights/export/route.ts": {
    GET: tool("export_report"),
  },
  "app/(app)/items/delete-actions.ts": {
    deleteItems: approve("prepare_delete"),
  },
  // The Braze and Marketing Cloud keys are typed on the settings page.
  "app/(app)/notices/actions.ts": {
    checkNotice: tool("prepare_mass_message"),
    sendNotice: approve("prepare_mass_message"),
    stopNotice: tool("update_mass_messages"),
    saveNoticeSettings: tool("update_mass_messages"),
  },
  "app/(app)/notifications/actions.ts": {
    markAllRead: tool("set_my_notifications"),
    savePreferences: tool("set_my_notifications"),
  },
  "app/(app)/settings/account-mapping/actions.ts": {
    createAccount: tool("update_customer"),
    renameAccount: tool("update_customer"),
    deleteAccount: approve("prepare_customer_delete"),
    reassignUser: tool("update_person"),
    importAccountsCsv: tool("import_people"),
    importRequestsCsv: tool("import_requests"),
  },
  "app/(app)/settings/account-mapping/export/route.ts": {
    GET: tool("list_people"),
  },
  // Canny, Aha! and Productboard take a pasted key, so those imports stay on
  // the page (connect_tool links to it).
  "app/(app)/settings/account-mapping/ideas-actions.ts": {
    previewIdeas: tool("import_salesforce_ideas"),
    importIdeas: tool("import_salesforce_ideas"),
  },
  "app/(app)/settings/account-mapping/productboard-actions.ts": {
    previewProductboard: BROWSER,
    importProductboard: BROWSER,
  },
  "app/(app)/settings/api-keys/actions.ts": {
    createApiKey: BROWSER,
    revokeApiKey: tool("revoke_access"),
  },
  "app/(app)/settings/api-keys/oauth-actions.ts": {
    registerApp: BROWSER,
    removeApp: tool("revoke_access"),
    disconnectApp: tool("revoke_access"),
  },
  "app/(app)/settings/branding/actions.ts": {
    saveBranding: tool("update_workspace"),
    setPublicPagesEnabled: tool("update_workspace"),
    fetchSitePreview: SCREEN,
    setAccountDigest: tool("update_workspace"),
    setCustomerLanguage: tool("update_workspace"),
  },
  "app/(app)/settings/branding/domain-actions.ts": {
    saveCustomDomain: tool("set_custom_domain"),
    checkCustomDomain: tool("set_custom_domain"),
    removeCustomDomain: tool("set_custom_domain"),
  },
  "app/(app)/settings/branding/roadmap-links-actions.ts": {
    createRoadmapLink: tool("create_roadmap_link"),
    revokeRoadmapLink: tool("revoke_roadmap_link"),
  },
  // Deleting a field, or a choice, that holds values ends on the page.
  "app/(app)/settings/fields/actions.ts": {
    createField: tool("save_field"),
    updateField: tool("save_field"),
    deleteField: tool("delete_field"),
    moveField: tool("save_field"),
  },
  "app/(app)/settings/install/actions.ts": {
    mintTestToken: SCREEN,
    widgetFirstPingAt: SCREEN,
    revealSecret: BROWSER,
    rotateSecret: BROWSER,
  },
  "app/(app)/settings/install/push-actions.ts": {
    savePushKey: BROWSER,
    removePushKey: tool("disconnect_tool"),
  },
  "app/(app)/settings/integrations/FeedbackConnectorsActions.ts": {
    connectFeedbackSource: BROWSER,
    startZendeskSignIn: BROWSER,
    // It tries the key a person is typing.
    estimateFeedbackBacklog: BROWSER,
    disconnectFeedbackSource: tool("disconnect_tool"),
    syncFeedbackNow: tool("sync_connection"),
    listFeedbackConnections: tool("list_connections"),
  },
  "app/(app)/settings/integrations/actions.ts": {
    startSlackInstall: BROWSER,
    startLinearInstall: BROWSER,
    disconnectLinear: tool("disconnect_tool"),
    startJiraInstall: BROWSER,
    disconnectJira: tool("disconnect_tool"),
    listJiraSites: tool("get_connection"),
    setJiraSite: tool("set_ticket_sync"),
    startGithubInstall: BROWSER,
    disconnectGithub: tool("disconnect_tool"),
    disconnectSlack: tool("disconnect_tool"),
    startHubspotInstall: BROWSER,
    disconnectHubspot: tool("disconnect_tool"),
    startSalesforceInstall: BROWSER,
    disconnectSalesforce: tool("disconnect_tool"),
    syncCrmNow: tool("sync_connection"),
    listCrmArrFields: tool("get_connection"),
    setCrmArrField: tool("set_crm_revenue_field"),
    setTeamsWebhook: BROWSER,
    disconnectTeams: tool("disconnect_tool"),
    testTeamsWebhook: tool("send_test"),
    setSessionRecordEnabled: tool("set_session_recording"),
  },
  "app/(app)/settings/integrations/cohort-actions.ts": {
    connectAnalytics: BROWSER,
    disconnectAnalytics: tool("disconnect_tool"),
    setCohortSelected: tool("set_cohorts"),
    syncCohortsNow: tool("sync_connection"),
  },
  "app/(app)/settings/integrations/discord-actions.ts": {
    startDiscordInstall: BROWSER,
    disconnectDiscord: tool("disconnect_tool"),
    listDiscordChannels: tool("get_connection"),
    saveDiscord: tool("set_discord"),
  },
  "app/(app)/settings/integrations/github-ingest-actions.ts": {
    listIngestRepos: tool("get_connection"),
    saveGithubIngest: tool("set_github"),
  },
  "app/(app)/settings/integrations/github-repo-actions.ts": {
    listGithubRepos: tool("get_connection"),
    saveGithubRepos: tool("set_github"),
    // It goes to GitHub's own sign-in.
    refreshGithubRepos: BROWSER,
  },
  "app/(app)/settings/integrations/salesforce-actions.ts": {
    listSalesforceAccountFields: tool("get_connection"),
    saveSalesforceSync: tool("set_salesforce_sync"),
  },
  "app/(app)/settings/integrations/stripe-actions.ts": {
    connectStripe: BROWSER,
    disconnectStripe: tool("disconnect_tool"),
    syncStripeNow: tool("sync_connection"),
    getStripeStatus: SCREEN,
    linkStripeCustomer: tool("match_stripe_customer"),
    ignoreStripeCustomer: tool("match_stripe_customer"),
  },
  "app/(app)/settings/integrations/success-actions.ts": {
    connectGainsight: BROWSER,
    syncGainsightNow: tool("sync_connection"),
    disconnectGainsight: tool("disconnect_tool"),
  },
  "app/(app)/settings/integrations/ticket-sync-actions.ts": {
    loadTrackerStates: tool("get_connection"),
    saveStatusMapping: tool("set_ticket_sync"),
    saveSyncOptions: tool("set_ticket_sync"),
  },
  "app/(app)/settings/integrations/tracker-actions.ts": {
    connectAzureDevops: BROWSER,
    connectServicenow: BROWSER,
    disconnectTracker: tool("disconnect_tool"),
    saveServicenowCases: tool("set_servicenow_cases"),
  },
  "app/(app)/settings/line/actions.ts": {
    saveLine: tool("update_chat_assistant"),
  },
  "app/(app)/settings/portal/actions.ts": {
    savePortal: tool("update_ideas_portal"),
  },
  "app/(app)/settings/privacy/actions.ts": {
    saveAiSettings: tool("update_privacy"),
    saveRedaction: tool("update_privacy"),
    addRetentionRule: tool("save_retention_rule"),
    removeRetentionRule: tool("remove_retention_rule"),
    findPerson: tool("find_person_data"),
    exportPerson: tool("find_person_data"),
    deletePerson: tool("erase_person"),
    savePhi: tool("set_health_protection"),
    startSpotCheckAction: tool("run_spot_check"),
    markSpotItemAction: tool("run_spot_check"),
    finishSpotCheckAction: tool("run_spot_check"),
  },
  "app/(app)/settings/product-lines/actions.ts": {
    saveLine: tool("save_product"),
    deleteLine: tool("delete_product"),
  },
  "app/(app)/settings/sample-actions.ts": {
    clearSampleData: tool("clear_sample_data"),
  },
  "app/(app)/settings/scoring/actions.ts": {
    saveScoring: tool("set_scoring"),
  },
  "app/(app)/settings/security-log/export/route.ts": {
    GET: tool("read_security_log"),
  },
  "app/(app)/settings/signals/actions.ts": {
    // A source that needs a key ends on its page, where a person pastes it.
    saveSource: tool("save_review_source"),
    removeSource: tool("remove_review_source"),
    syncSourceNow: tool("sync_connection"),
    uploadSignals: tool("import_reviews"),
  },
  "app/(app)/settings/team/actions.ts": {
    inviteTeammate: tool("invite_teammate"),
    resendInvite: tool("invite_teammate"),
    changeRole: tool("change_teammate"),
    giveRoleBack: tool("change_teammate"),
    setEndDate: tool("change_teammate"),
    removeMember: tool("remove_teammate"),
    giveExtra: tool("set_extra_access"),
    takeExtra: tool("set_extra_access"),
    askForAccess: tool("ask_for_access"),
    answerRequest: tool("answer_access_request"),
    addRole: tool("save_role"),
    saveRole: tool("save_role"),
    deleteRole: tool("delete_role"),
    decideAccess: tool("review_access"),
    finishReview: tool("finish_access_review"),
    keepAll: tool("review_access"),
  },
  "app/(app)/settings/webhooks/actions.ts": {
    createWebhook: BROWSER,
    setWebhookActive: tool("update_webhook"),
    setWebhookEvents: tool("update_webhook"),
    deleteWebhook: tool("delete_webhook"),
    revealWebhookSecret: BROWSER,
    rotateWebhookSecret: BROWSER,
    sendTestWebhook: tool("send_test"),
  },
  "app/(app)/signals/impact/actions.ts": {
    uploadOutcomes: tool("import_outcomes"),
  },
  // Merging or retiring a topic that holds feedback is done on the topic's page.
  "app/(app)/signals/topics/actions.ts": {
    changeTopic: tool("update_topic"),
    addTopic: tool("add_topic"),
    placeSignal: tool("place_feedback"),
    reviewSample: tool("place_feedback"),
    uploadGoldSet: tool("test_topics"),
  },
  "app/(app)/summary-actions.ts": {
    runSummary: tool("refresh_summary"),
    checkSummary: SCREEN,
  },
  "app/(app)/thread/[shortId]/actions.ts": {
    createReply: tool("reply_with_files"),
    updateStatus: tool("update_statuses"),
    replyAndSetStatus: tool("reply_and_close"),
    assignItem: tool("assign_item"),
    changePromise: tool("update_items"),
    updateType: tool("update_items"),
    createExternalTicket: tool("create_ticket"),
    unlinkExternalTicket: tool("link_ticket"),
    linkExistingTicket: tool("link_ticket"),
    externalStatusSetup: SCREEN,
    listProviderTargets: tool("list_ticket_targets"),
    suggestExternalTicket: tool("draft_ticket"),
    updateProviderDefault: tool("set_ticket_default"),
    listDuplicateCandidates: tool("find_duplicates"),
    mergeNotice: tool("find_duplicates"),
    mergeItems: tool("merge_items"),
    unmergeItem: tool("unmerge_item"),
    dismissDuplicateSuggestion: tool("update_items"),
    draftReplyAction: tool("draft_reply"),
    translateItem: tool("translate_item"),
    setQueue: tool("update_items"),
  },
  // A person approves a fix on the request's page. turn_down_fix says no.
  "app/(app)/thread/[shortId]/fix-actions.ts": {
    fixWithAi: tool("start_fix"),
    decideFix: approve("get_fix"),
    moveLane: tool("route_request"),
  },
  "app/(app)/thread/[shortId]/phi-actions.ts": {
    reportPhiAction: tool("report_health_information"),
    // A false alarm is closed by the tool. The words to take out of a real one stay on the page.
    resolvePhiAction: approve("resolve_health_report"),
    openOriginalAction: BROWSER,
  },
  "app/(app)/thread/[shortId]/pipeline-actions.ts": {
    linkOpportunity: tool("link_deal"),
    unlinkOpportunity: tool("link_deal"),
  },
  "app/(app)/thread/[shortId]/portal-actions.ts": {
    moderate: tool("moderate_post"),
  },
  "app/(app)/thread/[shortId]/tell-actions.ts": {
    tell: tool("tell_customers"),
  },
  "app/start/actions.ts": {
    saveAnswer: SCREEN,
    finishSetup: SCREEN,
    publishIdeasPage: tool("update_ideas_portal"),
    setEmailOthers: tool("update_workspace"),
    setNewRequestsTo: tool("save_rule"),
  },
  "ee/app/(app)/settings/billing/actions.ts": {
    createCheckoutSession: BROWSER,
    createPortalSession: BROWSER,
    applyForProgram: tool("apply_for_program"),
  },
  "ee/app/(app)/settings/sso/actions.ts": {
    saveConnection: BROWSER,
    removeConnection: tool("update_sign_in"),
    setEnforced: tool("update_sign_in"),
    addDomain: tool("set_sign_in_domain"),
    verifyDomain: tool("set_sign_in_domain"),
    removeDomain: tool("set_sign_in_domain"),
    createScimToken: BROWSER,
    revokeScimToken: tool("revoke_scim_token"),
    setGroupRole: tool("set_group_role"),
  },
  "lib/integrations/crm/status.ts": {
    getCrmCardStatus: SCREEN,
  },
  "lib/views/actions.ts": {
    createView: tool("save_view"),
    updateView: tool("save_view"),
    shareView: tool("save_view"),
    deleteView: tool("delete_view"),
  },
};
