module.exports = function (eleventyConfig) {
  eleventyConfig.addPassthroughCopy('site/assets');
  eleventyConfig.addFilter('dateIso', (date) => new Date(date).toISOString().slice(0, 10));
  eleventyConfig.addFilter('dateDisplay', (date) => new Intl.DateTimeFormat('en-US', {
    dateStyle: 'long',
    timeZone: 'UTC',
  }).format(date));
  eleventyConfig.addCollection('blogPosts', (collection) => collection.getFilteredByTag('posts')
    .sort((a, b) => Number(b.data.pinned === true) - Number(a.data.pinned === true) || b.date - a.date));

  return {
    dir: {
      input: 'site',
      includes: '_includes',
      data: '_data',
      output: 'dist',
    },
    templateFormats: ['md', 'njk'],
    htmlTemplateEngine: 'njk',
    markdownTemplateEngine: 'njk',
  };
};
