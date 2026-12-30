---
title: "Choosing a Protocol: Tradeoffs Across the Multiprotocol Server"
date: 2026-12-30
description: A practical comparison of REST, GraphQL, SOAP, gRPC, FIX, and WebSocket, including likely additions for a server built to test real protocol choices.
---

The [first post about this project](/blog/shared-workload-across-protocols/) described a shared workload and a fairer way to test six protocol implementations. The results showed that application work can dominate small differences in request handling. They did not, however, explain why someone might choose one protocol over another.

My Rust [multiprotocol server](https://github.com/angleton/multiprotocol-server) currently implements REST, GraphQL, SOAP, gRPC, FIX, and WebSocket. They are useful to compare because they represent several communication models, not merely several ways to send JSON.

## REST: the broad baseline

REST is an architectural style, usually carried over HTTP. It exposes resources and uses HTTP methods and status codes to describe operations.

**Advantages:** REST is broadly understood, easy to inspect with ordinary tools, and supported by almost every platform and proxy. Caches, load balancers, monitoring systems, and API gateways already understand HTTP resources and status codes.

**Disadvantages:** A resource-oriented interface can require several requests when a client needs a composed view of several resources. A REST API also needs explicit documentation and conventions for filtering, pagination, versioning, authentication, and errors; HTTP provides useful primitives, but it does not define every application contract.

**Best fit:** Public APIs, CRUD-style services, integrations, and systems where interoperability and operational simplicity matter more than a highly specialized wire format.

In this project, REST is the simple request/response baseline. It is also the protocol most likely to be understood by a developer encountering the server for the first time.

## GraphQL: one endpoint, shaped responses

GraphQL lets a client submit a typed query describing exactly what data it wants.

**Advantages:** It can reduce over-fetching and under-fetching, make complex client queries composable, and provide a generated schema that documents the available types and fields. It is useful for applications where clients need substantially different views of related data.

**Disadvantages:** A flexible query language adds execution complexity. Without careful limits, GraphQL can expose expensive queries, deep relationships, authorization-sensitive fields, or large response graphs. Caching and observability are also more complicated than for ordinary resource URLs.

**Best fit:** Application backends with varied clients and a substantial graph of related resources.

GraphQL is not automatically faster or more efficient than REST. It shifts work toward query parsing and execution, and a poorly designed schema can move complexity without reducing it. It is most valuable when the client really needs flexible response shapes.

## gRPC: a typed RPC system

gRPC uses Protocol Buffers and HTTP/2 to provide named remote procedure calls with typed contracts.

**Advantages:** Strong schemas, generated clients, bidirectional streaming, deadline and cancellation support, and efficient binary payloads make gRPC attractive for service-to-service communication. It is particularly useful when teams want to catch interface mismatches at build or generation time.

**Disadvantages:** Binary messages are less convenient for ad hoc inspection than JSON or XML. HTTP/2 behavior may interact poorly with old proxies or expose teams to transport and connection-management complexity. Browser support is available mainly through gRPC-Web rather than the native server stack.

**Best fit:** Internal microservices, language-neutral service contracts, streaming APIs, and environments where generated clients and typed errors are valuable.

gRPC's main strength is not merely "smaller JSON." It is the combination of schemas, RPC semantics, HTTP/2, streaming, and ecosystem tooling.

## SOAP: structured XML contracts

SOAP is an XML messaging protocol that carries structured envelopes and standards-oriented contracts, often over HTTP.

**Advantages:** SOAP has explicit message structure and a strong contract ecosystem. Features and conventions around XML schemas, security, addressing, and formal tooling can matter in organizations that already standardize on them.

**Disadvantages:** XML is verbose, tooling and parsing are heavier, and SOAP-based designs can become difficult to change. Many of the protocol's features are not needed for a modern small API, and the operational and development cost can outweigh them.

**Best fit:** Established enterprise or regulated integrations that explicitly require SOAP and its surrounding standards.

SOAP is not inherently a bad protocol. It is often a poor fit when teams choose it merely by habit. The project preserves its distinctive XML contract rather than pretending it is just another JSON endpoint.

## FIX: a session protocol for financial markets

FIX is the least "web-like" protocol in this server, but it is an important example of what protocol fit means. It is a session-oriented, message-based protocol used extensively in electronic trading.

**Advantages:** FIX has ordered messages, sequence numbers, heartbeats, session recovery, and long-established financial semantics. Those features are meaningful for a trading system that must reconnect, detect gaps, and recover without silently losing state.

**Disadvantages:** FIX is specialized. Its tag-value syntax, session lifecycle, and recovery rules require domain knowledge. It is overbuilt for an ordinary CRUD API and can be unnecessarily rigid outside financial markets.

**Best fit:** Trading and financial-infrastructure connections that need FIX-compatible interoperability.

The server's FIX implementation is representative rather than a complete trading stack. It demonstrates that reliable message sequencing and session semantics can matter more than payload format.

## WebSocket: persistent bidirectional communication

WebSocket upgrades an HTTP connection to a persistent full-duplex channel.

**Advantages:** A WebSocket connection is efficient for interactive applications that exchange many small messages, and the server can push updates without polling or maintaining separate request/response calls.

**Disadvantages:** It introduces connection state, reconnect behavior, heartbeats, authentication planning, capacity concerns, and application-level protocol design. Load balancing and operational monitoring are also more involved than for simple HTTP requests.

**Best fit:** Chat, live dashboards, collaborative editing, multiplayer interactions, streaming telemetry, and any application with frequent bidirectional traffic.

WebSocket is a transport for application messages, not a complete API style. Teams still need to decide how messages are identified, acknowledged, validated, ordered, retried, and secured.

## A practical way to choose

The most useful distinction is not "fast versus slow." It is the communication model and the lifetime of the exchange:

| Need | Usually strongest fit |
| --- | --- |
| Public, cacheable resources | REST |
| Flexible client-shaped queries | GraphQL |
| Typed service-to-service RPC | gRPC |
| SOAP-required enterprise contracts | SOAP |
| Persistent, ordered financial sessions | FIX |
| Frequent two-way interactive traffic | WebSocket |

That table is a starting point, not a verdict. Security boundaries, existing infrastructure, browser requirements, generated tooling, caching, observability, and team familiarity can outweigh a protocol's theoretical advantages.

## What appears to be missing

This project covers many important communication models, but it does not cover every notable protocol that a modern server might encounter.

The clearest omission is **Server-Sent Events**. SSE uses ordinary HTTP for a server-to-client event stream. It is simpler than WebSocket for one-way live updates and works naturally with HTTP infrastructure, while reconnect and event IDs are built into the browser API. It would be a strong candidate because streaming dashboards and notifications can use it as a narrower, easier alternative to WebSocket.

The project also does not implement **webhooks**. Webhooks are event callbacks sent as HTTP POST requests rather than a persistent connection or RPC method. They are widely used by SaaS and developer platforms. The tradeoff is operational: delivery needs retries, signing, duplicate detection, sequencing, and endpoint security.

**MQTT** is another significant omission, especially for IoT and edge telemetry. Its publish/subscribe model and broker topology address different problems from the current server's request/response or peer-style implementations. It is a legitimate candidate for comparison, although it is less central to ordinary browser-facing web applications.

**AMQP** remains important in enterprise messaging and brokered integrations. It offers durable queues and flexible routing but adds broker operations and a more complex deployment model. **Apache Kafka** is also highly relevant for event streams and data pipelines, but it is better understood as a distributed event platform than a direct replacement for an application API.

**HTTP/3 and QUIC** would be a different kind of addition. They improve transport behavior and connection setup rather than replacing REST, GraphQL, or gRPC as an application model. gRPC already has a path to HTTP/3 adoption; a fair project comparison would test the transport underneath protocols rather than treat QUIC as just another API.

There are newer options worth watching as well. **WebTransport**, built on HTTP/3, could support low-latency sessions and datagram-style communication, but it is not as mature or widely deployed as WebSocket for general application use. **WebRTC** is valuable for peer-to-peer media and data, though its signaling and NAT-traversal requirements make it a specialized category rather than a general API protocol.

So, not every widely known protocol is missing, and not every newer protocol warrants an implementation today. The project has not covered the complete protocol landscape, but it already has good coverage of several major API and messaging families. The missing candidates with the strongest practical case are SSE and webhooks for HTTP-based applications, plus MQTT or AMQP for messaging and IoT.

## Where the project goes next

I would add protocols for a clear use case rather than for protocol-counting. SSE would test a simple one-way server stream. Webhooks would test event delivery, retries, signing, and duplication. MQTT would test brokered publish/subscribe communication. Each would also reveal implementation concerns that are hidden by only measuring function calls and HTTP request latency.

The project will continue to watch established alternatives that reach noticeable market share or occupy a durable niche. WebTransport and HTTP/3 deserve attention, but only where their practical ecosystem support is clear enough to justify the implementation and test work.

Protocol comparisons are easiest to misread when they reduce to a winner. The more useful result is matching a communication model to the constraints of an application: lifecycle, audience, existing infrastructure, data shape, reliability, and operational cost. The current server makes those differences concrete, and the next protocol added should demonstrate another one—not merely add another library to the table.
