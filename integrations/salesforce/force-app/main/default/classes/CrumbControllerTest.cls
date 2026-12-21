@IsTest
private class CrumbControllerTest {

    private class CrumbMock implements HttpCalloutMock {
        Integer status;
        String body;
        String lastPath;
        CrumbMock(Integer status, String body) { this.status = status; this.body = body; }
        public HttpResponse respond(HttpRequest req) {
            lastPath = req.getEndpoint();
            HttpResponse res = new HttpResponse();
            res.setStatusCode(status);
            res.setBody(body);
            return res;
        }
    }

    @TestSetup
    static void data() {
        Account a = new Account(Name = 'Acme');
        insert a;
        insert new Contact(LastName = 'Pat', Email = 'pat@acme.test', AccountId = a.Id);
        insert new Opportunity(Name = 'Expansion', AccountId = a.Id, StageName = 'Prospecting', CloseDate = Date.today().addDays(30));
        insert new Case(Subject = 'Export times out', AccountId = a.Id, SuppliedEmail = 'pat@acme.test');
    }

    @IsTest
    static void listsRequestsForAnOpportunityByItsId() {
        Opportunity o = [SELECT Id FROM Opportunity LIMIT 1];
        CrumbMock mock = new CrumbMock(200, '{"synced":true,"requests":[{"short_id":"FB-1","status_label":"Planned"}]}');
        Test.setMock(HttpCalloutMock.class, mock);
        Test.startTest();
        Map<String, Object> r = CrumbController.getRequests(o.Id);
        Test.stopTest();
        System.assertEquals(true, r.get('synced'));
        System.assert(mock.lastPath.contains('sf_opportunity_id=' + o.Id));
    }

    @IsTest
    static void logsFeedbackFromACaseOnItsAccount() {
        Case c = [SELECT Id, AccountId FROM Case LIMIT 1];
        CrumbMock mock = new CrumbMock(201, '{"ok":true,"short_id":"FB-2"}');
        Test.setMock(HttpCalloutMock.class, mock);
        Test.startTest();
        Map<String, Object> r = CrumbController.logFeedback(c.Id, 'bug', 'Export times out', 'Biggest region', 'pat@acme.test', 'Pat');
        Test.stopTest();
        System.assertEquals('FB-2', r.get('short_id'));
        System.assertEquals(c.AccountId, CrumbController.context(c.Id).get('account'));
    }

    @IsTest
    static void surfacesCrumbsErrorCode() {
        Account a = [SELECT Id FROM Account LIMIT 1];
        Test.setMock(HttpCalloutMock.class, new CrumbMock(400, '{"error":"account_not_synced"}'));
        Test.startTest();
        try {
            CrumbController.logFeedback(a.Id, 'idea', 'x', null, 'pat@acme.test', null);
            System.assert(false, 'expected an error');
        } catch (AuraHandledException e) {
            System.assertEquals('account_not_synced', e.getMessage());
        }
        Test.stopTest();
    }

    @IsTest
    static void listsTheAccountsContacts() {
        Account a = [SELECT Id FROM Account LIMIT 1];
        List<Map<String, String>> contacts = CrumbController.getContacts(a.Id);
        System.assertEquals(1, contacts.size());
        System.assertEquals('pat@acme.test', contacts[0].get('value'));
    }

    @IsTest
    static void sendsTheCaseNumberAndAddsToAnExistingRequest() {
        Case c = [SELECT Id, CaseNumber FROM Case LIMIT 1];
        CrumbMock mock = new CrumbMock(201, '{"ok":true,"short_id":"FB-7","added_to_existing":true}');
        Test.setMock(HttpCalloutMock.class, new BodyMock(mock));
        Test.startTest();
        Map<String, Object> r = CrumbController.logRequest(c.Id, 'bug', 'Scanner', null, 'pat@acme.test', 'Pat', 'FB-7');
        Test.stopTest();
        System.assertEquals(true, r.get('added_to_existing'));
        Map<String, Object> sent = (Map<String, Object>) JSON.deserializeUntyped(lastBody);
        System.assertEquals('FB-7', sent.get('add_to'));
        System.assertEquals(c.CaseNumber, sent.get('sf_case_number'));
        System.assert(sent.containsKey('related_records'));
    }

    @IsTest
    static void listsACasesRequestsByItsId() {
        Case c = [SELECT Id FROM Case LIMIT 1];
        CrumbMock mock = new CrumbMock(200, '{"synced":true,"requests":[]}');
        Test.setMock(HttpCalloutMock.class, mock);
        Test.startTest();
        CrumbController.getRequests(c.Id);
        Test.stopTest();
        System.assert(mock.lastPath.contains('sf_case_id=' + c.Id));
    }

    @IsTest
    static void searchesRequests() {
        CrumbMock mock = new CrumbMock(200, '{"items":[{"short_id":"FB-3","title":"Scanner"}]}');
        Test.setMock(HttpCalloutMock.class, mock);
        Test.startTest();
        Map<String, Object> r = CrumbController.searchRequests('scan ner');
        Map<String, Object> none = CrumbController.searchRequests('s');
        Test.stopTest();
        System.assertEquals(1, ((List<Object>) r.get('items')).size());
        System.assert(mock.lastPath.contains('query=scan+ner'));
        System.assertEquals(0, ((List<Object>) none.get('items')).size());
    }

    // The last request body BodyMock saw. Apex inner classes can't hold statics.
    static String lastBody;

    // Keeps the request body, for the payload checks.
    private class BodyMock implements HttpCalloutMock {
        CrumbMock wrapped;
        BodyMock(CrumbMock wrapped) { this.wrapped = wrapped; }
        public HttpResponse respond(HttpRequest req) { CrumbControllerTest.lastBody = req.getBody(); return wrapped.respond(req); }
    }
}
