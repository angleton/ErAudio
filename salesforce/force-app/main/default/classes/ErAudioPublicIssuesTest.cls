@IsTest
private class ErAudioPublicIssuesTest {
    @IsTest
    static void readsPagesAndRejectsInvalidCursors() {
        PermissionSet permission = [SELECT Id FROM PermissionSet WHERE Name = 'ErAudio_Issue_Tracker'];
        Id userId = UserInfo.getUserId();
        if ([SELECT COUNT() FROM PermissionSetAssignment WHERE AssigneeId = :userId AND PermissionSetId = :permission.Id] == 0) {
            System.runAs(new User(Id = userId)) {
                insert new PermissionSetAssignment(AssigneeId = userId, PermissionSetId = permission.Id);
            }
        }
        List<ErAudio_Issue__c> records = new List<ErAudio_Issue__c>();
        for (Integer i = 0; i < 101; i++) {
            records.add(new ErAudio_Issue__c(
                Title__c = 'Public test ' + i,
                Body__c = 'Description ' + i,
                Status__c = 'Open',
                GitHub_Key__c = 'angleton/ErAudio#' + (i + 1),
                GitHub_URL__c = 'https://github.com/angleton/ErAudio/issues/' + (i + 1),
                GitHub_Updated__c = System.now()
            ));
        }
        insert records;
        System.runAs(new User(Id = UserInfo.getUserId())) {
            RestContext.request = new RestRequest();
            RestContext.response = new RestResponse();

            ErAudioPublicIssues.IssuePage first = ErAudioPublicIssues.getIssues();
            System.assertEquals(100, first.records.size());
            System.assertNotEquals(null, first.nextCursor);
            Map<Id, ErAudio_Issue__c> originals = new Map<Id, ErAudio_Issue__c>(records);
            ErAudio_Issue__c original = originals.get(Id.valueOf(first.records[0].Id));
            System.assertEquals(original.Body__c, first.records[0].body);
            System.assertEquals(original.GitHub_Key__c, first.records[0].githubKey);
            System.assertEquals(original.GitHub_URL__c, first.records[0].githubUrl);
            RestContext.request.params.put('after', first.nextCursor);
            ErAudioPublicIssues.IssuePage second = ErAudioPublicIssues.getIssues();
            System.assertEquals(1, second.records.size());
            System.assertEquals(null, second.nextCursor);
            System.assertNotEquals(first.records[99].Id, second.records[0].Id);

            RestContext.request.params.put('after', 'not-an-id');
            System.assertEquals(null, ErAudioPublicIssues.getIssues());
            System.assertEquals(400, RestContext.response.statusCode);
            RestContext.request.params.put('after', UserInfo.getUserId());
            System.assertEquals(null, ErAudioPublicIssues.getIssues());
            System.assertEquals(400, RestContext.response.statusCode);
        }
    }
}
