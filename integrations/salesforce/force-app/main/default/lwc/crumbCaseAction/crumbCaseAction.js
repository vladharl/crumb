import { LightningElement, api } from "lwc";

// The Case quick action ("Crumb request") in the Service Console: the Crumb
// component with its form open, closing once the request is logged.
export default class CrumbCaseAction extends LightningElement {
    @api recordId;
}
