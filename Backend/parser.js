const { XMLParser } = require('fast-xml-parser');

async function getNews() {
  const response = await fetch("https://next.ink/feed");
  const xmlText = await response.text();

  const parser = new XMLParser({ ignoreAttributes: false });
  return parser.parse(xmlText);
}

module.exports = getNews;
