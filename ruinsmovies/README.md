# Ruins Movies

An idea for a browser-based site where people can check whether a movie trailer
spoils the movie before they watch it. This directory is a placeholder for the
idea; the application has not been built.

## Core idea

- Users submit a link to a movie on IMDb and associate it with a YouTube trailer.
- A movie can have multiple trailers, each with its own votes on whether it
  spoils the movie.
- Visitors can see the results before watching the trailer, without revealing
  the spoiler itself.
- Google sign-in could be required to submit links or vote, with one vote per
  account per trailer and the ability to change that vote. Browsing could
  remain public.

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
- Combine account-based voting with rate limits, bot protection, and moderation;
  accounts alone do not prevent someone from using multiple accounts.

## Domain and pages

The former `ruinsmovies.com` domain is an idea, not a domain currently owned by
the project. If it or another domain becomes available, wildcard subdomains
could allow pages such as `trailers.example.com`, `movie-title.example.com`,
or `eric.example.com`. Names would need to be unique and some reserved.

Wildcard routing, HTTPS, and hosting would need to be configured; GitHub warns
against wildcard DNS records for GitHub Pages. Google OAuth does not support
wildcard JavaScript origins, so sign-in across user-created subdomains needs a
separate design, potentially using one central sign-in address.

## Open questions

- How should IMDb membership and movie type be verified without scraping, and
  what happens when the verification source has no match?
- How should duplicate, incorrect, unavailable, or non-embeddable trailers be
  handled?
- Should individual pages represent users, people who spoiled movies, or both?
  How should names, impersonation, reports, and moderation be handled?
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
