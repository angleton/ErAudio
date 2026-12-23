Feature: Desktop diagnostics remain local and bounded

  Scenario: Desktop and playback events are recorded in the installation
    Given a writable installation
    When the desktop starts and playback begins
    Then both events appear in the installation logs
    And the startup event includes the application version
    And the records contain no video details or audio

  Scenario: Older diagnostics are bounded
    Given a writable installation with small log limits
    When many desktop events are recorded
    Then the number and size of log files remain bounded

  Scenario: An unwritable logs location reports an error
    Given the logs location is not a directory
    When desktop logging starts
    Then logging reports a failure

  Scenario: Frontend startup performance is recorded without browsing details
    Given a writable installation
    When the desktop reports its frontend startup time
    Then the frontend startup measurement is recorded without video details
