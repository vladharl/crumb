import { LightningElement, api, wire } from "lwc";
import { ShowToastEvent } from "lightning/platformShowToastEvent";
import getRequests from "@salesforce/apex/CrumbController.getRequests";
import getContacts from "@salesforce/apex/CrumbController.getContacts";
import logRequest from "@salesforce/apex/CrumbController.logRequest";
import searchRequests from "@salesforce/apex/CrumbController.searchRequests";
import { CloseActionScreenEvent } from "lightning/actions";

// Crumb's error codes, in words.
const ERRORS = {
    account_not_synced: "This account isn't in Crumb yet. It comes in with the next hourly sync.",
    unauthorized: "Crumb didn't accept the API key. An admin can update it in Setup, Named Credentials.",
    forbidden: "The Crumb API key can't log requests. Use a key from an admin or PM.",
    no_account: "This record has no account, so there's no customer to log it for.",
    not_found: "That request isn't in Crumb any more.",
};
const words = (e) => {
    const code = e?.body?.message || e?.message || "";
    return ERRORS[code] || "Couldn't reach Crumb. Try again in a minute.";
};

// Statuses that read as done, moving, or waiting.
const TONE = { shipped: "green", resolved: "green", progress: "blue", planned: "blue", declined: "gray", deferred: "gray", duplicate: "gray" };

const usd = (n) => {
    if (n === null || n === undefined || !(n > 0)) return null;
    if (n < 1000) return `$${Math.round(n)}`;
    if (n < 999500) return `$${Math.round(n / 1000)}k`;
    return `$${(n / 1e6).toFixed(1)}M`;
};

export default class CrumbRequests extends LightningElement {
    // Set after the element is created in a quick action, so load when it lands.
    _recordId;
    @api get recordId() { return this._recordId; }
    set recordId(v) {
        const changed = v && v !== this._recordId;
        this._recordId = v;
        if (changed && this.isConnected) this.load();
    }
    // True when opened as the Case quick action: the form shows at once and
    // logging closes the action.
    @api isAction = false;
    loading = true;
    mode = "new";
    query = "";
    found = [];
    searchTimer;
    error;
    notSynced = false;
    rows = [];
    showForm = false;
    sending = false;
    type = "idea";
    title = "";
    body = "";
    contactEmail;
    contacts = [];

    typeOptions = [
        { label: "Idea", value: "idea" },
        { label: "Bug", value: "bug" },
        { label: "Question", value: "question" },
    ];

    get formLabel() { return this.showForm ? "Cancel" : "Log request"; }
    get isNew() { return this.mode === "new"; }
    get modeOptions() { return [{ label: "New request", value: "new" }, { label: "Add to a request", value: "add" }]; }
    get noneFound() { return this.query.trim().length >= 2 && !this.found.length; }
    get empty() { return !this.rows.length; }

    connectedCallback() {
        if (this.isAction) this.showForm = true;
        if (this._recordId) this.load();
    }

    @wire(getContacts, { recordId: "$recordId" })
    wiredContacts({ data }) {
        if (!data) return;
        this.contacts = data.map((c) => ({ label: c.label, value: c.value, name: c.name }));
        if (!this.contactEmail && this.contacts.length) this.contactEmail = this.contacts[0].value;
    }

    async load() {
        this.loading = true;
        this.error = undefined;
        try {
            const r = await getRequests({ recordId: this.recordId });
            this.notSynced = r.synced === false;
            this.rows = (r.requests || []).map((x) => ({
                ...x,
                asking: x.accounts_asking > 1 ? `${x.accounts_asking} accounts asking` : "1 account asking",
                arr: usd(x.arr_at_stake_usd),
                statusClass: `crumb-status crumb-${TONE[x.status] || "amber"}`,
            }));
        } catch (e) {
            this.error = words(e);
        }
        this.loading = false;
    }

    toggleForm() { this.showForm = !this.showForm; }
    onType(e) { this.type = e.detail.value; }
    onTitle(e) { this.title = e.detail.value; }
    onBody(e) { this.body = e.detail.value; }
    onContact(e) { this.contactEmail = e.detail.value; }
    onMode(e) { this.mode = e.detail.value; }

    onQuery(e) {
        this.query = e.detail.value || "";
        clearTimeout(this.searchTimer);
        // eslint-disable-next-line @lwc/lwc/no-async-operation
        this.searchTimer = setTimeout(async () => {
            try {
                const r = await searchRequests({ query: this.query });
                this.found = (r.items || []).map((x) => ({ ...x, key: x.short_id }));
            } catch (err) {
                this.found = [];
            }
        }, 250);
    }

    addTo(e) { this.send(e.target.dataset.id); }

    submit() { this.send(null); }

    async send(addTo) {
        if (!this.contactEmail) return;
        const title = this.title.trim() || (addTo ? this.found.find((x) => x.short_id === addTo)?.title : "");
        if (!title) return;
        this.sending = true;
        try {
            const c = this.contacts.find((x) => x.value === this.contactEmail);
            const r = await logRequest({
                recordId: this.recordId, type: this.type, title, body: this.body,
                contactEmail: this.contactEmail, contactName: c ? c.name : null, addTo,
            });
            this.dispatchEvent(new ShowToastEvent({
                title: r.added_to_existing ? `Added to ${r.short_id}` : `Logged ${r.short_id}`,
                message: r.added_to_existing ? "This customer now counts toward it in Crumb." : "It's in the Crumb inbox.",
                variant: "success",
            }));
            if (this.isAction) { this.dispatchEvent(new CloseActionScreenEvent()); return; }
            this.title = "";
            this.body = "";
            this.showForm = false;
            this.query = "";
            this.found = [];
            await this.load();
        } catch (e) {
            this.dispatchEvent(new ShowToastEvent({ title: "Not logged", message: words(e), variant: "error" }));
        }
        this.sending = false;
    }
}
