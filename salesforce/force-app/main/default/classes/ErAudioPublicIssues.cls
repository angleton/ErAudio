@RestResource(urlMapping='/eraudio/issues')
global with sharing class ErAudioPublicIssues {
    global class Issue {
        global String Id;
        global String Name;
        global String title;
        global String body;
        global String status;
        global String labels;
        global String githubKey;
        global String githubUrl;

        Issue(ErAudio_Issue__c record) {
            Id = record.Id;
            Name = record.Name;
            title = record.Title__c;
            body = record.Body__c;
            status = record.Status__c;
            labels = record.Labels__c;
            githubKey = record.GitHub_Key__c;
            githubUrl = record.GitHub_URL__c;
        }
    }

    global class IssuePage {
        global List<Issue> records = new List<Issue>();
        global String nextCursor;
    }

    @HttpGet
    global static IssuePage getIssues() {
        String after = RestContext.request.params.get('after');
        Id cursor;
        if (String.isNotBlank(after)) {
            try {
                cursor = Id.valueOf(after);
            } catch (StringException error) {
                RestContext.response.statusCode = 400;
                return null;
            }
            if (cursor.getSObjectType() != ErAudio_Issue__c.SObjectType) {
                RestContext.response.statusCode = 400;
                return null;
            }
        }

        List<ErAudio_Issue__c> records;
        if (cursor == null) {
            records = [
                SELECT Id, Name, Title__c, Body__c, Status__c, Labels__c, GitHub_Key__c, GitHub_URL__c
                FROM ErAudio_Issue__c WITH USER_MODE ORDER BY Id LIMIT 100
            ];
        } else {
            records = [
                SELECT Id, Name, Title__c, Body__c, Status__c, Labels__c, GitHub_Key__c, GitHub_URL__c
                FROM ErAudio_Issue__c WHERE Id > :cursor WITH USER_MODE ORDER BY Id LIMIT 100
            ];
        }

        IssuePage page = new IssuePage();
        for (ErAudio_Issue__c record : records) page.records.add(new Issue(record));
        if (records.size() == 100) page.nextCursor = records[records.size() - 1].Id;
        return page;
    }
}
