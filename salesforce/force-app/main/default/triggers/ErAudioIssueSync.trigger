trigger ErAudioIssueSync on ErAudio_Issue__c (before insert, before update, after insert, after update) {
    if (Trigger.isBefore) {
        for (ErAudio_Issue__c issue : Trigger.new) {
            ErAudio_Issue__c previous = Trigger.isUpdate ? Trigger.oldMap.get(issue.Id) : null;
            Boolean contentChanged = Trigger.isUpdate && (issue.Title__c != previous.Title__c
                || issue.Body__c != previous.Body__c || issue.Status__c != previous.Status__c);
            Boolean sameGithubVersion = Trigger.isUpdate && issue.GitHub_Updated__c == previous.GitHub_Updated__c;
            Boolean retry = Trigger.isUpdate && !contentChanged && sameGithubVersion
                && (previous.Sync_Status__c == 'Error' || previous.Sync_Status__c == 'Conflict');
            Boolean needsSync = Trigger.isInsert
                ? issue.GitHub_Updated__c == null
                : sameGithubVersion && (contentChanged || retry);
            if (needsSync) {
                issue.Sync_Status__c = 'Pending';
                issue.Sync_Error__c = null;
            }
        }
    }

    if (Trigger.isAfter) {
        List<Id> issueIds = new List<Id>();
        for (ErAudio_Issue__c issue : Trigger.new) {
            ErAudio_Issue__c previous = Trigger.isUpdate ? Trigger.oldMap.get(issue.Id) : null;
            Boolean contentChanged = Trigger.isUpdate && (issue.Title__c != previous.Title__c
                || issue.Body__c != previous.Body__c || issue.Status__c != previous.Status__c);
            Boolean sameGithubVersion = Trigger.isUpdate && issue.GitHub_Updated__c == previous.GitHub_Updated__c;
            Boolean retry = Trigger.isUpdate && !contentChanged && sameGithubVersion
                && (previous.Sync_Status__c == 'Error' || previous.Sync_Status__c == 'Conflict');
            Boolean needsSync = Trigger.isInsert
                ? issue.GitHub_Updated__c == null
                : sameGithubVersion && (contentChanged || retry);
            if (needsSync) issueIds.add(issue.Id);
        }
        if (!issueIds.isEmpty()) System.enqueueJob(new ErAudioIssueSyncJob(issueIds));
    }
}
