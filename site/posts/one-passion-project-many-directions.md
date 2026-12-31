---
title: "One Passion Project, Many Directions"
date: 2026-12-31
description: A year-end look at ErAudio, a Rust multiprotocol server and its C#/.NET port, the ideas taking shape next, and the tools built along the way.
---

ErAudio is still the project closest to my heart. Its original goal remains the same: make listening measurable. I want to know not only which videos I opened, but which parts I actually listened to—and to keep that record useful over time.

The browser player remains the easiest way in: no installation or extension required. The optional Windows desktop app brings much of the same experience into a native shell, while the shared listening-history service can connect sessions across devices. Recent work has included the unglamorous details that make a project more dependable, from update recovery to clearer behavior when the YouTube player cannot stay visible. A small improvement to sharing just went live, too: a link can now put a video ID directly in the path, like `ericangleton.com/dwDQAdNgyCA`, and still open the player with that video.

## Comparing protocols, then changing languages

ErAudio is not the only project where I have been asking how software should communicate. My [Rust multiprotocol server](https://github.com/angleton/multiprotocol-server) implements REST, GraphQL, SOAP, gRPC, FIX, and WebSocket. A [recent post compares the tradeoffs among those protocols](/blog/protocol-tradeoffs-for-multiprotocol-server/); an [earlier experiment](/blog/shared-workload-across-protocols/) looked at how a common workload changes the comparison.

The point is not to crown one protocol the winner. The server makes different communication models concrete, then uses shared work and tests to make the comparison more useful without pretending the protocols are interchangeable.

I have also started a [C#/.NET 8 port, `MultiprotocolServerCSharpDotnet`](https://github.com/angleton/MultiprotocolServerCSharpDotnet). It uses ASP.NET Core for the web protocols, a separate HTTP/2 endpoint for gRPC, and a TCP listener for FIX. The Rust and C# versions share Gherkin scenarios, so the same behavioral examples can exercise both implementations. Rebuilding the same ideas in another ecosystem is a useful test of whether the design is portable—or whether it was relying on assumptions that only made sense in one language.

## Ideas taking shape

Some of the next projects are still concepts rather than finished applications.

**Ruins Movies** asks a simple question: what if people could discuss the things that ruin movies without spoiling them for everyone else? One starting point is a community page where people associate a movie with its trailers and vote on whether each trailer gives too much away. Those votes would report community opinion, not an automated verdict. The [concept notes](https://github.com/angleton/ErAudio/tree/main/ruinsmovies) collect the open questions around identity, moderation, movie data, and spoiler-safe contributions.

**TA**, or T-Anglee, explores crowdsourced technical analysis: how to define a pattern clearly, let it be identified independently, and test it against market outcomes. The aim is to evaluate ideas, not to turn the project into a trading system.

**GitHub/Salesforce sync** has moved further than a concept. What began as an ErAudio-specific issue mirror has been extracted into a [reusable connector](https://github.com/angleton/github-salesforce-sync). GitHub remains the authoritative issue store, while Salesforce can act as an editable mirror for selected fields. The connector adds a queue and retries so a temporary service failure does not have to lose an update.

## Better tools for the work around the work

Good engineering is also about making everyday operations less fragile. [PowerShell](https://github.com/angleton/PowerShell/tree/feature/firefox-open-tabs) has been a practical part of that, especially on Windows: scripts and tests now help inspect, preview, back up, and carefully apply browser-favorites changes across profiles. I like automation best when its safeguards and recovery path are part of the design—not something left for the operator to invent afterward. That same mindset carries into build, test, and deployment work across projects.

For a much lower-level view of reliability, [Netstack Diagnostics](https://github.com/angleton/netstack-diagnostics) reads classic packet captures and reasons upward from Ethernet through IP to TCP, UDP, and ICMP. It includes its own small PCAP reader and synthetic broken-packet fixtures, so the tests can exercise diagnosis without depending on real captures or a GUI analyzer.

And then there was Erlang: a deliberately small foray into a new language, using an immutable map as an in-memory CRUD store and EUnit to test it. It was not an attempt to launch another product. Sometimes a short, complete example is enough to learn a different way of thinking.

## One thread through all of it

These projects do not all need to become products, and they do not all need to use the same language. ErAudio is the enduring passion project; the protocol server, movie idea, TA experiments, and lower-level tools are different ways of exploring questions that keep coming up: how do we measure behavior, make systems understandable, and build confidence that they work?

The best outcome is not a longer list of repositories. It is a clearer idea, a repeatable test, or a tool that makes the next problem easier to reason about—and then bringing that learning back to the work I care about most.
