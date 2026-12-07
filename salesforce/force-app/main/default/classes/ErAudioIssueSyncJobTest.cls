@IsTest
private class ErAudioIssueSyncJobTest {
    private class SyncedResponse implements HttpCalloutMock {
        public HttpResponse respond(HttpRequest request) {
            System.assertEquals('callout:ErAudio_GitHub_Sync/salesforce-sync', request.getEndpoint());
            System.assertEquals('POST', request.getMethod());
            Map<String, Object> sent = (Map<String, Object>)JSON.deserializeUntyped(request.getBody());
            System.assertEquals('New issue', sent.get('title'));
            HttpResponse response = new HttpResponse();
            response.setStatusCode(200);
            response.setBody('{"issue":{"number":73,"title":"New issue","body":"Description","state":"open","labels":[{"name":"bug"}],"html_url":"https://github.com/angleton/ErAudio/issues/73","created_at":"2026-12-01T10:00:00Z","updated_at":"2026-12-02T11:00:00Z","closed_at":null}}');
            return response;
        }
    }

    private class ConflictResponse implements HttpCalloutMock {
        public HttpResponse respond(HttpRequest request) {
            HttpResponse response = new HttpResponse();
            response.setStatusCode(409);
            response.setBody('{"error":"This issue changed on GitHub since Salesforce last loaded it."}');
            return response;
        }
    }

    @IsTest
    static void createsGithubIssueAndStoresSyncMetadata() {
        Test.setMock(HttpCalloutMock.class, new SyncedResponse());
        Test.startTest();
        ErAudio_Issue__c issue = new ErAudio_Issue__c(Title__c = 'New issue', Body__c = 'Description', Status__c = 'Open');
        insert issue;
        Test.stopTest();

        issue = [SELECT GitHub_Key__c, GitHub_URL__c, GitHub_Updated__c, Labels__c, Sync_Status__c, Sync_Error__c
            FROM ErAudio_Issue__c WHERE Id = :issue.Id];
        System.assertEquals('angleton/ErAudio#73', issue.GitHub_Key__c);
        System.assertEquals('https://github.com/angleton/ErAudio/issues/73', issue.GitHub_URL__c);
        System.assertEquals(Datetime.newInstanceGmt(2026, 12, 2, 11, 0, 0), issue.GitHub_Updated__c);
        System.assertEquals('[{"name":"bug"}]', issue.Labels__c);
        System.assertEquals('Synced', issue.Sync_Status__c);
        System.assertEquals(null, issue.Sync_Error__c);
    }

    @IsTest
    static void marksConcurrentGithubChangesAsConflict() {
        Test.setMock(HttpCalloutMock.class, new ConflictResponse());
        Test.startTest();
        ErAudio_Issue__c issue = new ErAudio_Issue__c(Title__c = 'New issue', Status__c = 'Open');
        insert issue;
        Test.stopTest();

        issue = [SELECT Sync_Status__c, Sync_Error__c FROM ErAudio_Issue__c WHERE Id = :issue.Id];
        System.assertEquals('Conflict', issue.Sync_Status__c);
        System.assert(issue.Sync_Error__c.contains('changed on GitHub'));
    }
}
