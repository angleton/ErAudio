module.exports = {
  layout: 'layouts/post.njk',
  tags: ['posts'],
  eleventyComputed: {
    permalink: (data) => data.draft === true ? false : `/blog/${data.page.fileSlug}/index.html`,
    eleventyExcludeFromCollections: (data) => data.draft === true,
  },
};
