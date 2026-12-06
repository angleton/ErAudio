# Ruins Movies

An idea for a browser-based site where people can discuss things that ruin
movies and check whether a trailer spoils a movie before they watch it. This
directory is a placeholder for the idea; the application has not been built.

## Core idea

- Users submit a link to a movie on IMDb and associate it with a YouTube trailer.
- A movie can have multiple trailers, each with its own votes on whether it
  spoils the movie.
- Visitors can see the results before watching the trailer, without revealing
  the spoiler itself.
- A page can present a supposition, such as "Movie trailers reveal too much,"
  with separate agree/disagree votes and visible counts.
- Users could explain their views in text contributions. A shared subject or
  movie page could collect multiple people's explanations, while a personal
  page could collect one user's contributions. Hide potentially revealing
  details behind a spoiler warning.
- Start with text-only contributions; user image uploads can be considered
  later. YouTube trailers can still be embedded.
- Google sign-in could be required to create pages, contribute, submit links,
  or vote; browsing could remain public. A user could have one changeable vote
  per trailer and one changeable vote per page. Trailer and page votes are
  separate.

These are community opinions, not an automated determination of whether a
trailer contains spoilers.

## Possible approach

- Embed YouTube trailers using the official player, and link directly to IMDb
  rather than scraping its site.
- Store user-submitted movie/trailer associations and votes in a database.
  Cloudflare Workers and D1 are candidates, with free-tier limits shared with
  other services on the account.
- Consider looking up IMDb IDs through TMDB to check whether a submission is a
  movie. TMDB is free for noncommercial use with attribution, but it is not an
  authoritative or complete copy of IMDb; a reliable verification policy still
  needs to be decided.
- Reuse Google sign-in and token-verification building blocks from ErAudio where
  appropriate, while keeping listening history, votes, and permissions separate.
  Google sign-in does not require access to a user's YouTube account.
- Consider a server-enforced daily contribution allowance per account across
  its pages, such as one paragraph of up to 1,000 characters per day. The
  limit, time window, and rules for edits and deletions remain to be decided.
- Combine account-based voting with rate limits, bot checks, reports, and
  moderation. Google accounts make repeat voting harder but do not prove one
  account equals one person or prevent coordinated abuse.

## Domain and pages

The former `ruinsmovies.com` domain is an idea, not a domain currently owned by
the project. If it or another domain becomes available, wildcard subdomains
could allow pages such as `trailers.example.com`, `movie-title.example.com`,
or `eric.example.com`. Users could create multiple pages: the application
would validate and save each available name, then look it up when the wildcard
routes a request to the app. Unclaimed names would show a not-found page.
Names would need to be unique, with reserved names such as `www` and `admin`,
creation limits, and reporting and moderation for misleading pages.

For an existing movie, one possible approach is to reuse a shared page keyed
by IMDb movie ID, so people can contribute to it rather than splitting
discussion and votes. If a personal page name is taken, suggest another name,
such as `eric-2`. Reuse an existing movie/trailer association rather than
duplicating it.

Wildcard routing, HTTPS, and hosting would need to be configured; GitHub warns
against wildcard DNS records for GitHub Pages. Google OAuth does not support
wildcard JavaScript origins, so sign-in across user-created subdomains needs a
separate design, potentially using one central sign-in address.

## Open questions

- How should IMDb membership and movie type be verified without scraping, and
  what happens when the verification source has no match?
- How should duplicate, incorrect, unavailable, or non-embeddable trailers be
  handled?
- Should individual pages represent users, people who spoiled movies, subjects,
  or some combination? How should ownership, duplicate names, impersonation,
  reports, and moderation be handled?
- Should multiple users be able to contribute to the same page, and should
  votes apply only to its overall supposition or also to individual
  contributions?
- What should the daily text allowance be, and how should edits, deletions,
  spoiler warnings, and abusive content be handled?
- Which features require sign-in, and what privacy and retention choices should
  apply to accounts and votes?
- Is the project noncommercial, and what should happen if free-tier limits are
  exceeded or third-party terms change?

## References

- [IMDb data use](https://help.imdb.com/article/imdb/general-information/can-i-use-imdb-data-in-my-software/G5JTRESSHJBBHTGX)
- [YouTube embedded player](https://developers.google.com/youtube/iframe_api_reference)
- [TMDB API FAQ](https://developer.themoviedb.org/docs/faq) and
  [find by external ID](https://developer.themoviedb.org/reference/find-by-id)
- [Cloudflare D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) and
  [wildcard DNS](https://developers.cloudflare.com/dns/manage-dns-records/reference/wildcard-dns-records/)
- [Google OAuth client origin rules](https://support.google.com/cloud/answer/15549257?hl=en)
- [GitHub Pages custom domain guidance](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/troubleshooting-custom-domains-and-github-pages)
