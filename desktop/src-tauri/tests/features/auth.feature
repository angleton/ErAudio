Feature: Desktop Google sign-in in the system browser

  Scenario: A listener accepts the matching authorization response
    Given desktop sign-in is started for listening history
    Then the authorization request uses a loopback callback and PKCE
    When the browser returns the matching authorization response
    Then ErAudio receives the authorization code

  Scenario: YouTube access is requested only when selected
    Given desktop sign-in is started with YouTube access
    Then the authorization request includes read-only YouTube access

  Scenario: An unrelated callback does not finish sign-in
    Given desktop sign-in is started for listening history
    When an unrelated callback arrives before the matching response
    Then ErAudio receives the authorization code

  Scenario: The user declines Google sign-in
    Given desktop sign-in is started for listening history
    When the browser returns a denial
    Then ErAudio reports that sign-in was not completed
