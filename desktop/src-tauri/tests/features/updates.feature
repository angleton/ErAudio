Feature: Download desktop updates without interrupting playback

  Scenario: A signed update is downloaded only once while the app runs
    Given the update service has a signed installer
    When the desktop checks for updates twice
    Then the signed installer is ready
    And the installer was downloaded once

  Scenario: An invalid download is rejected and retried
    Given the update service has a signed installer
    And the installer download is corrupted
    When the desktop checks for updates
    Then the update is rejected because its signature is invalid
    When the installer download is repaired
    And the desktop checks for updates
    Then the signed installer is ready
    And the installer was downloaded twice

  Scenario: A temporary check failure preserves an already verified download
    Given the update service has a signed installer
    When the desktop checks for updates
    Then the signed installer is ready
    When the update service temporarily fails
    And the desktop checks for updates
    Then the update check fails
    When the update service recovers
    And the desktop checks for updates
    Then the signed installer is ready
    And the installer was downloaded once

  Scenario: An oversized download is rejected
    Given the update service has a signed installer
    And the installer is larger than the download limit
    When the desktop checks for updates
    Then the update is rejected because it exceeds the size limit

  Scenario: Production rejects an insecure installer URL
    Given the update service has a signed installer
    And the production download client is used
    When the desktop checks for updates
    Then the update check fails
    And the feed was checked without downloading the installer
