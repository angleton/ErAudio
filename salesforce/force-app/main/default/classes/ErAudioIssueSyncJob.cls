public without sharing class ErAudioIssueSyncJob implements Queueable, Database.AllowsCallouts {
    private List<Id> issueIds;

    public ErAudioIssueSyncJob(List<Id> issueIds) {
        this.issueIds = issueIds;
    }

    public void execute(QueueableContext context) {
        Integer batchSize = issueIds.size() > 100 ? 100 : issueIds.size();
        List<Id> currentIds = new List<Id>();
        List<Id> remainingIds = new List<Id>();
        for (Integer index = 0; index < issueIds.size(); index++) {
            if (index < batchSize) currentIds.add(issueIds[index]);
            else remainingIds.add(issueIds[index]);
        }
        List<ErAudio_Issue__c> records = [
            SELECT Id, Title__c, Body__c, Status__c, GitHub_Key__c, GitHub_Updated__c,
                GitHub_URL__c, GitHub_Created__c, GitHub_Closed__c, Labels__c
            FROM ErAudio_Issue__c WHERE Id IN :currentIds
        ];
        List<ErAudio_Issue__c> updates = new List<ErAudio_Issue__c>();
        Http http = new Http();

        for (ErAudio_Issue__c record : records) {
            ErAudio_Issue__c updateRecord = new ErAudio_Issue__c(Id = record.Id);
            try {
                HttpRequest request = new HttpRequest();
                request.setEndpoint('callout:ErAudio_GitHub_Sync/salesforce-sync');
                request.setMethod('POST');
                request.setHeader('Content-Type', 'application/json');
                request.setTimeout(20000);
                request.setBody(JSON.serialize(new Map<String, Object>{
                    'salesforceId' => record.Id,
                    'githubKey' => record.GitHub_Key__c,
                    'title' => record.Title__c,
                    'body' => record.Body__c == null ? '' : record.Body__c,
                    'status' => record.Status__c,
                    'expectedUpdatedAt' => record.GitHub_Updated__c
                }));
                HttpResponse response = http.send(request);
                if (response.getStatusCode() == 200) {
                    applyGithubIssue(updateRecord, response.getBody());
                } else {
                    updateRecord.Sync_Status__c = response.getStatusCode() == 409 ? 'Conflict' : 'Error';
                    updateRecord.Sync_Error__c = errorMessage(response.getBody(), response.getStatus());
                }
            } catch (Exception error) {
                updateRecord.Sync_Status__c = 'Error';
                updateRecord.Sync_Error__c = error.getMessage();
            }
            updates.add(updateRecord);
        }

        if (!updates.isEmpty()) update updates;
        if (!remainingIds.isEmpty()) {
            System.enqueueJob(new ErAudioIssueSyncJob(remainingIds));
        }
    }

    private static void applyGithubIssue(ErAudio_Issue__c record, String responseBody) {
        Map<String, Object> response = (Map<String, Object>)JSON.deserializeUntyped(responseBody);
        Map<String, Object> issue = (Map<String, Object>)response.get('issue');
        if (issue == null || issue.get('number') == null || issue.get('html_url') == null) {
            throw new CalloutException('GitHub returned an incomplete issue response.');
        }
        record.GitHub_Key__c = 'angleton/ErAudio#' + String.valueOf(issue.get('number'));
        record.GitHub_URL__c = String.valueOf(issue.get('html_url'));
        record.GitHub_Created__c = parseDateTime(issue.get('created_at'));
        record.GitHub_Updated__c = parseDateTime(issue.get('updated_at'));
        record.GitHub_Closed__c = parseDateTime(issue.get('closed_at'));
        List<String> labels = new List<String>();
        for (Object labelValue : (List<Object>)issue.get('labels')) {
            labels.add(String.valueOf(((Map<String, Object>)labelValue).get('name')));
        }
        record.Labels__c = JSON.serialize(labels);
        record.Sync_Status__c = 'Synced';
        record.Sync_Error__c = null;
    }

    private static Datetime parseDateTime(Object value) {
        if (value == null) return null;
        return (Datetime)JSON.deserialize(JSON.serialize(String.valueOf(value)), Datetime.class);
    }

    private static String errorMessage(String responseBody, String fallback) {
        try {
            Map<String, Object> response = (Map<String, Object>)JSON.deserializeUntyped(responseBody);
            if (response.get('error') != null) return String.valueOf(response.get('error')).left(1000);
        } catch (Exception ignored) {
            System.debug(LoggingLevel.WARN, 'GitHub sync returned a non-JSON error response.');
        }
        return fallback.left(1000);
    }
}
