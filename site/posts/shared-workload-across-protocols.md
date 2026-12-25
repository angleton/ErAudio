---
title: "What Changes When Every Protocol Does the Same Work?"
date: 2026-12-25
description: How a Rust multiprotocol server uses one workload simulator to compare six protocols—and why a fairer workload still does not produce a universal winner.
---

When I first compared protocols in my Rust multiprotocol server, SOAP looked surprisingly fast. I wondered whether gRPC would come out ahead if each request had to do more than return a tiny response. The problem was that a comparison is hard to interpret when the handlers do different amounts of application work.

I added a shared workload simulator so all six supported protocols—REST, GraphQL, SOAP, gRPC, FIX, and WebSocket—can ask the same Rust implementation to do controlled work before responding. That makes one part of the comparison more consistent, while leaving the protocols' real differences intact.

## One workload, six ways to request it

The common implementation lives in [`workload.rs`](https://github.com/angleton/multiprotocol-server/blob/main/Rust/src/workload.rs). A request can specify a CPU target from 0 to 100 percent and a duration. The duration is capped at ten minutes. An optional affinity setting asks the server to pin a dedicated worker thread to a logical CPU on supported platforms.

The controls travel through each protocol in its own idiom: HTTP headers for REST, GraphQL, and SOAP; metadata for gRPC; FIX fields for FIX; and the WebSocket upgrade headers for WebSocket. Each handler then reaches the same workload runner. With no workload controls, the handlers keep their normal behavior.

This is not a CPU reservation. The simulator alternates busy work with yielding or sleeping to approximate a share of one logical CPU. The reported CPU percentage is an estimate based on busy wall time, not an operating-system measurement of CPU time. Scheduling delays and timer oversleep can affect it.

## Proving that every handler is wired up

The [controlled-workload BDD scenario](https://github.com/angleton/multiprotocol-server/blob/main/Rust/tests/controlled_workload_steps.rs) sends requests through all six protocols. It checks that each protocol response succeeds and that telemetry reflects the requested workload. That test is useful because a shared helper is only useful if every handler actually calls it.

The test proves the wiring and the behavior of this implementation. It does not prove that six different protocol stacks perform equivalent real-world work. FIX sends a heartbeat, for example, while the HTTP-based protocols and gRPC carry different request shapes. The test is an integration check, not a claim that the protocols have become interchangeable.

## What the measurements showed

The project’s [benchmark report](https://github.com/angleton/multiprotocol-server/blob/main/Rust/benchmarks/README.md) compares a no-work baseline with a request for 30% of one logical CPU for 100 milliseconds. It ran sequential localhost requests on one Windows machine, with 100 measured responses per protocol in each scenario.

| Protocol | Baseline mean (µs) | 30% workload mean (µs) |
| --- | ---: | ---: |
| REST | 135.0 | 108,743.1 |
| GraphQL | 144.8 | 108,800.1 |
| SOAP | 105.6 | 109,105.8 |
| gRPC | 157.9 | 109,178.5 |
| FIX | 292.9 | 109,010.9 |
| WebSocket | 57.2 | 108,794.2 |

In the baseline, WebSocket had the lowest observed mean and SOAP was next; gRPC did not lead this particular run. With the simulated workload, the means clustered around 109 milliseconds, close to the requested 100 milliseconds of work. That is a useful illustration of how application work can dominate small differences in request handling.

It is not evidence that the loaded protocols are equal, or that any one protocol is generally fastest. The benchmark used one machine and a small number of runs; the loaded results were close relative to their uncertainty. The report also notes that the scenarios ran in a fixed order and that the workload snapshots estimate busy wall time rather than measuring operating-system CPU use.

## A better comparison, not a perfect one

Adding the same controlled work makes the comparison more informative, but it does not erase other differences. The benchmark sends a fixed heartbeat for FIX and a payload for the other protocols. It opens a new FIX connection for each request, while WebSocket reuses an upgraded connection and gRPC reuses a channel. SOAP parsing is intentionally lightweight. Those are implementation and connection-lifecycle choices as much as they are protocol characteristics.

The lesson for me is that a benchmark needs to say exactly what it measures. A no-work run can expose the overhead of this server’s handlers and clients. A controlled-work run can show what happens when a common amount of simulated application work is added. Neither is a universal ranking of protocols, and neither substitutes for a workload that resembles a real application.

The shared simulator gives the project a repeatable way to ask a better question: how do these implementations behave when they do comparable work? The answer is more useful when the limits of the experiment travel alongside the numbers.
