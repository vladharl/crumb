/**
 * Server side of the Crumb component on Account, Opportunity and Case pages.
 * Calls Crumb's REST API v2 through the Crumb named credential, which holds
 * the API key. Crumb finds the account by its Salesforce Id, so the account
 * must have come through Crumb's Salesforce sync first.
 */
public with sharing class CrumbController {

    public class CrumbException extends Exception {}

    // An error the component can read: getMessage() of a plain
    // AuraHandledException says "Script-thrown exception".
    private static AuraHandledException fail(String code) {
        AuraHandledException e = new AuraHandledException(code);
        e.setMessage(code);
        return e;
    }

    // The record's account and deal: an Account is itself, an Opportunity and
    // a Case point at theirs.
    @TestVisible
    private static Map<String, Id> context(Id recordId) {
        Map<String, Id> ctx = new Map<String, Id>();
        String kind = recordId.getSObjectType().getDescribe().getName();
        if (kind == 'Account') {
            ctx.put('account', recordId);
        } else if (kind == 'Opportunity') {
            Opportunity o = [SELECT AccountId FROM Opportunity WHERE Id = :recordId WITH USER_MODE LIMIT 1];
            ctx.put('account', o.AccountId);
            ctx.put('opportunity', recordId);
        } else if (kind == 'Case') {
            Case c = [SELECT AccountId FROM Case WHERE Id = :recordId WITH USER_MODE LIMIT 1];
            ctx.put('account', c.AccountId);
        }
        return ctx;
    }

    private static Object send(String method, String path, Map<String, Object> body) {
        HttpRequest req = new HttpRequest();
        req.setEndpoint('callout:Crumb' + path);
        req.setMethod(method);
        req.setTimeout(20000);
        req.setHeader('Accept', 'application/json');
        if (body != null) {
            req.setHeader('Content-Type', 'application/json');
            req.setBody(JSON.serialize(body));
        }
        HttpResponse res = new Http().send(req);
        Object parsed = String.isBlank(res.getBody()) ? null : JSON.deserializeUntyped(res.getBody());
        if (res.getStatusCode() >= 300) {
            String code = 'crumb_error';
            if (parsed instanceof Map<String, Object>) {
                Object e = ((Map<String, Object>) parsed).get('error');
                if (e != null) code = String.valueOf(e);
            }
            throw new CrumbException(code);
        }
        return parsed;
    }

    /** The requests behind this record, with their status. On a Case, the
     *  ones logged from or added to it come first. */
    @AuraEnabled
    public static Map<String, Object> getRequests(Id recordId) {
        Map<String, Id> ctx = context(recordId);
        if (!ctx.containsKey('account')) {
            return new Map<String, Object>{ 'synced' => false, 'requests' => new List<Object>() };
        }
        String q = ctx.containsKey('opportunity')
            ? 'sf_opportunity_id=' + ctx.get('opportunity')
            : 'sf_account_id=' + ctx.get('account');
        if (recordId.getSObjectType() == Case.SObjectType) q += '&sf_case_id=' + recordId;
        try {
            return (Map<String, Object>) send('GET', '/api/v2/salesforce/requests?' + q, null);
        } catch (Exception e) {
            throw fail(e.getMessage());
        }
    }

    /** Log a customer request from this record. A Case's contact is the default. */
    @AuraEnabled
    public static Map<String, Object> logFeedback(Id recordId, String type, String title, String body, String contactEmail, String contactName) {
        return logRequest(recordId, type, title, body, contactEmail, contactName, null);
    }

    /** Return orders (RMAs) on a Case, when the org has the ReturnOrder object. */
    @TestVisible
    private static List<Map<String, Object>> returnOrders(Id caseId) {
        List<Map<String, Object>> out = new List<Map<String, Object>>();
        if (!Schema.getGlobalDescribe().containsKey('ReturnOrder')) return out;
        for (SObject r : Database.queryWithBinds(
            'SELECT Id, ReturnOrderNumber FROM ReturnOrder WHERE CaseId = :caseId WITH USER_MODE ORDER BY CreatedDate LIMIT 20',
            new Map<String, Object>{ 'caseId' => caseId }, AccessLevel.USER_MODE)) {
            out.add(new Map<String, Object>{ 'object' => 'ReturnOrder', 'id' => r.Id, 'label' => (String) r.get('ReturnOrderNumber') });
        }
        return out;
    }

    /** Log a request, or add this record to an existing one with addTo (FB-12).
     *  From a Case, the Case number and its return orders go with it. */
    @AuraEnabled
    public static Map<String, Object> logRequest(Id recordId, String type, String title, String body, String contactEmail, String contactName, String addTo) {
        Map<String, Id> ctx = context(recordId);
        if (!ctx.containsKey('account')) throw fail('no_account');
        Map<String, Object> payload = new Map<String, Object>{
            'sf_account_id' => ctx.get('account'),
            'sf_record_id' => recordId,
            'contact_email' => contactEmail,
            'contact_name' => contactName,
            'type' => type,
            'title' => title,
            'body' => body
        };
        if (ctx.containsKey('opportunity')) payload.put('sf_opportunity_id', ctx.get('opportunity'));
        if (String.isNotBlank(addTo)) payload.put('add_to', addTo);
        if (recordId.getSObjectType() == Case.SObjectType) {
            Case c = [SELECT CaseNumber FROM Case WHERE Id = :recordId WITH USER_MODE LIMIT 1];
            payload.put('sf_case_number', c.CaseNumber);
            payload.put('related_records', returnOrders(recordId));
        }
        try {
            return (Map<String, Object>) send('POST', '/api/v2/salesforce/feedback', payload);
        } catch (Exception e) {
            throw fail(e.getMessage());
        }
    }

    /** Requests matching some text, to add this record to one. */
    @AuraEnabled
    public static Map<String, Object> searchRequests(String query) {
        if (String.isBlank(query) || query.trim().length() < 2) return new Map<String, Object>{ 'items' => new List<Object>() };
        try {
            return (Map<String, Object>) send('GET', '/api/v2/items/search?limit=8&query=' + EncodingUtil.urlEncode(query.trim(), 'UTF-8'), null);
        } catch (Exception e) {
            throw fail(e.getMessage());
        }
    }

    /** The contacts the rep can pick as the customer, a Case's own contact first. */
    @AuraEnabled(cacheable=true)
    public static List<Map<String, String>> getContacts(Id recordId) {
        Map<String, Id> ctx = context(recordId);
        List<Map<String, String>> out = new List<Map<String, String>>();
        Id accountId = ctx.get('account');
        if (accountId == null) return out;
        String first;
        if (recordId.getSObjectType() == Case.SObjectType) {
            Case c = [SELECT ContactEmail FROM Case WHERE Id = :recordId WITH USER_MODE LIMIT 1];
            first = c.ContactEmail;
        }
        for (Contact c : [SELECT Name, Email FROM Contact WHERE AccountId = :accountId AND Email != null WITH USER_MODE ORDER BY LastModifiedDate DESC LIMIT 50]) {
            Map<String, String> m = new Map<String, String>{ 'label' => c.Name + ' · ' + c.Email, 'value' => c.Email, 'name' => c.Name };
            if (c.Email == first) out.add(0, m); else out.add(m);
        }
        return out;
    }
}
